// DeWEB publish plan for X Layer. Addresses and call shapes are the TapeKit mainnet
// constants (kernel/src/config.js, SPEC.md Appendix B, sw-gateway/serve.js). The
// script never reads a key file and never puts a key in its report.

import { keccak256, toUtf8Bytes, getAddress, id } from "ethers";
import { createHash } from "node:crypto";

export const XLAYER_CHAIN_ID = 196;
export const AREA_CODE = 2;
export const CHUNK_MAX = 24_000;
export const FILE_MAX = 350 * CHUNK_MAX;
export const FILE_PATH = "index.html";
export const CONTENT_TYPE = "text/html; charset=utf-8";
export const GATEWAY_DOMAIN = "tapekit.org";
export const IMPL_SLOT = "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc";

export const XLAYER = {
  factory: "0x1f09DAeFA827f02CBb40967cc91b259763760761",
  opener: "0x536adD8F30f03b69f6fbF29d425A816A0dC50106",
  sites: "0xd6EFb7adCc9c83dC4924Ad56f6a8E4e969b9ADB6",
  binding: "0x68809Fd2fb343aA57D0aeB7f33Defe477c9666f9",
} as const;

// Pinned implementations from TapeKit kernel/src/config.js L2_CONTRACTS.expectedImpl.
export const EXPECTED_IMPL = {
  sites: "0xa85c4143d1D4A77f54b8e4ecC9E6D1418Afea45f",
  binding: "0x5eBF29b80789e548907C707530C3C7607C4347Df",
} as const;

export const dewebAbi = [
  "function cpuCount() view returns (uint256)",
  "function cpuAt(uint256) view returns (address)",
  "function ownerOf(uint256) view returns (address)",
  "function accountOf(address,uint256) view returns (address)",
  "function isOpened(address,uint256) view returns (bool)",
  "function open(address,uint256) payable returns (address)",
  "function FEE() view returns (uint256)",
  "function CHUNK_MAX() view returns (uint256)",
  "function fileInfo(address,string) view returns (uint32,string,bytes32,uint40,uint256)",
  "function readRange(address,string,uint256,uint256) view returns (bytes)",
  "function fallbackPath(address) view returns (string)",
  "function putFile(address,string,string,bytes32,bytes)",
  "function appendChunk(address,string,uint256,bytes)",
  "function setFallback(address,string)",
  "function monthlyFee() view returns (uint256)",
  "function isLive(string,address) view returns (bool)",
  "function isContainerLive(address) view returns (bool)",
  "function containerPaidUntil(address) view returns (uint40)",
  "function bind(string,address,uint256) payable",
] as const;

export const SELECTORS = {
  fee: id("FEE()").slice(0, 10),
  open: id("open(address,uint256)").slice(0, 10),
  putFile: id("putFile(address,string,string,bytes32,bytes)").slice(0, 10),
  appendChunk: id("appendChunk(address,string,uint256,bytes)").slice(0, 10),
  setFallback: id("setFallback(address,string)").slice(0, 10),
  bind: id("bind(string,address,uint256)").slice(0, 10),
  fileInfo: id("fileInfo(address,string)").slice(0, 10),
  readRange: id("readRange(address,string,uint256,uint256)").slice(0, 10),
} as const;

export type ContractName = "opener" | "sites" | "binding";

export type PlannedStep = {
  method: "open" | "putFile" | "appendChunk" | "setFallback" | "bind";
  contract: ContractName;
  value: bigint;
  args: readonly unknown[];
  bytes?: number;
  expectIndex?: string;
};

export function assertPublishable(bytes: Uint8Array): void {
  if (bytes.length === 0) throw new Error("Refusing to publish an empty file");
  if (bytes.length > FILE_MAX) {
    throw new Error(`File is ${bytes.length} bytes; DeWEB refuses files over ${FILE_MAX} bytes`);
  }
}

export function chunkFile(bytes: Uint8Array): Uint8Array[] {
  assertPublishable(bytes);
  const chunks: Uint8Array[] = [];
  for (let offset = 0; offset < bytes.length; offset += CHUNK_MAX) {
    chunks.push(bytes.slice(offset, Math.min(bytes.length, offset + CHUNK_MAX)));
  }
  return chunks;
}

export function fileHashes(bytes: Uint8Array): { sha256: string; keccak256: string } {
  const sha256 = `0x${createHash("sha256").update(bytes).digest("hex")}`;
  return { sha256, keccak256: keccak256(bytes) };
}

export function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
  if (left.length !== right.length) return false;
  for (let i = 0; i < left.length; i++) if (left[i] !== right[i]) return false;
  return true;
}

function decimal(idValue: bigint, label: string, min: bigint): string {
  if (idValue < min) throw new Error(`${label} is below ${min}`);
  return idValue.toString(10);
}

export function tapeName(circuitId: bigint, processorIndex: bigint): string {
  return `${decimal(circuitId, "circuit id", 1n)}.${AREA_CODE}.${decimal(processorIndex, "processor index", 0n)}.tape`;
}

