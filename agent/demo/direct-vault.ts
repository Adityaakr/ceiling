import {Contract, decodeBytes32String, encodeBytes32String, getAddress, type JsonRpcProvider, type Log} from "ethers";
import {assertAnvilFork, impersonate} from "./anvil.js";
import {FORK_BLOCK, outcomeName} from "./money.js";
import type {DemoVault, PayResult, PoolNumbers, RecordedPayment, VaultSnapshot} from "./tools.js";

const vaultAbi = [
  "function pay(address payee, uint256 amount, bytes32 memo) returns (uint256)",
  "function payment(uint256 payId) view returns (address payee, uint64 timestamp, uint8 outcome, bool approved, uint256 amount, uint256 refunded, bytes32 memo)",
  "function paymentCount() view returns (uint256)",
  "function agent() view returns (address)",
  "function token() view returns (address)",
  "function pool() view returns (address)",
  "function spent() view returns (uint256)",
  "function spentNew() view returns (uint256)",
  "function allowed(address) view returns (bool)",
  "event Payment(uint256 indexed payId, address indexed payee, uint256 amount, bool approved, uint8 outcome, uint256 inputs, uint256 indexed chip)",
];
const tokenAbi = ["function balanceOf(address) view returns (uint256)"];
const poolAbi = [
  "function totalAssets() view returns (uint256)",
  "function locked() view returns (uint256)",
];

function memoOf(value: string): string {
  try {
    return decodeBytes32String(value);
  } catch {
    throw new Error("Vault memo is not a staged label");
  }
}

/**
 * Temporary vault transport. Fork only: the agent is impersonated on Anvil.
 * TODO(CE-11, #7): replace directVault().pay with Vault.pay(payee, amountCents, memo) from agent/client.ts.
 */
export async function directVault(provider: JsonRpcProvider, vaultAddress: string): Promise<DemoVault> {
  await assertAnvilFork(provider);
  const vault = new Contract(getAddress(vaultAddress), vaultAbi, provider);
  const tokenAddress = getAddress(await vault.token() as string);
  const token = new Contract(tokenAddress, tokenAbi, provider);
  const agent = getAddress(await vault.agent() as string);

  async function txByPayId(): Promise<Map<string, {hash: string; inputs: bigint}>> {
    const found = new Map<string, {hash: string; inputs: bigint}>();
    const logs = await vault.queryFilter(vault.filters.Payment(), FORK_BLOCK);
    for (const log of logs) {
      if (!("args" in log)) continue;
      found.set((log.args.payId as bigint).toString(), {hash: log.transactionHash, inputs: log.args.inputs as bigint});
    }
    return found;
  }

  async function payments(): Promise<RecordedPayment[]> {
    const count = BigInt(await vault.paymentCount());
    const txs = await txByPayId();
    const records: RecordedPayment[] = [];
    for (let payId = 1n; payId <= count; payId++) {
      const record = await vault.payment(payId);
      const extra = txs.get(payId.toString());
      records.push({
        payId,
        payee: getAddress(record.payee as string),
        outcome: outcomeName(Number(record.outcome)),
        amountBaseUnits: record.amount as bigint,
        memo: memoOf(record.memo as string),
        txHash: extra?.hash ?? null,
        inputs: extra?.inputs ?? null,
      });
    }
    return records;
  }

  async function poolNumbers(): Promise<PoolNumbers | null> {
    const address = getAddress(await vault.pool() as string);
    if (address === "0x0000000000000000000000000000000000000000") return null;
    const pool = new Contract(address, poolAbi, provider);
    return {address, totalAssets: BigInt(await pool.totalAssets()), locked: BigInt(await pool.locked())};
  }

  return {
    async snapshot(payee: string): Promise<VaultSnapshot> {
      const [list, spentCents, spentNewCents, vaultBalance, payeeBalance, payeeAllowed, pool] = await Promise.all([
        payments(),
        vault.spent().then(BigInt),
        vault.spentNew().then(BigInt),
        token.balanceOf(vaultAddress).then(BigInt),
        token.balanceOf(payee).then(BigInt),
        vault.allowed(payee).then(Boolean),
        poolNumbers(),
      ]);
      return {
        vault: getAddress(vaultAddress), agent, payments: list, spentCents, spentNewCents,
        vaultBalance, payeeBalance, payeeAllowed, pool,
      };
    },
    async pay(input): Promise<PayResult> {
      const signer = await impersonate(provider, agent);
      const connected = vault.connect(signer) as Contract;
      const memo = encodeBytes32String(input.memo);
      const call = connected.getFunction("pay");
      await call.staticCall(input.payee, input.amountBaseUnits, memo);
      const sent = await call(input.payee, input.amountBaseUnits, memo, {gasLimit: 5_000_000n});
      const receipt = await sent.wait();
      if (!receipt || receipt.status !== 1) throw new Error(`${input.memo} failed`);
      const parsed = receipt.logs.flatMap((log: Log) => {
        try {
          return [vault.interface.parseLog(log)];
        } catch {
          return [];
        }
      }).find((log: {name: string; args: Record<string, unknown>} | null) => log?.name === "Payment");
      if (!parsed) throw new Error(`${input.memo} did not emit Payment`);
      const outcome = outcomeName(Number(parsed.args.outcome));
      return {
        payId: parsed.args.payId as bigint,
        payee: getAddress(parsed.args.payee as string),
        outcome,
        amountBaseUnits: parsed.args.amount as bigint,
        memo: input.memo,
        txHash: sent.hash,
        inputs: parsed.args.inputs as bigint,
      };
    },
  };
}
