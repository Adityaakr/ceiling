// Print payments to payees the owner has not approved. One process on a laptop; no server.
// TapeSend notices are not sent. --goplus writes the raw GoPlus response for source code 1.
//
//   tsx api/keeper/watch.ts --once [--from-block N] [--goplus --evidence-dir DIR]
import { readFile, rename, writeFile } from "node:fs/promises";
import { basename, isAbsolute } from "node:path";
import { parseArgs } from "node:util";
import { Contract, getAddress, type JsonRpcProvider } from "ethers";
import { fragments } from "./abi.js";
import { connect, emit, rememberKeyEnv, revertReason, rpcUrl, scrub } from "./gate.js";
import { writeGoplusEvidence } from "./goplus.js";
const outcomes = ["Refused", "Paid", "Held", "Released"];

export function paymentNotice(vault: string, parsed: {
  payId: bigint;
  payee: string;
  amount: bigint;
  approved: boolean;
  outcome: number;
}, meta: {blockNumber: number; transactionHash: string}) {
  if (parsed.approved) return undefined;
  const notice: Record<string, unknown> = {
    type: "unapproved-payment",
    vault: getAddress(vault),
    payId: parsed.payId.toString(),
    payee: getAddress(parsed.payee),
    amount: parsed.amount.toString(),
    approved: false,
    outcome: outcomes[parsed.outcome] ?? String(parsed.outcome),
    blockNumber: meta.blockNumber,
    transactionHash: meta.transactionHash,
  };
  if (parsed.amount % 10_000n === 0n) notice.cents = (parsed.amount / 10_000n).toString();
  return notice;
}

