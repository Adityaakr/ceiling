import { AbiCoder, JsonRpcProvider, JsonRpcSigner, Wallet, getAddress, keccak256, type Signer } from "ethers";

// Mainnet sends need every one of these. Fork sends stay on loopback Anvil.
// Dry-run is the default: --send is required before either path can broadcast.
const KEY_ENV = [
  "CEILING_FLAGGER_KEY",
  "CEILING_FLAGGER_2_KEY",
  "CEILING_KEEPER_KEY",
  "CEILING_DEPLOYER_KEY",
  "CEILING_OWNER_KEY",
  "CEILING_AGENT_KEY",
  "CEILING_PROVER_KEY",
  "CEILING_REVIEWER_A_KEY",
  "CEILING_REVIEWER_B_KEY",
  "CEILING_REVIEWER_C_KEY",
  "CEILING_CHALLENGER_KEY",
];

const secrets: string[] = [];

export type Mode = "dry-run" | "fork" | "mainnet";

export type Call = {
  to: string;
  data: string;
  value?: bigint;
  label: string;
};

export function rememberSecret(value: string | undefined) {
  if (!value || value.length < 8) return;
  const variants = new Set([value, value.toLowerCase()]);
  if (value.startsWith("0x") || value.startsWith("0X")) {
    const body = value.slice(2);
    variants.add(body);
    variants.add(body.toLowerCase());
  }
  for (const variant of variants) if (variant.length >= 8) secrets.push(variant);
}

export function rememberKeyEnv(env: NodeJS.ProcessEnv = process.env) {
  for (const name of KEY_ENV) rememberSecret(env[name]);
}

export function scrub(text: string) {
  let out = text;
  for (const secret of secrets) out = out.split(secret).join("[redacted]");
  return out;
}

export function emit(value: unknown) {
  const text = JSON.stringify(value, (_key, item) => typeof item === "bigint" ? item.toString() : item);
  if (scrub(text) !== text) throw new Error("Refusing to print output that contained key material");
  process.stdout.write(text + "\n");
}

export function rpcUrl(explicit?: string) {
  return explicit ?? process.env.XLAYER_RPC_URL ?? "https://rpc.xlayer.tech";
}

export function isLoopback(rpc: string) {
  const url = new URL(rpc);
  return url.protocol === "http:" && url.hostname === "127.0.0.1";
}

export function resolveMode(input: {send: boolean; confirm?: string; rpc: string}, env: NodeJS.ProcessEnv = process.env): Mode {
  if (input.confirm !== undefined && !/^0x[0-9a-fA-F]{64}$/.test(input.confirm)) {
    throw new Error("--confirm must be the 32-byte dry-run hash");
  }
  if (!input.send) return "dry-run";
  const fork = env.CEILING_FORK_SEND === "1";
  const mainnet = env.CEILING_MAINNET_SEND === "1";
  if (fork && mainnet) throw new Error("Set only one of CEILING_FORK_SEND and CEILING_MAINNET_SEND");
  if (isLoopback(input.rpc)) {
    if (mainnet) throw new Error("Mainnet send flags do not apply to a loopback fork");
    if (!fork) throw new Error("Fork send requires CEILING_FORK_SEND=1 and --send");
    return "fork";
  }
  if (fork) throw new Error("Fork sends require an HTTP loopback Anvil RPC");
  if (!mainnet || !input.confirm) {
    throw new Error("Mainnet send requires CEILING_MAINNET_SEND=1, --send, and --confirm <dry-run hash>");
  }
  return "mainnet";
}

export function assertConfirm(confirm: string, dryRunHash: string) {
  if (confirm.toLowerCase() !== dryRunHash.toLowerCase()) {
    throw new Error("dry-run hash does not match --confirm");
  }
}

export function planHash(chainId: bigint, from: string, calls: Call[]) {
  const encoded = AbiCoder.defaultAbiCoder().encode(
    ["uint256", "address", "address[]", "bytes[]", "uint256[]"],
    [chainId, getAddress(from), calls.map(call => getAddress(call.to)), calls.map(call => call.data),
      calls.map(call => call.value ?? 0n)],
  );
  return keccak256(encoded);
}

