import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { POLICY_GATES } from "./gates.js";
import type { ApiKeyManager } from "./keys.js";

const CLIENT_PREFIX = "ceil_dcr_";
const CODE_PREFIX = "ceil_code_";
const REFRESH_PREFIX = "ceil_rt_";
const BASE64URL_RE = /^[A-Za-z0-9_-]+$/;
const MAX_REDIRECT_URIS = 10;
const MAX_REDIRECT_URI_LENGTH = 512;
const MAX_CLIENT_ID_LENGTH = 4096;
const AUTH_CODE_TTL_SECONDS = 300;
const REFRESH_TOKEN_TTL_SECONDS = 30 * 24 * 60 * 60;
const ACCESS_TOKEN_EXPIRES_IN = 86400;

type ClientRegistrationPayload = {
  id: string;
  iat: number;
} & (
  { redirect_uri_hashes: string[] } |
  { redirect_uris: string[] }
);

interface AuthCodePayload {
  id: string;
  client_id: string;
  redirect_uri: string;
  code_challenge: string;
  code_challenge_method: "S256";
  scope: string;
  exp: number;
}

interface RefreshTokenPayload {
  id: string;
  client_id: string;
  scope: "read-simulate";
  vault: string;
  exp: number;
}

export class OAuthError extends Error {
  constructor(
    readonly status: number,
    readonly errorCode: string,
    readonly errorDescription: string,
  ) {
    super(errorDescription);
    this.name = "OAuthError";
  }
}

export function buildProtectedResourceMetadata(serverUrl: string) {
  return {
    resource: `${serverUrl}/mcp`,
    authorization_servers: [serverUrl],
    scopes_supported: ["read-simulate"],
    bearer_methods_supported: ["header"],
  };
}

export function buildAuthorizationServerMetadata(serverUrl: string) {
  return {
    issuer: serverUrl,
    authorization_endpoint: `${serverUrl}/oauth/authorize`,
    token_endpoint: `${serverUrl}/oauth/token`,
    registration_endpoint: `${serverUrl}/oauth/register`,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none", "client_secret_post"],
    scopes_supported: ["read-simulate", "offline_access"],
  };
}

export function isAllowedRedirectUri(raw: string): boolean {
  if (!raw || raw.length > 2048 || raw !== raw.trim()) return false;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return false;
  }
  if (parsed.hash) return false;
  if (parsed.protocol === "https:") {
    return Boolean(parsed.hostname);
  }
  if (parsed.protocol === "http:") {
    return (
      parsed.hostname === "localhost" ||
      parsed.hostname === "127.0.0.1" ||
      parsed.hostname === "[::1]" ||
      parsed.hostname === "::1"
    );
  }
  return false;
}