export async function readWatchState(file: string) {
  assertStatePath(file);
  try {
    const parsed = JSON.parse(await readFile(file, "utf8")) as {nextBlock?: unknown};
    if (typeof parsed.nextBlock !== "number" || !Number.isInteger(parsed.nextBlock) || parsed.nextBlock < 0) {
      throw new Error("State file is missing nextBlock");
    }
    return parsed.nextBlock;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

export async function writeWatchState(file: string, nextBlock: number) {
  assertStatePath(file);
  const temporary = `${file}.tmp`;
  await writeFile(temporary, JSON.stringify({nextBlock}) + "\n", {mode: 0o600});
  await rename(temporary, file);
}

function assertStatePath(file: string) {
  if (!isAbsolute(file)) throw new Error("State file path must be absolute");
  if (basename(file).startsWith(".env")) throw new Error("State file must not be an env file");
}

async function vaultsFrom(provider: JsonRpcProvider, configured: string[], factory: string | undefined, fromBlock: number, toBlock: number) {
  const found = new Set(configured.map(vault => getAddress(vault)));
  if (factory) {
    const contract = new Contract(getAddress(factory), [fragments.vaultCreated], provider);
    const logs = await contract.queryFilter(contract.filters.VaultCreated(), fromBlock, toBlock);
    for (const log of logs) {
      if ("args" in log) found.add(getAddress(log.args.vault));
    }
  }
  if (found.size === 0) throw new Error("Set CEILING_VAULTS or CEILING_FACTORY");
  return [...found];
}

export async function pollPayments(provider: JsonRpcProvider, vaults: string[], fromBlock: number, toBlock: number) {
  const notices = [];
  for (const vault of vaults) {
    const contract = new Contract(vault, [fragments.payment], provider);
    const logs = await contract.queryFilter(contract.filters.Payment(), fromBlock, toBlock);
    for (const log of logs) {
      if (!("args" in log) || log.blockNumber == null || !log.transactionHash) continue;
      const notice = paymentNotice(vault, {
        payId: log.args.payId,
        payee: log.args.payee,
        amount: log.args.amount,
        approved: log.args.approved,
        outcome: Number(log.args.outcome),
      }, {blockNumber: log.blockNumber, transactionHash: log.transactionHash});
      if (notice) notices.push(notice);
    }
  }
  return notices;
}

export async function pollClaims(provider: JsonRpcProvider, claims: string, fromBlock: number, toBlock: number) {
  const contract = new Contract(getAddress(claims), [fragments.filed], provider);
  const logs = await contract.queryFilter(contract.filters.Filed(), fromBlock, toBlock);
  const notices = [];
  for (const log of logs) {
    if (!("args" in log) || log.blockNumber == null || !log.transactionHash) continue;
    notices.push({
      type: "filed",
      claims: getAddress(claims),
      claimId: (log.args.claimId as bigint).toString(),
      policyId: (log.args.policyId as bigint).toString(),
      payId: (log.args.payId as bigint).toString(),
      sealedRef: String(log.args.sealedRef),
      blockNumber: log.blockNumber,
      transactionHash: log.transactionHash,
    });
  }
  return notices;
}

export async function watch(options: {
  once?: boolean;
  fromBlock?: number;
  interval?: number;
  goplus?: boolean;
  evidenceDir?: string;
  rpc?: string;
  vaults?: string[];
  factory?: string;
  claims?: string;
  state?: string;
  fetchImpl?: typeof fetch;
} = {}) {
  if (options.goplus && !options.evidenceDir) throw new Error("Set --evidence-dir to a directory outside the worktree");
  if (options.state) assertStatePath(options.state);
  const interval = options.interval ?? 15;
  if (!Number.isInteger(interval) || interval < 1) throw new Error("Poll interval must be a positive number of seconds");
  const rpc = rpcUrl(options.rpc);
  const {provider, chainId} = await connect(rpc);
  try {
    const saved = options.state ? await readWatchState(options.state) : undefined;
    let fromBlock = options.fromBlock ?? saved ?? await provider.getBlockNumber();
    for (;;) {
      const latest = await provider.getBlockNumber();
      if (fromBlock <= latest) {
        const configured = options.vaults ?? [];
        const vaults = await vaultsFrom(provider, configured, options.factory, fromBlock, latest);
        const notices = await pollPayments(provider, vaults, fromBlock, latest);
        const seen = new Set<string>();
        for (const notice of notices) emit(notice);
        if (options.claims) {
          for (const notice of await pollClaims(provider, options.claims, fromBlock, latest)) emit(notice);
        }
        if (options.goplus && options.evidenceDir) {
          for (const notice of notices) {
            const payee = String(notice.payee);
            if (seen.has(payee)) continue;
            seen.add(payee);
            const result = await writeGoplusEvidence(payee, options.evidenceDir, Number(chainId), options.fetchImpl);
            emit(result.ok
              ? {type: "goplus", payee, ok: true, evidenceFile: result.file, source: 1}
              : {type: "goplus", payee, ok: false, error: result.error});
          }
        }
      }
      const nextBlock = latest + 1;
      if (options.state) await writeWatchState(options.state, nextBlock);
      if (options.once) return;
      fromBlock = nextBlock;
      await new Promise(resolve => setTimeout(resolve, interval * 1000));
    }
  } finally {
    provider.destroy();
  }
}

function addressList(value: string | undefined) {
  if (!value) return undefined;
  return value.split(",").map(item => item.trim()).filter(Boolean);
}

async function main() {
  rememberKeyEnv();
  const {positionals, values} = parseArgs({
    allowPositionals: true,
    options: {
      once: {type: "boolean", default: false},
      goplus: {type: "boolean", default: false},
      "from-block": {type: "string"},
      interval: {type: "string"},
      "evidence-dir": {type: "string"},
      rpc: {type: "string"},
      vaults: {type: "string"},
      factory: {type: "string"},
      claims: {type: "string"},
      state: {type: "string"},
    },
  });
  if (positionals.length !== 0) {
    throw new Error("Usage: watch.ts [--once] [--from-block N] [--goplus --evidence-dir DIR]");
  }
  const fromText = values["from-block"];
  if (fromText !== undefined && !/^[0-9]+$/.test(fromText)) throw new Error("--from-block must be an integer");
  const intervalText = values.interval;
  if (intervalText !== undefined && !/^[0-9]+$/.test(intervalText)) throw new Error("--interval must be an integer");
  await watch({
    once: values.once,
    goplus: values.goplus,
    fromBlock: fromText === undefined ? undefined : Number(fromText),
    interval: intervalText === undefined ? undefined : Number(intervalText),
    evidenceDir: values["evidence-dir"],
    rpc: values.rpc,
    vaults: addressList(values.vaults ?? process.env.CEILING_VAULTS),
    factory: values.factory ?? process.env.CEILING_FACTORY,
    claims: values.claims ?? process.env.CEILING_CLAIMS,
    state: values.state ?? process.env.CEILING_KEEPER_STATE,
  });
}

if (basename(process.argv[1] ?? "") === "watch.ts") {
  main().catch(error => {
    console.error(scrub(revertReason(error)));
    process.exitCode = 1;
  });
}
