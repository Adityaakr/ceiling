import {Wallet, getAddress, isHexString} from "ethers";
import {USDT0} from "./money.js";

export interface OkxCreds {
  apiKey: string;
  secret: string;
  passphrase: string;
  baseUrl: string;
}

export interface Config {
  rpcUrl: string;
  operatorKey: string;
  coverDesk: string;
  usdt0: string;
  host: string;
  port: number;
  publicUrl?: string;
  maxPremiumCents: bigint;
  dailySpendCents: bigint;
  payerLimit: number;
  payerWindowMs: number;
  maxTimeoutSeconds: number;
  okx?: OkxCreds;
  secrets: string[];
}

function required(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name]?.trim();
  if (!value) throw new Error(`Missing ${name}`);
  return value;
}

function portOf(env: NodeJS.ProcessEnv): number {
  const raw = env.PORT?.trim() ? env.PORT : env.CEILING_X402_PORT;
  const port = positiveInt(raw, 8787, "PORT");
  if (port > 65535) throw new Error("Invalid PORT");
  return port;
}

function hostOf(value: string | undefined): string {
  const host = value?.trim();
  return host && host.length > 0 ? host : "127.0.0.1";
}

function publicUrlOf(value: string | undefined): string | undefined {
  const raw = value?.trim();
  if (!raw) return undefined;
  const parsed = new URL(raw);
  if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost"))) {
    throw new Error("CEILING_X402_PUBLIC_URL must use https (or loopback http)");
  }
  return raw.replace(/\/$/, "");
}

function positiveInt(value: string | undefined, fallback: number, name: string): number {
  if (value === undefined || value.trim() === "") return fallback;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) throw new Error(`Invalid ${name}`);
  return parsed;
}

function positiveCents(value: string | undefined, fallback: bigint, name: string): bigint {
  if (value === undefined || value.trim() === "") return fallback;
  if (!/^\d+$/.test(value.trim())) throw new Error(`Invalid ${name}`);
  const parsed = BigInt(value.trim());
  if (parsed <= 0n) throw new Error(`Invalid ${name}`);
  return parsed;
}

function loopback(rpcUrl: string): boolean {
  const url = new URL(rpcUrl);
  return url.protocol === "http:" && (url.hostname === "127.0.0.1" || url.hostname === "localhost");
}

/** Reads the operator key and OKX credentials from the environment and nowhere else. */
export function configFromEnv(env: NodeJS.ProcessEnv = process.env): Config {
  const operatorKey = required(env, "COVER_OPERATOR_KEY");
  if (!isHexString(operatorKey, 32)) throw new Error("COVER_OPERATOR_KEY is not a 32-byte hex private key");
  try {
    new Wallet(operatorKey);
  } catch {
    throw new Error("COVER_OPERATOR_KEY is not a valid private key");
  }

  const rpcUrl = required(env, "XLAYER_RPC_URL");
  if (!loopback(rpcUrl) && env.COVER_ALLOW_REMOTE !== "1") {
    throw new Error("Refusing a non-loopback RPC. Set COVER_ALLOW_REMOTE=1 only for a deliberate remote X Layer endpoint.");
  }

  const apiKey = env.OKX_API_KEY?.trim() ?? "";
  const secret = (env.OKX_API_SECRET ?? env.OKX_SECRET_KEY)?.trim() ?? "";
  const passphrase = (env.OKX_API_PASSPHRASE ?? env.OKX_PASSPHRASE)?.trim() ?? "";
  let okx: OkxCreds | undefined;
  if (apiKey && secret) {
    if (!passphrase) throw new Error("OKX facilitator requires OKX_API_PASSPHRASE");
    okx = {
      apiKey,
      secret,
      passphrase,
      baseUrl: (env.OKX_API_BASE?.trim() || "https://web3.okx.com").replace(/\/$/, ""),
    };
  }

  const secrets = [operatorKey, apiKey, secret, passphrase].filter(value => value.length >= 8);
  return {
    rpcUrl,
    operatorKey,
    coverDesk: getAddress(required(env, "COVER_DESK")),
    usdt0: getAddress(env.COVER_USDT0?.trim() || USDT0),
    host: hostOf(env.CEILING_X402_HOST),
    port: portOf(env),
    publicUrl: publicUrlOf(env.CEILING_X402_PUBLIC_URL),
    maxPremiumCents: positiveCents(env.COVER_MAX_PREMIUM_CENTS, 2_000n, "COVER_MAX_PREMIUM_CENTS"),
    dailySpendCents: positiveCents(env.COVER_DAILY_SPEND_CENTS, 10_000n, "COVER_DAILY_SPEND_CENTS"),
    payerLimit: positiveInt(env.COVER_PAYER_LIMIT, 5, "COVER_PAYER_LIMIT"),
    payerWindowMs: positiveInt(env.COVER_PAYER_WINDOW_SECONDS, 3_600, "COVER_PAYER_WINDOW_SECONDS") * 1_000,
    maxTimeoutSeconds: positiveInt(env.COVER_PAYMENT_TIMEOUT_SECONDS, 300, "COVER_PAYMENT_TIMEOUT_SECONDS"),
    okx,
    secrets,
  };
}
