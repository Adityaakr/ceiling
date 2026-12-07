import {keccak256, toUtf8Bytes} from "ethers";
import {CHAIN_ID} from "./constants.js";

export function canonical(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`).join(",")}}`;
}

export function planHash(plan: unknown) {
  return keccak256(toUtf8Bytes(canonical(plan)));
}

export function isLoopback(rpcUrl: string) {
  const url = new URL(rpcUrl);
  return url.protocol === "http:" && url.hostname === "127.0.0.1";
}

export function assertNoSecret(text: string, env: NodeJS.ProcessEnv = process.env) {
  const key = env.CEILING_DEPLOYER_KEY;
  if (!key) return;
  if (text.includes(key)) throw new Error("Refusing to print a private key");
  const bare = key.startsWith("0x") || key.startsWith("0X") ? key.slice(2) : key;
  if (bare.length >= 64 && text.toLowerCase().includes(bare.toLowerCase())) {
    throw new Error("Refusing to print a private key");
  }
}

export interface SendDecisionInput {
  rpcUrl: string;
  chainId: bigint;
  fork: boolean;
  sendFlag: boolean;
  confirm?: string;
  planHash: string;
  mainnetEnv: boolean;
  forkEnv: boolean;
}

export type SendDecision =
  | {action: "dry-run"}
  | {action: "send"; network: "fork" | "mainnet"}
  | {action: "refuse"; reason: string};

/** Dry-run unless --send is set. Mainnet also needs the env flag and the dry-run hash. */
export function decideSend(input: SendDecisionInput): SendDecision {
  if (input.chainId !== CHAIN_ID) return {action: "refuse", reason: "TapeSend notices run on X Layer (chain 196)"};
  if (!input.sendFlag) return {action: "dry-run"};
  if (isLoopback(input.rpcUrl)) {
    if (!input.forkEnv) return {action: "refuse", reason: "Fork sends require CEILING_FORK_SEND=1"};
    if (!input.fork) return {action: "refuse", reason: "Fork sends require a pinned Anvil fork"};
    return {action: "send", network: "fork"};
  }
  if (!input.mainnetEnv) return {action: "refuse", reason: "Mainnet sends require CEILING_MAINNET_SEND=1"};
  if (!input.confirm) return {action: "refuse", reason: "Mainnet sends require --confirm <dry-run hash>"};
  if (input.confirm.toLowerCase() !== input.planHash.toLowerCase()) {
    return {action: "refuse", reason: "Confirm hash does not match this dry-run"};
  }
  return {action: "send", network: "mainnet"};
}
