import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { getAddress } from "ethers";
import { POLICY_GATES } from "./gates.js";
import { GatewayError } from "./types.js";

export const KEY_PREFIX = "ceil_v1_";
export const MAX_KEY_LABEL_LENGTH = 48;
export const DEFAULT_KEY_LABEL = "Personal MCP Key";
export const DEFAULT_KEY_RATE_LIMIT_PER_HOUR = 25;
export const READ_SIMULATE_PAY_NOTE =
  `Evaluated live against TapeOut Chip #3 (${POLICY_GATES} NAND) on X Layer mainnet. Self-service API keys are read+simulate only and never broadcast or spend operator funds.`;

export type AuthScope = "master" | "read-simulate";

export interface SelfServiceKeyPayload {
  id: string;
  sub: "self-service";
  scope: "read-simulate";
  label: string;
  vault: string;
  iat: number;
}

export interface AuthPrincipal {
  keyId: string;
  label: string;
  scope: AuthScope;
  master: boolean;
  vault: string;
  createdAt: string | null;
}

export interface IssuedSelfServiceKey {
  key: string;
  keyId: string;
  prefix: string;
  label: string;
  scope: "read-simulate";
  vault: string;
  createdAt: string;
}

export interface ApiKeyManagerOptions {
  masterToken?: string;
  signingSecret?: string;
  rateLimitPerHour?: number;
  now?: () => number;
}

const BASE64URL_RE = /^[A-Za-z0-9_-]+$/;
const EVM_ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
const ONE_HOUR_MS = 60 * 60 * 1000;

export function deriveSigningKey(options: { signingSecret?: string; masterToken?: string }): Buffer {
  const explicit = options.signingSecret?.trim();
  if (explicit) {
    return createHash("sha256").update(explicit, "utf8").digest();
  }
  const master = options.masterToken?.trim();
  if (master) {
    return createHash("sha256").update(`ceiling-self-service-v1:${master}`, "utf8").digest();
  }
  return randomBytes(32);
}

export function maskApiKey(key: string): string {
  const tail = key.slice(-4);
  return `${KEY_PREFIX}••••${tail}`;
}

export class ApiKeyManager {
  private readonly masterToken?: string;
  private readonly signingKey: Buffer;
  private readonly rateLimitPerHour: number;
  private readonly now: () => number;
  private readonly revokedIds = new Set<string>();
  private readonly ipTimestamps = new Map<string, number[]>();

  constructor(options: ApiKeyManagerOptions = {}) {
    this.masterToken = options.masterToken?.trim() || undefined;
    this.signingKey = deriveSigningKey({
      signingSecret: options.signingSecret,
      masterToken: this.masterToken,
    });
    this.rateLimitPerHour = options.rateLimitPerHour ?? DEFAULT_KEY_RATE_LIMIT_PER_HOUR;
    this.now = options.now ?? (() => Date.now());
  }

  hasMasterToken(): boolean {
    return Boolean(this.masterToken);
  }

  getSigningKey(): Buffer {
    return this.signingKey;
  }

  issue(input: {
    label?: unknown;
    vault?: unknown;
    defaultVault: string;
    clientIp: string;
  }): IssuedSelfServiceKey {
    const nowMs = this.now();
    this.checkRateLimit(input.clientIp, nowMs);

    const label = validateLabel(input.label);
    const vault = validateVault(input.vault, input.defaultVault);

    this.recordRateLimit(input.clientIp, nowMs);
    return this.mintKey({ label, vault, nowMs });
  }

  issueWithoutRateLimit(input: {
    label?: unknown;
    vault?: unknown;
    defaultVault: string;
  }): IssuedSelfServiceKey {
    const nowMs = this.now();
    const label = validateLabel(input.label);
    const vault = validateVault(input.vault, input.defaultVault);
    return this.mintKey({ label, vault, nowMs });
  }

  private mintKey(input: { label: string; vault: string; nowMs: number }): IssuedSelfServiceKey {
    const id = `ck_${randomBytes(9).toString("hex")}`;
    const iat = Math.floor(input.nowMs / 1000);
    const payload: SelfServiceKeyPayload = {
      id,
      sub: "self-service",
      scope: "read-simulate",
      label: input.label,
      vault: input.vault,
      iat,
    };

    const payloadB64 = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
    const sigB64 = createHmac("sha256", this.signingKey).update(payloadB64).digest("base64url");
    const key = `${KEY_PREFIX}${payloadB64}.${sigB64}`;

    return {
      key,
      keyId: id,
      prefix: maskApiKey(key),
      label: input.label,
      scope: "read-simulate",
      vault: input.vault,
      createdAt: new Date(iat * 1000).toISOString(),
    };
  }

  verifyBearer(rawToken: string, defaultVault: string): AuthPrincipal | null {
    const trimmed = rawToken.trim();
    if (!trimmed) return null;

    if (this.masterToken && safeStringEqual(trimmed, this.masterToken)) {
      return {
        keyId: "master",
        label: "Operator Master Token",
        scope: "master",
        master: true,
        vault: defaultVault,
        createdAt: null,
      };
    }

    return this.verifySelfServiceOnly(trimmed);
  }

