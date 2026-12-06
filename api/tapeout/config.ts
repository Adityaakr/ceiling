import {isAbsolute, relative, resolve} from "node:path";
import {fileURLToPath} from "node:url";
import {getAddress, isHexString} from "ethers";
import {collectSecrets} from "./redact.js";

const root = fileURLToPath(new URL("../..", import.meta.url));
export const defaultUsdt0 = "0x779Ded0c9e1022225f8E0630b35a9b54bE713736";
const defaultFee = 1_000_000n;
const defaultSpendCap = 50_000_000_000_000_000n;

export interface TapeoutConfig {
  rpc: string;
  host: string;
  port: number;
  journalPath: string;
  processor: string;
  registry: string;
  vaultCodehash: string;
  usdt: string;
  operator?: string;
  operatorKey?: string;
  proverKey: string;
  fee: bigint;
  maxGates: number;
  ownerDailyLimit: number;
  dailySpendCapWei: bigint;
  forkSend: boolean;
  mainnetSend: boolean;
  testHooks: boolean;
  secrets: string[];
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): TapeoutConfig {
  const rpc = env.XLAYER_RPC_URL ?? "https://rpc.xlayer.tech";
  const proverKey = env.CEILING_PROVER_KEY ?? "";
  if (!/^0x[0-9a-fA-F]{64}$/.test(proverKey)) {
    throw new Error("Set CEILING_PROVER_KEY to the registry prover's hex key");
  }
  const operatorKey = env.CEILING_OPERATOR_KEY || undefined;
  if (operatorKey && !/^0x[0-9a-fA-F]{64}$/.test(operatorKey)) {
    throw new Error("CEILING_OPERATOR_KEY must be a hex private key");
  }
  const journalPath = env.CEILING_TAPEOUT_JOURNAL ?? "";
  if (!journalPath || !isAbsolute(journalPath)) {
    throw new Error("Set CEILING_TAPEOUT_JOURNAL to an absolute path outside the worktree");
  }
  const fromRoot = relative(root, resolve(journalPath));
  if (fromRoot === "" || (!fromRoot.startsWith("..") && !isAbsolute(fromRoot))) {
    throw new Error("CEILING_TAPEOUT_JOURNAL must be outside the worktree");
  }
  if (env.CEILING_TAPEOUT_TEST_HOOKS === "1" && env.CEILING_MAINNET_SEND === "1") {
    throw new Error("Test hooks cannot be enabled together with CEILING_MAINNET_SEND");
  }
  return {
    rpc,
    host: env.CEILING_TAPEOUT_HOST || "127.0.0.1",
    port: integer(env.CEILING_TAPEOUT_PORT, 8787, 1, 65535, "CEILING_TAPEOUT_PORT"),
    journalPath,
    processor: address(env.CEILING_PROCESSOR, "CEILING_PROCESSOR"),
    registry: address(env.CEILING_REGISTRY, "CEILING_REGISTRY"),
    vaultCodehash: hash(env.CEILING_VAULT_CODEHASH, "CEILING_VAULT_CODEHASH"),
    usdt: env.CEILING_USDT0 ? address(env.CEILING_USDT0, "CEILING_USDT0") : defaultUsdt0,
    operator: env.CEILING_OPERATOR ? address(env.CEILING_OPERATOR, "CEILING_OPERATOR") : undefined,
    operatorKey,
    proverKey,
    fee: big(env.CEILING_TAPEOUT_FEE, defaultFee, "CEILING_TAPEOUT_FEE"),
    maxGates: integer(env.CEILING_TAPEOUT_MAX_GATES, 2000, 1, 10_000, "CEILING_TAPEOUT_MAX_GATES"),
    ownerDailyLimit: integer(env.CEILING_TAPEOUT_OWNER_DAILY_LIMIT, 5, 1, 100, "CEILING_TAPEOUT_OWNER_DAILY_LIMIT"),
    dailySpendCapWei: big(env.CEILING_OPERATOR_DAILY_SPEND_CAP, defaultSpendCap, "CEILING_OPERATOR_DAILY_SPEND_CAP"),
    forkSend: env.CEILING_FORK_SEND === "1",
    mainnetSend: env.CEILING_MAINNET_SEND === "1",
    testHooks: env.CEILING_TAPEOUT_TEST_HOOKS === "1",
    secrets: collectSecrets(env),
  };
}

function address(value: string | undefined, name: string) {
  try {
    return getAddress(value ?? "");
  } catch {
    throw new Error(`Set ${name} to an address`);
  }
}

function hash(value: string | undefined, name: string) {
  if (!value || !isHexString(value, 32) || /^0x0{64}$/i.test(value)) {
    throw new Error(`Set ${name} to a non-zero 32-byte hash`);
  }
  return value.toLowerCase();
}

function integer(value: string | undefined, fallback: number, min: number, max: number, name: string) {
  if (!value) return fallback;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
    throw new Error(`${name} is out of range`);
  }
  return parsed;
}

function big(value: string | undefined, fallback: bigint, name: string) {
  if (!value) return fallback;
  if (!/^[0-9]+$/.test(value)) throw new Error(`${name} must be a base-unit integer`);
  const parsed = BigInt(value);
  if (parsed <= 0n) throw new Error(`${name} must be positive`);
  if (name === "CEILING_TAPEOUT_FEE" && parsed > 100_000_000n) {
    throw new Error("CEILING_TAPEOUT_FEE must be 1 to 100000000 USDT0 base units (6 decimals)");
  }
  return parsed;
}