export function verifyPkceS256(codeVerifier: string, codeChallenge: string): boolean {
  if (!codeVerifier || !codeChallenge) return false;
  if (codeVerifier.length < 43 || codeVerifier.length > 128) return false;
  if (!/^[A-Za-z0-9._~-]+$/.test(codeVerifier)) return false;
  const computed = createHash("sha256").update(codeVerifier, "utf8").digest("base64url");
  const a = Buffer.from(computed, "utf8");
  const b = Buffer.from(codeChallenge, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export class StatelessOAuthProvider {
  private readonly usedCodes = new Set<string>();
  private readonly now: () => number;

  constructor(
    private readonly keys: ApiKeyManager,
    options: { now?: () => number } = {},
  ) {
    this.now = options.now ?? (() => Date.now());
  }

  registerClient(body: Record<string, unknown>) {
    const rawUris = body.redirect_uris;
    if (!Array.isArray(rawUris) || rawUris.length === 0 || rawUris.length > MAX_REDIRECT_URIS) {
      throw new OAuthError(
        400,
        "invalid_redirect_uri",
        `redirect_uris must be an array of 1 to ${MAX_REDIRECT_URIS} valid URIs`,
      );
    }
    const redirectUris: string[] = [];
    const seen = new Set<string>();
    for (const item of rawUris) {
      if (typeof item !== "string") {
        throw new OAuthError(400, "invalid_redirect_uri", "Each redirect_uri must be a string");
      }
      if (item.length > MAX_REDIRECT_URI_LENGTH || !isAllowedRedirectUri(item)) {
        throw new OAuthError(
          400,
          "invalid_redirect_uri",
          "Each redirect_uri must use HTTPS or loopback HTTP and have no surrounding whitespace",
        );
      }
      if (!seen.has(item)) {
        seen.add(item);
        redirectUris.push(item);
      }
    }

    const clientNameRaw = typeof body.client_name === "string"
      ? body.client_name.replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, 64)
      : "";
    const clientName = clientNameRaw || "MCP Client";
    // Fixed-size hashes keep the signed client ID compact for long callback URLs.
    const registration: ClientRegistrationPayload = {
      id: `c_${randomBytes(6).toString("hex")}`,
      redirect_uri_hashes: redirectUris.map(hashRedirectUri),
      iat: Math.floor(this.now() / 1000),
    };
    const clientId = this.signToken(CLIENT_PREFIX, registration);

    return {
      client_id: clientId,
      client_name: clientName,
      redirect_uris: redirectUris,
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    };
  }

  validateAuthorizeParams(params: Record<string, string>) {
    const responseType = params.response_type || "code";
    if (responseType !== "code") {
      throw new OAuthError(400, "unsupported_response_type", "Only response_type=code is supported");
    }
    const clientId = (params.client_id ?? "").trim();
    if (!clientId || clientId.length > MAX_CLIENT_ID_LENGTH) {
      throw new OAuthError(400, "invalid_client", "Missing or invalid client_id");
    }
    const client = this.verifySignedPayload<ClientRegistrationPayload>(
      CLIENT_PREFIX,
      clientId,
      isClientRegistrationPayload,
    );
    if (!client) {
      throw new OAuthError(
        400,
        "invalid_client",
        "Unknown or legacy client_id without signed redirect_uri binding. Re-register via POST /oauth/register.",
      );
    }
    const redirectUri = params.redirect_uri ?? "";
    const registered = isAllowedRedirectUri(redirectUri) && (
      "redirect_uri_hashes" in client
        ? client.redirect_uri_hashes.includes(hashRedirectUri(redirectUri))
        : client.redirect_uris.includes(redirectUri)
    );
    if (!registered) {
      throw new OAuthError(
        400,
        "invalid_redirect_uri",
        "redirect_uri does not exactly match any registered redirect_uri for this client_id",
      );
    }
    const codeChallenge = (params.code_challenge ?? "").trim();
    if (!codeChallenge || !BASE64URL_RE.test(codeChallenge)) {
      throw new OAuthError(400, "invalid_request", "Missing or invalid PKCE code_challenge");
    }
    const codeChallengeMethod = (params.code_challenge_method || "S256").trim();
    if (codeChallengeMethod !== "S256") {
      throw new OAuthError(400, "invalid_request", "Only PKCE code_challenge_method=S256 is supported");
    }
    const state = (params.state ?? "").slice(0, 512);
    const scope = normalizeRequestedScope(params.scope);
    const resource = (params.resource ?? "").trim().slice(0, 512);

    return {
      clientId,
      clientDisplayId: client.id,
      redirectUri,
      codeChallenge,
      codeChallengeMethod: "S256" as const,
      state,
      scope,
      resource,
    };
  }

  renderConsentHtml(
    validated: ReturnType<StatelessOAuthProvider["validateAuthorizeParams"]>,
    vault: string,
  ): string {
    const redirectHost = safeHost(validated.redirectUri);
    const shortVault = vault.length > 14 ? `${vault.slice(0, 6)}…${vault.slice(-4)}` : vault;

    return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>Authorize Ceiling MCP — X Layer Mainnet</title>
  <style>
    :root { --ink:#0A0E17; --body:#334155; --muted:#64748B; --line:#E2E8F0; --bg:#F8FAFC; --card:#FFFFFF; --cobalt:#2563EB; --emerald:#059669; }
    * { box-sizing:border-box; }
    body { margin:0; min-height:100vh; display:grid; place-items:center; padding:20px; background:var(--bg); color:var(--ink); font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif; }
    .card { width:100%; max-width:460px; background:var(--card); border:1px solid var(--line); border-radius:16px; padding:26px; box-shadow:0 12px 32px rgba(10,14,23,0.06); }
    .brand { display:flex; align-items:center; justify-content:space-between; gap:10px; margin-bottom:18px; }
    .logo { display:flex; align-items:center; gap:9px; font-weight:750; font-size:1.05rem; letter-spacing:-0.02em; color:var(--ink); }
    .mark { width:30px; height:30px; display:inline-flex; align-items:center; justify-content:center; flex-shrink:0; }
    .pill { display:inline-flex; align-items:center; gap:6px; padding:4px 10px; border-radius:999px; font-size:0.74rem; font-weight:600; background:#ECFDF5; color:#065F46; border:1px solid #A7F3D0; }
    h1 { margin:0 0 8px; font-size:1.25rem; letter-spacing:-0.02em; }
    p { margin:0 0 16px; color:var(--body); font-size:0.9rem; line-height:1.5; }
    .box { background:var(--bg); border:1px solid var(--line); border-radius:11px; padding:13px 14px; margin-bottom:18px; display:grid; gap:9px; font-size:0.84rem; }
    .row { display:flex; justify-content:space-between; gap:10px; }
    .row span { color:var(--muted); }
    .row strong { font-family:ui-monospace,SFMono-Regular,Menlo,monospace; font-size:0.79rem; color:var(--ink); word-break:break-all; text-align:right; }
    .perm { margin:0; padding-left:18px; color:var(--body); font-size:0.84rem; line-height:1.55; }
    .perm li { margin-bottom:5px; }
    .actions { display:flex; gap:10px; margin-top:20px; }
    button { flex:1; min-height:42px; border-radius:10px; font-size:0.88rem; font-weight:650; cursor:pointer; border:1px solid transparent; }
    .primary { background:var(--ink); color:#fff; }
    .primary:hover { background:#1E293B; }
    .secondary { background:#fff; color:var(--body); border-color:var(--line); }
    .secondary:hover { background:var(--bg); }
    .foot { margin-top:14px; font-size:0.75rem; color:var(--muted); text-align:center; }
  </style>
</head>
<body>
  <main class="card">
    <div class="brand">
      <div class="logo"><span class="mark" aria-hidden="true"><svg width="30" height="30" viewBox="0 0 100 100" fill="currentColor" xmlns="http://www.w3.org/2000/svg"><path d="M35 14.5H78.2C79.4 14.5 80.5 15.1 81.2 16L90 27.1H36.6C35.2 27.1 33.9 27.7 32.9 28.6L24.5 37C23.6 38 23.1 39.2 23.1 40.6V62.3C23.1 63.6 23.6 64.9 24.5 65.8L31.9 73.1C32.8 73.8 33.9 74.2 35.1 74.2H85.9L76.3 83.8C75.3 84.9 73.8 85.5 72.3 85.5H33.2C30.4 85.5 27.7 84.4 25.8 82.4L13.1 69.8C11.2 67.8 10.1 65.2 10.1 62.4V39.2C10.1 36.4 11.2 33.8 13.1 31.8L27.5 17.6C29.5 15.6 32.2 14.5 35 14.5Z"/><path d="M33.1 34.5H90L81.5 43H25.3L33.1 34.5Z"/><path d="M30.9 65.1C30.9 64.1 31.6 63.2 32.6 62.9L43.6 59.8V68.8H30.9V65.1Z"/><path d="M46.1 59.4C46.1 58.3 46.8 57.4 47.8 57.1L59.7 53.3V68.8H46.1V59.4Z"/><path d="M62.3 52.8C62.3 51.7 63 50.8 64 50.4L74.3 46.9C75.1 46.6 75.8 47.2 75.8 48V68.8H62.3V52.8Z"/></svg></span> Ceiling</div>
      <span class="pill">Zero-Spend Safe · X Layer (196)</span>
    </div>
    <h1>Connect to Ceiling MCP</h1>
    <p><strong>${escapeHtml(redirectHost)}</strong> is requesting access to your Ceiling Agent Gateway with read-only mainnet access and safe TapeOut Chip #3 simulations.</p>
    <div class="box">
      <div class="row"><span>Permission</span><strong>Read live X Layer mainnet + safe TapeOut chip evaluation (zero spend)</strong></div>
      <div class="row"><span>Scope</span><strong>${escapeHtml(validated.scope)}</strong></div>
      <div class="row"><span>Vault</span><strong>${escapeHtml(shortVault)}</strong></div>
      <div class="row"><span>Client ID</span><strong>${escapeHtml(validated.clientDisplayId)}</strong></div>
    </div>
    <ul class="perm">
      <li>Reads live X Layer mainnet (chain 196) vault balance, P1–P7 certificate, payments, and cover quotes.</li>
      <li>Evaluates <code>ceiling_pay</code> live against TapeOut Chip #3 (${POLICY_GATES} NAND) with <code>simulated: true, broadcast: false</code>.</li>
      <li><strong>Never</strong> broadcasts mainnet transactions or spends operator USDT0/OKB.</li>
    </ul>
    <form method="POST" action="/oauth/authorize">
      <input type="hidden" name="continue_in_browser" value="1">
      <input type="hidden" name="client_id" value="${escapeHtml(validated.clientId)}">
      <input type="hidden" name="redirect_uri" value="${escapeHtml(validated.redirectUri)}">
      <input type="hidden" name="code_challenge" value="${escapeHtml(validated.codeChallenge)}">
      <input type="hidden" name="code_challenge_method" value="S256">
      <input type="hidden" name="state" value="${escapeHtml(validated.state)}">
      <input type="hidden" name="scope" value="${escapeHtml(validated.scope)}">
      <input type="hidden" name="resource" value="${escapeHtml(validated.resource)}">
      <div class="actions">
        <button type="submit" name="decision" value="deny" class="secondary">Cancel</button>
        <button type="submit" name="decision" value="approve" class="primary">Approve &amp; Connect</button>
      </div>
    </form>
    <div class="foot">Stateless OAuth 2.1 + PKCE (S256) · TapeOut Processor #499</div>
  </main>
</body>
</html>`;
  }

  approveAuthorize(params: Record<string, string>): string {
    const validated = this.validateAuthorizeParams(params);
    const redirect = new URL(validated.redirectUri);

    if (params.decision === "deny") {
      redirect.searchParams.set("error", "access_denied");
      redirect.searchParams.set("error_description", "User denied authorization");
      if (validated.state) redirect.searchParams.set("state", validated.state);
      return redirect.toString();
    }

    const nowSec = Math.floor(this.now() / 1000);
    const payload: AuthCodePayload = {
      id: `ac_${randomBytes(9).toString("hex")}`,
      client_id: validated.clientId,
      redirect_uri: validated.redirectUri,
      code_challenge: validated.codeChallenge,
      code_challenge_method: "S256",
      scope: validated.scope,
      exp: nowSec + AUTH_CODE_TTL_SECONDS,
    };
    const code = this.signToken(CODE_PREFIX, payload);
    redirect.searchParams.set("code", code);
    if (validated.state) redirect.searchParams.set("state", validated.state);
    return redirect.toString();
  }

  exchangeToken(params: Record<string, string>, defaultVault: string) {
    const grantType = (params.grant_type ?? "").trim();

    if (grantType === "authorization_code") {
      const code = (params.code ?? "").trim();
      const codeVerifier = (params.code_verifier ?? "").trim();
      const redirectUri = params.redirect_uri ?? "";
      const clientId = (params.client_id ?? "").trim();

      if (!code || !codeVerifier) {
        throw new OAuthError(400, "invalid_request", "Missing code or code_verifier");
      }

      const payload = this.verifyToken<AuthCodePayload>(CODE_PREFIX, code, isAuthCodePayload);
      if (!payload) {
        throw new OAuthError(400, "invalid_grant", "Authorization code is invalid or expired");
      }
      if (this.usedCodes.has(payload.id)) {
        throw new OAuthError(400, "invalid_grant", "Authorization code has already been used");
      }
      if (clientId && clientId !== payload.client_id) {
        throw new OAuthError(400, "invalid_grant", "client_id does not match authorization code");
      }
      if (redirectUri && redirectUri !== payload.redirect_uri) {
        throw new OAuthError(400, "invalid_grant", "redirect_uri does not match authorization code");
      }
      if (!verifyPkceS256(codeVerifier, payload.code_challenge)) {
        throw new OAuthError(400, "invalid_grant", "PKCE S256 code_verifier verification failed");
      }

      this.usedCodes.add(payload.id);
      if (this.usedCodes.size > 4096) {
        this.usedCodes.clear();
      }

      return this.mintTokenResponse(payload.client_id, defaultVault);
    }

    if (grantType === "refresh_token") {
      const refreshToken = (params.refresh_token ?? "").trim();
      const clientId = (params.client_id ?? "").trim();
      if (!refreshToken) {
        throw new OAuthError(400, "invalid_request", "Missing refresh_token");
      }

      const payload = this.verifyToken<RefreshTokenPayload>(REFRESH_PREFIX, refreshToken, isRefreshTokenPayload);
      if (!payload) {
        throw new OAuthError(400, "invalid_grant", "Refresh token is invalid or expired");
      }
      if (clientId && clientId !== payload.client_id) {
        throw new OAuthError(400, "invalid_grant", "client_id does not match refresh token");
      }

      return this.mintTokenResponse(payload.client_id, payload.vault || defaultVault);
    }

    throw new OAuthError(
      400,
      "unsupported_grant_type",
      "Supported grant_types are authorization_code and refresh_token",
    );
  }

  private mintTokenResponse(clientId: string, defaultVault: string) {
    const parsedClient = this.verifySignedPayload<ClientRegistrationPayload>(
      CLIENT_PREFIX,
      clientId,
      isClientRegistrationPayload,
    );
    const shortClient = parsedClient ? parsedClient.id : clientId.slice(0, 32);
    const label = `OAuth: ${shortClient}`;
    const issued = this.keys.issueWithoutRateLimit({
      label,
      defaultVault,
    });
    const nowSec = Math.floor(this.now() / 1000);
    const refreshPayload: RefreshTokenPayload = {
      id: `rt_${randomBytes(9).toString("hex")}`,
      client_id: clientId,
      scope: "read-simulate",
      vault: issued.vault,
      exp: nowSec + REFRESH_TOKEN_TTL_SECONDS,
    };
    const refreshToken = this.signToken(REFRESH_PREFIX, refreshPayload);
    return {
      access_token: issued.key,
      token_type: "Bearer",
      expires_in: ACCESS_TOKEN_EXPIRES_IN,
      scope: "read-simulate",
      refresh_token: refreshToken,
    };
  }

  private signToken(prefix: string, payload: object): string {
    const payloadB64 = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
    const sigB64 = createHmac("sha256", this.keys.getSigningKey()).update(`${prefix}${payloadB64}`).digest("base64url");
    return `${prefix}${payloadB64}.${sigB64}`;
  }

  private verifySignedPayload<T>(
    prefix: string,
    raw: string,
    guard: (value: unknown) => value is T,
  ): T | null {
    if (!raw.startsWith(prefix)) return null;
    const body = raw.slice(prefix.length);
    const dot = body.indexOf(".");
    if (dot <= 0 || dot !== body.lastIndexOf(".")) return null;
    const payloadB64 = body.slice(0, dot);
    const sigB64 = body.slice(dot + 1);
    if (!payloadB64 || !sigB64 || !BASE64URL_RE.test(payloadB64) || !BASE64URL_RE.test(sigB64)) {
      return null;
    }
    const expectedSig = createHmac("sha256", this.keys.getSigningKey()).update(`${prefix}${payloadB64}`).digest();
    const providedSig = Buffer.from(sigB64, "base64url");
    if (providedSig.length !== expectedSig.length || providedSig.toString("base64url") !== sigB64) {
      return null;
    }
    if (!timingSafeEqual(providedSig, expectedSig)) return null;

    let parsed: unknown;
    try {
      parsed = JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8"));
    } catch {
      return null;
    }
    if (!guard(parsed)) return null;
    return parsed;
  }

  private verifyToken<T extends { exp: number }>(
    prefix: string,
    raw: string,
    guard: (value: unknown) => value is T,
  ): T | null {
    const parsed = this.verifySignedPayload(prefix, raw, guard);
    if (!parsed) return null;
    const nowSec = Math.floor(this.now() / 1000);
    if (parsed.exp <= nowSec) return null;
    return parsed;
  }
}

export function renderAuthorizationHandoff(location: string): string {
  const callback = escapeHtml(location);
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <meta http-equiv="refresh" content="0; url=${callback}">
  <title>Continue to the requesting app</title>
</head>
<body>
  <p><a href="${callback}">Continue to the requesting app</a></p>
</body>
</html>`;
}

function normalizeRequestedScope(raw?: string): string {
  if (!raw || !raw.trim()) return "read-simulate";
  const parts = raw.trim().split(/\s+/).filter(s => s === "read-simulate" || s === "offline_access");
  return parts.length > 0 ? Array.from(new Set(parts)).join(" ") : "read-simulate";
}

function hashRedirectUri(uri: string): string {
  // Hash the original string without normalizing its UTF-16 code units.
  return createHash("sha256").update(uri, "utf16le").digest("base64url");
}

function isClientRegistrationPayload(value: unknown): value is ClientRegistrationPayload {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const p = value as Record<string, unknown>;
  if (
    typeof p.id !== "string" || p.id.length === 0 || p.id.length > 32 ||
    typeof p.iat !== "number" || !Number.isFinite(p.iat) || p.iat <= 0
  ) {
    return false;
  }
  if ("redirect_uri_hashes" in p) {
    const hashes = p.redirect_uri_hashes;
    return Array.isArray(hashes) && hashes.length > 0 && hashes.length <= MAX_REDIRECT_URIS &&
      hashes.every(hash => typeof hash === "string" && hash.length === 43 && BASE64URL_RE.test(hash));
  }
  // Previously signed payloads contain the literal URI list.
  return Array.isArray(p.redirect_uris) &&
    p.redirect_uris.length > 0 && p.redirect_uris.length <= MAX_REDIRECT_URIS &&
    p.redirect_uris.every(
      uri => typeof uri === "string" && uri.length <= MAX_REDIRECT_URI_LENGTH && isAllowedRedirectUri(uri),
    );
}

function isAuthCodePayload(value: unknown): value is AuthCodePayload {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const p = value as Record<string, unknown>;
  return (
    typeof p.id === "string" && p.id.length > 0 &&
    typeof p.client_id === "string" && p.client_id.length > 0 &&
    typeof p.redirect_uri === "string" && isAllowedRedirectUri(p.redirect_uri) &&
    typeof p.code_challenge === "string" && p.code_challenge.length > 0 &&
    p.code_challenge_method === "S256" &&
    typeof p.scope === "string" &&
    typeof p.exp === "number" && Number.isFinite(p.exp)
  );
}

function isRefreshTokenPayload(value: unknown): value is RefreshTokenPayload {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const p = value as Record<string, unknown>;
  return (
    typeof p.id === "string" && p.id.length > 0 &&
    typeof p.client_id === "string" && p.client_id.length > 0 &&
    p.scope === "read-simulate" &&
    typeof p.vault === "string" && p.vault.length > 0 &&
    typeof p.exp === "number" && Number.isFinite(p.exp)
  );
}

function safeHost(uri: string): string {
  try {
    return new URL(uri).host;
  } catch {
    return "MCP Client";
  }
}

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}
