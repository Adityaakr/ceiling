import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Contract, getAddress } from "ethers";
import {
  OUTCOMES, USDT_DECIMALS, abi, buildStatus, errorText, flagString, formatUnits, makeProvider,
  memoText, parseDeployment, redact, resolveRpc, takeFlags, wholeFlag, type StatusPayment,
  type StatusReport,
} from "./shared.js";

const root = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const HELP = `Usage: npm run status -- [options]

Print pool solvency, policy cover remaining, vault counters, and payment history as JSON.
Read-only. No key is read.

  --deployments <file>   default deployments/xlayer-mainnet.json
  --rpc <url>            default XLAYER_RPC_URL, the record's readRpc, or the public RPC
  --max-policies <n>     default 100, most recent first
  --max-payments <n>     default 200 per vault, most recent first
`;

const FLAGS = {
  boolean: [] as const,
  value: ["deployments", "rpc", "max-policies", "max-payments"] as const,
};

async function readJson(file: string): Promise<unknown> {
  const text = await readFile(file, "utf8");
  if (text.length > 1_000_000) throw new Error("Refusing a file larger than 1 MB");
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new Error(`${path.basename(file)} is not valid JSON`);
  }
}

function outcomeName(value: number): string {
  return OUTCOMES[value] ?? `unknown-${value}`;
}

async function main(): Promise<number> {
  const flags = takeFlags(process.argv.slice(2), FLAGS);
  if (flags.help) {
    console.log(HELP);
    return 0;
  }
  const deploymentPath = flagString(flags, "deployments") ?? path.join(root, "deployments", "xlayer-mainnet.json");
  let deployment;
  try {
    deployment = parseDeployment(await readJson(deploymentPath));
  } catch (error) {
    const missing = (error as NodeJS.ErrnoException).code === "ENOENT";
    throw new Error(missing
      ? `${path.basename(deploymentPath)} is not on disk yet. The deployment writer creates it.`
      : errorText(error));
  }
  const maxPolicies = wholeFlag(flags, "max-policies") ?? 100n;
  const maxPayments = wholeFlag(flags, "max-payments") ?? 200n;
  if (maxPolicies === 0n || maxPayments === 0n) throw new Error("Limits must be at least 1");
  const rpc = resolveRpc({
    flag: flagString(flags, "rpc"), env: process.env.XLAYER_RPC_URL,
    file: deployment.readRpc, allowFile: true,
  });
  const provider = makeProvider(rpc);
  try {
    const block = await provider.getBlock("latest");
    if (!block) throw new Error("Latest block was not readable");
    const pool = new Contract(deployment.pool, abi.pool, provider);
    const cover = new Contract(deployment.cover, abi.cover, provider);
    const token = new Contract(deployment.token, abi.erc20, provider);
    const count = BigInt(await cover.policyCount());
    const policiesTruncated = count > maxPolicies;
    const first = policiesTruncated ? count - maxPolicies + 1n : 1n;
    const policies: StatusReport["policies"] = [];
    for (let id = count; id >= first && id > 0n; id--) {
      const policy = await cover.policy(id);
      const vaultAddress = getAddress(String(policy.vault));
      if (vaultAddress === getAddress("0x0000000000000000000000000000000000000000")) continue;
      const vault = new Contract(vaultAddress, abi.vault, provider);
      const [day, spent, spentNew, paymentCount, tokenBalance] = await Promise.all([
        vault.day(), vault.spent(), vault.spentNew(), vault.paymentCount(), token.balanceOf(vaultAddress),
      ]);
      const total = BigInt(paymentCount);
      const paymentsTruncated = total > maxPayments;
      const oldest = paymentsTruncated ? total - maxPayments + 1n : 1n;
      const payments: StatusPayment[] = [];
      for (let payId = total; payId >= oldest && payId > 0n; payId--) {
        const record = await vault.payment(payId);
        const amount = BigInt(record.amount);
        const memo = String(record.memo);
        payments.push({
          id: payId.toString(),
          payee: getAddress(String(record.payee)),
          timestamp: BigInt(record.timestamp).toString(),
          outcome: outcomeName(Number(record.outcome)),
          approved: Boolean(record.approved),
          amountBase: amount.toString(),
          amountCents: (amount / 10_000n).toString(),
          refundedBase: BigInt(record.refunded).toString(),
          memo,
          memoText: memoText(memo),
        });
      }
      policies.push({
        id: id.toString(),
        vault: vaultAddress,
        certificate: String(policy.certId).toLowerCase(),
        start: BigInt(policy.start).toString(),
        end: BigInt(policy.end).toString(),
        limitCents: BigInt(policy.limit).toString(),
        remainingCents: BigInt(policy.remaining).toString(),
        firstPayId: BigInt(policy.firstPayId).toString(),
        vaultCounters: {
          day: BigInt(day).toString(),
          spentCents: BigInt(spent).toString(),
          spentNewCents: BigInt(spentNew).toString(),
          paymentCount: total.toString(),
          tokenBalanceBase: BigInt(tokenBalance).toString(),
          tokenBalanceUsdt: formatUnits(BigInt(tokenBalance), USDT_DECIMALS),
        },
        paymentsTruncated,
        payments,
      });
    }
    const report = buildStatus({
      block: BigInt(block.number),
      blockTimestamp: BigInt(block.timestamp),
      pool: deployment.pool,
      totalAssets: BigInt(await pool.totalAssets()),
      locked: BigInt(await pool.locked()),
      premiumsEarned: BigInt(await pool.premiumsEarned()),
      claimsPaid: BigInt(await pool.claimsPaid()),
      policiesTruncated,
      policies,
    });
    console.log(redact(`${JSON.stringify(report, null, 2)}\n`));
    return 0;
  } finally {
    provider.destroy();
  }
}

try {
  process.exitCode = await main();
} catch (error) {
  console.error(redact(errorText(error)));
  process.exitCode = 1;
}
