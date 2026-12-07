import {Contract, JsonRpcProvider, getAddress} from "ethers";
import {Ceiling, type CeilingConfig} from "../client.js";
import {CENT_BASE, FORK_BLOCK} from "./money.js";
import type {DemoVault, PayResult, RecordedPayment, VaultSnapshot} from "./tools.js";

const vaultReadAbi = [
  "function allowed(address) view returns (bool)",
  "event Payment(uint256 indexed payId, address indexed payee, uint256 amount, bool approved, uint8 outcome, uint256 inputs, uint256 indexed chip)",
];
const tokenAbi = ["function balanceOf(address) view returns (uint256)"];

/**
 * Demo vault adapter backed by the real Ceiling SDK client (`agent/client.ts`).
 * Replaces the temporary `directVault()` stub so payments always go through
 * `ceiling.vault.pay(payee, amountCents, memo, options)` and its chain/key guards.
 */
export async function sdkVault(
  config: CeilingConfig,
  options?: {confirm?: string; fromBlock?: number},
): Promise<DemoVault & {close: () => void}> {
  const ceiling = await Ceiling.connect(config);
  const provider = new JsonRpcProvider(config.rpc, config.chainId, {staticNetwork: true, cacheTimeout: -1});
  const vault = new Contract(config.vault, vaultReadAbi, provider);
  const token = new Contract(config.token, tokenAbi, provider);
  const fromBlock = options?.fromBlock ?? FORK_BLOCK;

  async function txByPayId(): Promise<Map<string, {hash: string; inputs: bigint}>> {
    const found = new Map<string, {hash: string; inputs: bigint}>();
    try {
      const logs = await vault.queryFilter(vault.filters.Payment(), fromBlock);
      for (const log of logs) {
        if (!("args" in log)) continue;
        found.set((log.args.payId as bigint).toString(), {
          hash: log.transactionHash,
          inputs: log.args.inputs as bigint,
        });
      }
    } catch {
      // Mainnet RPCs that cap log ranges fall back to contract state without historical tx hashes.
    }
    return found;
  }

  return {
    close() {
      ceiling.close();
      provider.destroy();
    },
    async snapshot(payee: string): Promise<VaultSnapshot> {
      const target = getAddress(payee);
      const [status, list, txs, payeeBalance, payeeAllowed] = await Promise.all([
        ceiling.status(),
        ceiling.listPayments(),
        txByPayId(),
        token.balanceOf(target).then(BigInt),
        vault.allowed(target).then(Boolean),
      ]);
      const payments: RecordedPayment[] = list.map(record => {
        const extra = txs.get(record.payId.toString());
        return {
          payId: record.payId,
          payee: record.payee,
          outcome: record.outcome,
          amountBaseUnits: record.amountBase,
          memo: record.memo,
          txHash: extra?.hash ?? null,
          inputs: extra?.inputs ?? null,
        };
      });
      return {
        vault: status.vault,
        agent: status.agent,
        payments,
        spentCents: status.countersCurrent ? status.spentCents : 0n,
        spentNewCents: status.countersCurrent ? status.spentNewCents : 0n,
        vaultBalance: status.balanceBase,
        payeeBalance,
        payeeAllowed,
        pool: {
          address: status.pool.address,
          totalAssets: status.pool.totalAssetsBase,
          locked: status.pool.lockedBase,
        },
      };
    },
    async pay(input): Promise<PayResult> {
      if (input.amountBaseUnits % CENT_BASE !== 0n) throw new Error("Amount must use whole cents");
      const amountCents = Number(input.amountBaseUnits / CENT_BASE);
      const preview = await ceiling.vault.pay(input.payee, amountCents, input.memo);
      const paid = await ceiling.vault.pay(input.payee, amountCents, input.memo, {
        send: true,
        confirm: options?.confirm ? preview.dryRunHash : undefined,
      });
      if (!paid.transactionHash) throw new Error(`${input.memo} did not broadcast`);
      return {
        payId: paid.payId,
        payee: paid.payee,
        outcome: paid.outcome,
        amountBaseUnits: paid.amountBase,
        memo: paid.memo,
        txHash: paid.transactionHash,
        inputs: paid.inputs,
      };
    },
  };
}