  /**
   * Verifies ONLY stateless HMAC self-service (`ceil_v1_...`) keys.
   * Never accepts the operator master token — safe for query-param (`?token=`) auth.
   */
  verifySelfServiceOnly(rawToken: string): AuthPrincipal | null {
    const trimmed = rawToken.trim();
    if (!trimmed || !trimmed.startsWith(KEY_PREFIX)) return null;
    const body = trimmed.slice(KEY_PREFIX.length);
    const dot = body.indexOf(".");
    if (dot <= 0 || dot !== body.lastIndexOf(".")) return null;

    const payloadB64 = body.slice(0, dot);
    const sigB64 = body.slice(dot + 1);
    if (!payloadB64 || !sigB64 || !BASE64URL_RE.test(payloadB64) || !BASE64URL_RE.test(sigB64)) {
      return null;
    }

    const expectedSig = createHmac("sha256", this.signingKey).update(payloadB64).digest();
    const providedSig = Buffer.from(sigB64, "base64url");
    if (providedSig.length !== expectedSig.length || providedSig.toString("base64url") !== sigB64) {
      return null;
    }
    if (!timingSafeEqual(providedSig, expectedSig)) {
      return null;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8"));
    } catch {
      return null;
    }

    if (!isValidPayload(parsed)) return null;
    if (this.revokedIds.has(parsed.id)) return null;

    return {
      keyId: parsed.id,
      label: parsed.label,
      scope: parsed.scope,
      master: false,
      vault: parsed.vault,
      createdAt: new Date(parsed.iat * 1000).toISOString(),
    };
  }

  revoke(keyId: string): void {
    this.revokedIds.add(keyId);
  }

  isRevoked(keyId: string): boolean {
    return this.revokedIds.has(keyId);
  }

  private checkRateLimit(clientIp: string, nowMs: number): void {
    if (!Number.isFinite(this.rateLimitPerHour) || this.rateLimitPerHour <= 0) return;
    const cutoff = nowMs - ONE_HOUR_MS;
    const key = clientIp || "unknown";
    const existing = this.ipTimestamps.get(key) ?? [];
    const recent = existing.filter(ts => ts > cutoff);
    if (recent.length >= this.rateLimitPerHour) {
      this.ipTimestamps.set(key, recent);
      throw new GatewayError(
        429,
        "rate_limited",
        `Rate limit exceeded: maximum ${this.rateLimitPerHour} self-service API keys per hour per IP.`,
      );
    }
  }

  private recordRateLimit(clientIp: string, nowMs: number): void {
    if (!Number.isFinite(this.rateLimitPerHour) || this.rateLimitPerHour <= 0) return;
    const cutoff = nowMs - ONE_HOUR_MS;
    const key = clientIp || "unknown";
    const recent = (this.ipTimestamps.get(key) ?? []).filter(ts => ts > cutoff);
    recent.push(nowMs);
    this.ipTimestamps.set(key, recent);
    // Keep memory bounded if many distinct IPs hit the endpoint over long uptime.
    if (this.ipTimestamps.size > 4096) {
      for (const [ip, times] of this.ipTimestamps) {
        const active = times.filter(ts => ts > cutoff);
        if (active.length === 0) this.ipTimestamps.delete(ip);
        else this.ipTimestamps.set(ip, active);
      }
    }
  }
}

function validateLabel(raw: unknown): string {
  if (raw === undefined || raw === null) return DEFAULT_KEY_LABEL;
  if (typeof raw !== "string") {
    throw new GatewayError(400, "invalid_label", "Key label must be a string");
  }
  const cleaned = raw.replace(/[\u0000-\u001f\u007f]+/g, " ").trim();
  if (cleaned.length === 0) return DEFAULT_KEY_LABEL;
  if (cleaned.length > MAX_KEY_LABEL_LENGTH) {
    throw new GatewayError(400, "invalid_label", `Key label must be at most ${MAX_KEY_LABEL_LENGTH} characters`);
  }
  return cleaned;
}

function validateVault(raw: unknown, defaultVault: string): string {
  if (raw === undefined || raw === null || raw === "") {
    return EVM_ADDRESS_RE.test(defaultVault) ? getAddress(defaultVault) : defaultVault;
  }
  if (typeof raw !== "string" || !EVM_ADDRESS_RE.test(raw.trim())) {
    throw new GatewayError(400, "invalid_vault", "Vault must be a 0x-prefixed 40-hex-character EVM address");
  }
  return getAddress(raw.trim());
}

function isValidPayload(value: unknown): value is SelfServiceKeyPayload {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const p = value as Record<string, unknown>;
  return (
    typeof p.id === "string" && p.id.length > 0 && p.id.length <= 64 &&
    p.sub === "self-service" &&
    p.scope === "read-simulate" &&
    typeof p.label === "string" && p.label.length > 0 && p.label.length <= MAX_KEY_LABEL_LENGTH &&
    typeof p.vault === "string" && p.vault.length > 0 &&
    typeof p.iat === "number" && Number.isFinite(p.iat) && p.iat > 0
  );
}

function safeStringEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}