export type GatewayUrls = {
  name: string;
  tapeUrl: string;
  gatewayUrl: string;
  statusUrl: string;
  serverGatewayUrl: string;
  serverFileUrl: string;
  serverStatusUrl: string;
};

export function gatewayUrls(circuitId: bigint, processorIndex: bigint): GatewayUrls {
  const name = tapeName(circuitId, processorIndex);
  const label = `${decimal(circuitId, "circuit id", 1n)}-${AREA_CODE}-${decimal(processorIndex, "processor index", 0n)}`;
  const self = `https://${label}.${GATEWAY_DOMAIN}`;
  const server = `https://${label}-open.${GATEWAY_DOMAIN}`;
  return {
    name,
    tapeUrl: `tape://${name}/`,
    gatewayUrl: `${self}/`,
    statusUrl: `${self}/.tape/status`,
    serverGatewayUrl: `${server}/`,
    serverFileUrl: `${server}/${FILE_PATH}`,
    serverStatusUrl: `${server}/.tape/status`,
  };
}

export type NetworkMode = "fork" | "testnet" | "mainnet";

export type PublishIntent = Record<string, string>;

// v2 binds the network mode and the RPC origin. A fork dry-run hash does not
// match a mainnet send, and a hash for one RPC does not match another.
export function publishIntent(input: {
  mode: NetworkMode;
  rpc: string;
  chainId: number;
  processor: string;
  processorIndex: bigint;
  circuitId: bigint;
  container: string;
  holder: string;
  sha256: string;
  keccak256: string;
  byteLength: number;
  months: bigint;
  openFee: bigint;
  monthlyFee: bigint;
}): PublishIntent {
  if (input.mode !== "fork" && input.mode !== "testnet" && input.mode !== "mainnet") {
    throw new Error("Confirm hash mode must be fork, testnet, or mainnet");
  }
  if (!Number.isSafeInteger(input.chainId) || input.chainId <= 0) throw new Error("RPC chain id is missing");
  return {
    v: "2",
    mode: input.mode,
    chainId: String(input.chainId),
    rpc: rpcLabel(input.rpc),
    processor: getAddress(input.processor),
    processorIndex: input.processorIndex.toString(10),
    circuitId: input.circuitId.toString(10),
    container: getAddress(input.container),
    holder: getAddress(input.holder),
    path: FILE_PATH,
    contentType: CONTENT_TYPE,
    sha256: input.sha256.toLowerCase(),
    keccak256: input.keccak256.toLowerCase(),
    byteLength: String(input.byteLength),
    bindMonths: input.months.toString(10),
    openFeeWei: input.openFee.toString(10),
    monthlyFeeWei: input.monthlyFee.toString(10),
  };
}

export function canonical(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(item => canonical(item)).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`).join(",")}}`;
}

export function confirmHash(intent: PublishIntent): string {
  return keccak256(toUtf8Bytes(canonical(intent)));
}

export type PlanInput = {
  bytes: Uint8Array;
  processor: string;
  circuitId: bigint;
  container: string;
  opened: boolean;
  openFee: bigint;
  monthlyFee: bigint;
  months: bigint;
  name: string;
  fallback: string;
  nameLive: boolean;
  containerLive: boolean;
  resumeAt: number;
};

// resumeAt 0 replaces the file. resumeAt equal to the chunk count means the
// bytes already match. A value in between appends the missing chunks.
export function planSteps(input: PlanInput): PlannedStep[] {
  const chunks = chunkFile(input.bytes);
  if (!Number.isInteger(input.resumeAt) || input.resumeAt < 0 || input.resumeAt > chunks.length) {
    throw new Error("Invalid resume point");
  }
  const steps: PlannedStep[] = [];
  if (!input.opened) {
    steps.push({
      method: "open", contract: "opener", value: input.openFee,
      args: [getAddress(input.processor), input.circuitId],
    });
  }
  if (input.resumeAt === 0) {
    steps.push({
      method: "putFile", contract: "sites", value: 0n, bytes: chunks[0].length,
      args: [input.container, FILE_PATH, CONTENT_TYPE, fileHashes(input.bytes).sha256, chunks[0]],
    });
    for (let index = 1; index < chunks.length; index++) {
      steps.push({
        method: "appendChunk", contract: "sites", value: 0n, bytes: chunks[index].length,
        expectIndex: String(index), args: [input.container, FILE_PATH, BigInt(index), chunks[index]],
      });
    }
  } else {
    for (let index = input.resumeAt; index < chunks.length; index++) {
      steps.push({
        method: "appendChunk", contract: "sites", value: 0n, bytes: chunks[index].length,
        expectIndex: String(index), args: [input.container, FILE_PATH, BigInt(index), chunks[index]],
      });
    }
  }
  if (input.fallback !== FILE_PATH) {
    steps.push({ method: "setFallback", contract: "sites", value: 0n, args: [input.container, FILE_PATH] });
  }
  if (!input.nameLive && !input.containerLive) {
    steps.push({
      method: "bind", contract: "binding", value: input.monthlyFee * input.months,
      args: [input.name, input.container, input.months],
    });
  }
  return steps;
}