export async function connect(rpc: string) {
  const provider = new JsonRpcProvider(rpc, undefined, {cacheTimeout: -1});
  try {
    const chainId = (await provider.getNetwork()).chainId;
    if (chainId !== 196n) throw new Error(`Expected X Layer chain ID 196, got ${chainId}`);
    return {provider, chainId};
  } catch (error) {
    provider.destroy();
    throw error;
  }
}

export async function assertPinnedFork(provider: JsonRpcProvider, rpc: string) {
  if (!isLoopback(rpc)) throw new Error("Fork sends require an HTTP loopback Anvil RPC");
  const info = await provider.send("anvil_nodeInfo", []);
  const forkBlock = Number(info?.forkConfig?.forkBlockNumber);
  if (!Number.isSafeInteger(forkBlock) || forkBlock <= 0) throw new Error("Expected a pinned X Layer Anvil fork");
}

export function revertReason(error: unknown) {
  if (error && typeof error === "object") {
    const details = error as {reason?: string; shortMessage?: string; message?: string};
    return details.reason || details.shortMessage || details.message || "simulation reverted";
  }
  return "simulation reverted";
}

function sender(keyName: string, addressName: string, env: NodeJS.ProcessEnv) {
  const key = env[keyName];
  const declared = env[addressName];
  if (key) {
    rememberSecret(key);
    let wallet: Wallet;
    try {
      wallet = new Wallet(key);
    } catch {
      throw new Error(`${keyName} is not a valid private key`);
    }
    if (declared && getAddress(declared) !== wallet.address) {
      throw new Error(`${keyName} does not match ${addressName}`);
    }
    return {address: wallet.address, key};
  }
  if (!declared) throw new Error(`Set ${addressName} to the sender address`);
  return {address: getAddress(declared), key: undefined};
}

async function broadcast(signer: Signer, calls: Call[]) {
  const hashes: string[] = [];
  for (const call of calls) {
    const tx = await signer.sendTransaction({to: call.to, data: call.data, value: call.value ?? 0n});
    const receipt = await tx.wait();
    if (!receipt || receipt.status !== 1) throw new Error(`${call.label} failed`);
    hashes.push(tx.hash);
  }
  return hashes;
}

export async function execute(calls: Call[], config: {
  script: string;
  rpc: string;
  send: boolean;
  confirm?: string;
  keyEnv: string;
  addressEnv: string;
  summary: Record<string, unknown>;
  env?: NodeJS.ProcessEnv;
}) {
  const env = config.env ?? process.env;
  const mode = resolveMode({send: config.send, confirm: config.confirm, rpc: config.rpc}, env);
  const {provider, chainId} = await connect(config.rpc);
  try {
    if (mode === "fork") await assertPinnedFork(provider, config.rpc);
    const from = sender(config.keyEnv, config.addressEnv, env);
    for (const call of calls) {
      try {
        await provider.call({to: call.to, from: from.address, data: call.data, value: call.value ?? 0n});
      } catch (error) {
        throw new Error(`${call.label} simulation failed: ${revertReason(error)}`);
      }
    }
    const dryRunHash = planHash(chainId, from.address, calls);
    const report: Record<string, unknown> = {
      ...config.summary,
      script: config.script,
      mode,
      chainId: chainId.toString(),
      from: from.address,
      dryRunHash,
      simulation: "ok",
    };
    if (mode === "dry-run") {
      emit(report);
      return report;
    }
    if (mode === "mainnet") {
      if (env.CEILING_MAINNET_SEND !== "1" || !config.send || !config.confirm) {
        throw new Error("Mainnet send requires CEILING_MAINNET_SEND=1, --send, and --confirm <dry-run hash>");
      }
      assertConfirm(config.confirm, dryRunHash);
      if (!from.key) throw new Error(`Set ${config.keyEnv} to send on mainnet`);
    }
    const signer: Signer = from.key
      ? new Wallet(from.key, provider)
      : await (async () => {
        await provider.send("anvil_impersonateAccount", [from.address]);
        return new JsonRpcSigner(provider, from.address);
      })();
    report.transactions = await broadcast(signer, calls);
    emit(report);
    return report;
  } finally {
    provider.destroy();
  }
}