export type CliArgs = { file: string; send: boolean; confirm?: string; check: boolean };

export function parseArgs(argv: readonly string[]): CliArgs {
  let confirm: string | undefined;
  const rest: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--confirm") {
      confirm = argv[++i];
      if (!confirm || confirm.startsWith("--")) throw new Error("--confirm needs the dry-run hash");
      continue;
    }
    if (arg === "--send" || arg === "--check") continue;
    if (arg.startsWith("--")) throw new Error(`Unknown argument ${arg}`);
    rest.push(arg);
  }
  if (rest.length !== 1) {
    throw new Error("Usage: npm run deweb -- <app.html> [--check] [--send --confirm <dry-run hash>]");
  }
  return { file: rest[0], send: argv.includes("--send"), confirm, check: argv.includes("--check") };
}

export type SendMode = "dry-run" | "fork" | "mainnet";

// Only plain HTTP to 127.0.0.1 is a fork. localhost, 0.0.0.0, and [::1] are not.
export function isForkRpc(rpc: string): boolean {
  const url = new URL(rpc);
  return url.protocol === "http:" && url.hostname === "127.0.0.1";
}

export function assertPublicRpcIsHttps(rpc: string): void {
  if (isForkRpc(rpc)) return;
  if (new URL(rpc).protocol !== "https:") throw new Error("Non-loopback RPCs require https");
}

// Loopback HTTP is a fork even when Anvil reports chain 196. Any other chain
// is testnet. Chain 196 on a non-loopback RPC is mainnet.
export function networkMode(rpc: string, chainId: number): NetworkMode {
  if (!Number.isSafeInteger(chainId) || chainId <= 0) throw new Error("RPC chain id is missing");
  if (isForkRpc(rpc)) return "fork";
  if (chainId === XLAYER_CHAIN_ID) return "mainnet";
  return "testnet";
}

export function decideSend(args: CliArgs, env: NodeJS.ProcessEnv, rpc: string): { mode: SendMode; confirm?: string } {
  if (args.check && args.send) throw new Error("--check only reads; it cannot be combined with --send");
  if (!args.send && !args.confirm) return { mode: "dry-run" };
  if (!args.send || !args.confirm) throw new Error("Sending requires both --send and --confirm <dry-run hash>");
  if (!/^0x[0-9a-fA-F]{64}$/.test(args.confirm)) throw new Error("--confirm must be the 0x-prefixed dry-run hash");
  if (isForkRpc(rpc)) {
    if (env.CEILING_FORK_SEND !== "1") {
      throw new Error("Fork sends require CEILING_FORK_SEND=1, a loopback HTTP Anvil URL, --send and --confirm");
    }
    if (env.CEILING_MAINNET_SEND === "1") throw new Error("Refusing a loopback send while CEILING_MAINNET_SEND=1");
    return { mode: "fork", confirm: args.confirm.toLowerCase() };
  }
  if (env.CEILING_MAINNET_SEND !== "1" || env.CEILING_FORK_SEND === "1") {
    throw new Error("Mainnet sends require CEILING_MAINNET_SEND=1, --send and --confirm <dry-run hash>, and must not set CEILING_FORK_SEND");
  }
  assertPublicRpcIsHttps(rpc);
  return { mode: "mainnet", confirm: args.confirm.toLowerCase() };
}

export function monthsFrom(env: NodeJS.ProcessEnv): bigint {
  const raw = env.CEILING_DEWEB_MONTHS ?? "120";
  if (!/^(?:[1-9]|[1-9][0-9]|1[01][0-9]|120)$/.test(raw)) {
    throw new Error("CEILING_DEWEB_MONTHS must be an integer from 1 to 120");
  }
  return BigInt(raw);
}

export function sameHash(header: string | null, expected: string): boolean {
  if (!header) return false;
  return header.trim().toLowerCase().replace(/^0x/, "") === expected.toLowerCase().replace(/^0x/, "");
}

export function redact(text: string, secrets: readonly string[]): string {
  let out = text.split("\n")[0]?.slice(0, 300) ?? "";
  for (const secret of secrets) {
    if (secret.length > 8) out = out.split(secret).join("[redacted]");
    const bare = secret.replace(/^0x/, "");
    if (bare.length > 8) out = out.split(bare).join("[redacted]");
  }
  return out;
}

export function rpcLabel(rpc: string): string {
  const url = new URL(rpc);
  return `${url.protocol}//${url.host}`;
}

export function addressFromSlot(raw: string): string {
  const hex = raw.toLowerCase().replace(/^0x/, "").padStart(64, "0");
  return getAddress(`0x${hex.slice(24)}`);
}
