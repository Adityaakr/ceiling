import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { buildAgentCard, buildGatewayLlmsTxt, buildMcpManifest } from "./discovery.js";
import { scrubSecrets } from "./explain.js";
import { POLICY_GATES } from "./gates.js";
import { ApiKeyManager, READ_SIMULATE_PAY_NOTE, type AuthPrincipal } from "./keys.js";
import { handleMcpPayload } from "./mcp-http.js";
import {
  OAuthError,
  StatelessOAuthProvider,
  buildAuthorizationServerMetadata,
  buildProtectedResourceMetadata,
  renderAuthorizationHandoff,
} from "./oauth.js";
import { buildOpenApiSpec } from "./openapi.js";
import { GatewayError, type GatewayBackend } from "./types.js";

const MAX_BODY_BYTES = 128 * 1024;

export interface GatewayServerOptions {
  host?: string;
  port?: number;
  token?: string;
  signingSecret?: string;
  keyRateLimitPerHour?: number;
  publicUrl?: string;
}

export interface RunningGatewayServer {
  url: string;
  host: string;
  port: number;
  mode: GatewayBackend["mode"];
  close: () => Promise<void>;
}

const CORS_HEADERS: Record<string, string> = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, DELETE, OPTIONS",
  "access-control-allow-headers": "Authorization, Content-Type, Accept, Mcp-Session-Id, Mcp-Protocol-Version, Last-Event-ID",
  "access-control-expose-headers": "Mcp-Session-Id",
};

export async function startGatewayServer(
  backend: GatewayBackend,
  options: GatewayServerOptions = {},
): Promise<RunningGatewayServer> {
  const host = options.host ?? "127.0.0.1";
  const port = options.port ?? 8788;
  const token = options.token && options.token.trim().length > 0 ? options.token.trim() : undefined;
  const publicUrl = options.publicUrl && options.publicUrl.trim().length > 0
    ? options.publicUrl.trim().replace(/\/+$/, "")
    : undefined;
  const keys = new ApiKeyManager({
    masterToken: token,
    signingSecret: options.signingSecret,
    rateLimitPerHour: options.keyRateLimitPerHour,
  });
  const oauth = new StatelessOAuthProvider(keys);

  const server = createServer((req, res) => {
    void handleRequest(backend, req, res, { token, publicUrl, keys, oauth });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => resolve());
  });

  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Ceiling gateway server failed to bind");
  }
  const displayHost = host === "0.0.0.0" || host === "::" ? "127.0.0.1" : host;
  const url = `http://${displayHost}:${address.port}`;

  return {
    url,
    host,
    port: address.port,
    mode: backend.mode,
    close: () => new Promise<void>((resolve, reject) => {
      server.close(error => {
        backend.close();
        if (error) reject(error);
        else resolve();
      });
    }),
  };
}

async function handleRequest(
  backend: GatewayBackend,
  req: IncomingMessage,
  res: ServerResponse,
  options: { token?: string; publicUrl?: string; keys: ApiKeyManager; oauth: StatelessOAuthProvider },
): Promise<void> {
  try {
    const method = (req.method ?? "GET").toUpperCase();
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const pathname = url.pathname;

    if (method === "OPTIONS") {
      res.writeHead(204, CORS_HEADERS);
      res.end();
      return;
    }

    if (method === "GET" && pathname === "/health") {
      sendJson(res, 200, await backend.health(Boolean(options.token)));
      return;
    }

    if (method === "GET" && pathname === "/openapi.json") {
      const serverUrl = options.publicUrl ?? inferServerUrl(req);
      const spec = buildOpenApiSpec({
        serverUrl,
        mode: backend.mode,
        authRequired: Boolean(options.token),
      });
      sendJson(res, 200, spec);
      return;
    }

    if (method === "GET" && pathname === "/llms.txt") {
      const serverUrl = options.publicUrl ?? inferServerUrl(req);
      const health = await backend.health(Boolean(options.token));
      sendText(res, 200, buildGatewayLlmsTxt({ serverUrl, health }));
      return;
    }

    if (method === "GET" && pathname === "/.well-known/agent-card.json") {
      const serverUrl = options.publicUrl ?? inferServerUrl(req);
      const health = await backend.health(Boolean(options.token));
      sendJson(res, 200, buildAgentCard({ serverUrl, health }));
      return;
    }

    if (method === "GET" && pathname === "/.well-known/mcp.json") {
      const serverUrl = options.publicUrl ?? inferServerUrl(req);
      const health = await backend.health(Boolean(options.token));
      sendJson(res, 200, buildMcpManifest({ serverUrl, health }));
      return;
    }

    // MCP OAuth 2.1 discovery (RFC 9728 protected resource + RFC 8414 authorization server).
    if (
      method === "GET" &&
      (pathname === "/.well-known/oauth-protected-resource" || pathname === "/.well-known/oauth-protected-resource/mcp")
    ) {
      const serverUrl = options.publicUrl ?? inferServerUrl(req);
      sendJson(res, 200, buildProtectedResourceMetadata(serverUrl));
      return;
    }

    if (method === "GET" && pathname === "/.well-known/oauth-authorization-server") {
      const serverUrl = options.publicUrl ?? inferServerUrl(req);
      sendJson(res, 200, buildAuthorizationServerMetadata(serverUrl));
      return;
    }

    // Stateless OAuth 2.1 Dynamic Client Registration (DCR).
    if (method === "POST" && pathname === "/oauth/register") {
      const body = await readJsonObject(req);
      const registered = options.oauth.registerClient(body);
      sendJson(res, 201, registered);
      return;
    }

    // OAuth 2.1 Authorization & Consent (PKCE S256).
    if (pathname === "/oauth/authorize") {
      if (method === "GET") {
        const params = searchParamsToRecord(url.searchParams);
        const validated = options.oauth.validateAuthorizeParams(params);
        const health = await backend.health(Boolean(options.token));
        sendHtml(res, 200, options.oauth.renderConsentHtml(validated, health.vault));
        return;
      }
      if (method === "POST") {
        const params = await readFormOrJsonParams(req);
        const location = options.oauth.approveAuthorize(params);
        if (params.continue_in_browser === "1") {
          // Commit a same-origin document before navigating away. Chromium
          // applies form-action to redirects in the form submission chain.
          sendHtml(res, 200, renderAuthorizationHandoff(location), {
            "referrer-policy": "no-referrer",
          });
          return;
        }
        res.writeHead(302, {
          ...CORS_HEADERS,
          location,
          "cache-control": "no-store",
        });
        res.end();
        return;
      }
      sendJson(res, 405, { error: "Method not allowed", code: "method_not_allowed", mode: backend.mode });
      return;
    }

    // OAuth 2.1 Token Endpoint (authorization_code with PKCE S256 + refresh_token).
    if (method === "POST" && pathname === "/oauth/token") {
      const params = await readFormOrJsonParams(req);
      const health = await backend.health(Boolean(options.token));
      const tokenResponse = options.oauth.exchangeToken(params, health.vault);
      sendJson(res, 200, tokenResponse, { pragma: "no-cache" });
      return;
    }

    // Public self-service API key minting (stateless HMAC-SHA256, read-simulate scope only).
    if (method === "POST" && pathname === "/v1/keys") {
      const body = await readOptionalJsonObject(req);
      const health = await backend.health(Boolean(options.token));
      const issued = options.keys.issue({
        label: body.label,
        vault: body.vault,
        defaultVault: health.vault,
        clientIp: inferClientIp(req),
      });
      const serverUrl = options.publicUrl ?? inferServerUrl(req);
      sendJson(res, 201, {
        ok: true,
        key: issued.key,
        keyId: issued.keyId,
        prefix: issued.prefix,
        label: issued.label,
        scope: issued.scope,
        vault: issued.vault,
        createdAt: issued.createdAt,
        mcpUrl: `${serverUrl}/mcp`,
        noAuthMcpUrl: `${serverUrl}/mcp?token=${encodeURIComponent(issued.key)}`,
        openapiUrl: `${serverUrl}/openapi.json`,
        note: `Personal read-simulate API key. Grants live X Layer mainnet reads + safe TapeOut Chip #3 (${POLICY_GATES} NAND) simulations via MCP and REST. Never broadcasts mainnet transactions or spends operator funds.`,
      });
      return;
    }

    const serverUrl = options.publicUrl ?? inferServerUrl(req);
    const authHeader = headerValue(req.headers.authorization);
    const bearer = extractBearerToken(authHeader);
    const queryToken = url.searchParams.get("token") ?? url.searchParams.get("api_key");
    const hasExplicitAuth = authHeader !== undefined || queryToken !== null;
    let principal: AuthPrincipal | null = null;

    if (authHeader !== undefined) {
      if (bearer !== null) {
        const health = await backend.health(Boolean(options.token));
        principal = options.keys.verifyBearer(bearer, health.vault);
      }
    } else if (queryToken !== null) {
      // Query-param auth (?token= / ?api_key=) is strictly limited to self-service read-simulate keys.
      // Operator master CEILING_GATEWAY_TOKEN is NEVER accepted in URL query strings.
      principal = options.keys.verifySelfServiceOnly(queryToken);
    }

    const wwwAuthHeader = pathname === "/mcp"
      ? `Bearer resource_metadata="${serverUrl}/.well-known/oauth-protected-resource"`
      : 'Bearer realm="ceiling-gateway"';

    // /v1/keys/me and /v1/keys/revoke always require a valid token (Bearer header or self-service ?token=).
    if (pathname === "/v1/keys/me" || pathname === "/v1/keys/revoke") {
      if (!principal) {
        sendJson(
          res,
          401,
          { error: "Unauthorized: valid Bearer token required", code: "unauthorized", mode: backend.mode },
          { "www-authenticate": 'Bearer realm="ceiling-gateway"' },
        );
        return;
      }

      if (method === "GET" && pathname === "/v1/keys/me") {
        sendJson(res, 200, {
          ok: true,
          keyId: principal.keyId,
          label: principal.label,
          scope: principal.scope,
          master: principal.master,
          vault: principal.vault,
          createdAt: principal.createdAt,
        });
        return;
      }

      if (method === "POST" && pathname === "/v1/keys/revoke") {
        const body = await readOptionalJsonObject(req);
        let targetKeyId: string;
        if (principal.master) {
          if (typeof body.keyId !== "string" || body.keyId.trim().length === 0) {
            throw new GatewayError(400, "invalid_key_id", "Master revocation requires a non-empty keyId");
          }
          targetKeyId = body.keyId.trim();
          if (targetKeyId === "master") {
            throw new GatewayError(400, "cannot_revoke_master", "Master token cannot be revoked via API");
          }
        } else {
          if (body.keyId !== undefined && body.keyId !== principal.keyId) {
            throw new GatewayError(403, "cannot_revoke_other_key", "Self-service keys can only revoke themselves");
          }
          targetKeyId = principal.keyId;
        }
        options.keys.revoke(targetKeyId);
        sendJson(res, 200, { ok: true, revoked: targetKeyId });
        return;
      }

      sendJson(res, 405, { error: "Method not allowed", code: "method_not_allowed", mode: backend.mode });
      return;
    }

    // Protected routes: /v1/* and /mcp require valid auth when CEILING_GATEWAY_TOKEN is set.
    // Even on open sandbox instances (no master token), an explicitly provided invalid/revoked token is rejected with 401.
    if ((options.token && !principal) || (hasExplicitAuth && !principal)) {
      sendJson(
        res,
        401,
        { error: "Unauthorized: valid Bearer token required", code: "unauthorized", mode: backend.mode },
        { "www-authenticate": wwwAuthHeader },
      );
      return;
    }

    const effectiveScope = principal?.scope ?? "master";

    if (pathname === "/mcp") {
      if (method === "DELETE") {
        res.writeHead(204, CORS_HEADERS);
        res.end();
        return;
      }
      if (method !== "POST") {
        sendJson(
          res,
          405,
          { error: "Streamable HTTP MCP endpoint accepts POST JSON-RPC 2.0 requests", code: "method_not_allowed", mode: backend.mode },
          { allow: "POST, DELETE, OPTIONS" },
        );
        return;
      }
      let payload: unknown;
      try {
        payload = await readJson(req, false);
      } catch (error) {
        const message = error instanceof GatewayError ? error.message : "Parse error";
        sendJson(res, 400, {
          jsonrpc: "2.0",
          id: null,
          error: { code: -32700, message },
        });
        return;
      }
      const sessionId = headerValue(req.headers["mcp-session-id"]);
      const result = await handleMcpPayload(backend, payload, sessionId, { scope: effectiveScope });
      if (result.body === undefined) {
        res.writeHead(result.status, { ...CORS_HEADERS, ...result.headers });
        res.end();
        return;
      }
      sendJson(res, result.status, result.body, result.headers);
      return;
    }

    if (method === "GET" && pathname === "/v1/status") {
      sendJson(res, 200, await backend.status());
      return;
    }

    if (method === "GET" && pathname === "/v1/payments") {
      const rawLimit = url.searchParams.get("limit");
      let limit: number | undefined;
      if (rawLimit !== null && rawLimit !== "") {
        if (!/^[0-9]+$/.test(rawLimit) || Number(rawLimit) < 1) {
          throw new GatewayError(400, "invalid_limit", "Query parameter limit must be a positive integer");
        }
        limit = Number(rawLimit);
      }
      sendJson(res, 200, await backend.payments(limit));
      return;
    }

    if (method === "GET" && pathname === "/v1/certificate") {
      const certId = url.searchParams.get("certId") ?? undefined;
      sendJson(res, 200, await backend.certificate(certId || undefined));
      return;
    }

    if (method === "POST" && pathname === "/v1/simulate-pay") {
      const body = await readJsonObject(req);
      const result = await backend.simulatePay({
        payee: body.payee as string,
        amountCents: body.amountCents as number,
        memo: typeof body.memo === "string" ? body.memo : undefined,
      });
      sendJson(res, 200, result);
      return;
    }

    if (method === "POST" && pathname === "/v1/pay") {
      const body = await readJsonObject(req);
      if (effectiveScope === "read-simulate") {
        const simResult = await backend.simulatePay({
          payee: body.payee as string,
          amountCents: body.amountCents as number,
          memo: typeof body.memo === "string" ? body.memo : undefined,
        });
        sendJson(res, 200, {
          ...simResult,
          simulated: true,
          broadcast: false,
          keyScope: "read-simulate",
          note: READ_SIMULATE_PAY_NOTE,
        });
        return;
      }
      const result = await backend.pay({
        payee: body.payee as string,
        amountCents: body.amountCents as number,
        memo: typeof body.memo === "string" ? body.memo : undefined,
        send: typeof body.send === "boolean" ? body.send : undefined,
        confirm: typeof body.confirm === "string" ? body.confirm : undefined,
      });
      sendJson(res, 200, result);
      return;
    }

    if (method === "POST" && pathname === "/v1/quote-cover") {
      const body = await readJsonObject(req);
      const result = await backend.quoteCover({
        limitCents: body.limitCents as number,
      });
      sendJson(res, 200, result);
      return;
    }

    if (method === "POST" && pathname === "/v1/buy-cover") {
      if (effectiveScope === "read-simulate") {
        sendJson(res, 403, {
          error: "Self-service API keys have scope 'read-simulate' and cannot purchase cover or spend operator funds. Use ceiling_quote_cover (POST /v1/quote-cover) or connect your own wallet at https://ceiling-cover.vercel.app/#/app/insure.",
          code: "read_simulate_only",
          keyScope: "read-simulate",
          mode: backend.mode,
        });
        return;
      }
      const body = await readJsonObject(req);
      const result = await backend.buyCover({
        limitCents: body.limitCents as number,
        maxPremiumCents: typeof body.maxPremiumCents === "number" ? body.maxPremiumCents : undefined,
        send: typeof body.send === "boolean" ? body.send : undefined,
        confirm: typeof body.confirm === "string" ? body.confirm : undefined,
      });
      sendJson(res, 200, result);
      return;
    }

    if (method === "POST" && pathname === "/v1/demo/attack") {
      if (effectiveScope === "read-simulate") {
        sendJson(res, 403, {
          error: "Self-service API keys have scope 'read-simulate' and cannot mutate shared vault state or broadcast transactions. Use ceiling_simulate_pay (POST /v1/simulate-pay) or the interactive simulator at https://ceiling-cover.vercel.app/#/app/connect.",
          code: "read_simulate_only",
          keyScope: "read-simulate",
          mode: backend.mode,
        });
        return;
      }
      const body = await readOptionalJsonObject(req);
      const reset = typeof body.reset === "boolean" ? body.reset : undefined;
      const result = await backend.demoAttack({ reset });
      sendJson(res, 200, result);
      return;
    }

    sendJson(res, 404, { error: "Not found", code: "not_found", mode: backend.mode });
  } catch (error) {
    if (error instanceof OAuthError) {
      sendJson(res, error.status, {
        error: error.errorCode,
        error_description: scrubSecrets(error.errorDescription),
      });
      return;
    }
    if (error instanceof GatewayError) {
      sendJson(res, error.status, {
        error: scrubSecrets(error.message),
        code: error.code,
        mode: backend.mode,
        ...error.details,
      });
      return;
    }
    const message = scrubSecrets(error instanceof Error ? error.message : "Internal server error");
    sendJson(res, 500, { error: message, code: "internal_error", mode: backend.mode });
  }
}

function extractBearerToken(header: string | undefined): string | null {
  if (!header) return null;
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return match ? match[1].trim() : null;
}

function inferClientIp(req: IncomingMessage): string {
  const forwarded = headerValue(req.headers["x-forwarded-for"]);
  if (forwarded) {
    const first = forwarded.split(",")[0]?.trim();
    if (first) return first;
  }
  return req.socket.remoteAddress || "unknown";
}

function inferServerUrl(req: IncomingMessage): string {
  const proto = headerValue(req.headers["x-forwarded-proto"])?.split(",")[0]?.trim() || "http";
  const host = headerValue(req.headers["x-forwarded-host"])?.split(",")[0]?.trim()
    || headerValue(req.headers.host)
    || "127.0.0.1:8788";
  return `${proto}://${host}`;
}

function headerValue(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

function sendJson(
  res: ServerResponse,
  status: number,
  body: unknown,
  extraHeaders?: Record<string, string>,
): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    ...CORS_HEADERS,
    "content-type": "application/json; charset=utf-8",
    "content-length": String(Buffer.byteLength(payload)),
    "cache-control": "no-store",
    ...extraHeaders,
  });
  res.end(payload);
}

function sendText(
  res: ServerResponse,
  status: number,
  body: string,
  extraHeaders?: Record<string, string>,
): void {
  res.writeHead(status, {
    ...CORS_HEADERS,
    "content-type": "text/plain; charset=utf-8",
    "content-length": String(Buffer.byteLength(body)),
    "cache-control": "no-store",
    ...extraHeaders,
  });
  res.end(body);
}

function sendHtml(
  res: ServerResponse,
  status: number,
  body: string,
  extraHeaders?: Record<string, string>,
): void {
  res.writeHead(status, {
    ...CORS_HEADERS,
    "content-type": "text/html; charset=utf-8",
    "content-length": String(Buffer.byteLength(body)),
    "cache-control": "no-store",
    "x-frame-options": "DENY",
    "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'",
    ...extraHeaders,
  });
  res.end(body);
}

function searchParamsToRecord(params: URLSearchParams): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of params.entries()) {
    if (!(k in out)) out[k] = v;
  }
  return out;
}

async function readFormOrJsonParams(req: IncomingMessage): Promise<Record<string, string>> {
  const contentType = (headerValue(req.headers["content-type"]) ?? "").toLowerCase();
  const text = await readRawBody(req);
  if (!text) return {};
  if (contentType.includes("application/json")) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new OAuthError(400, "invalid_request", "Request body is not valid JSON");
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new OAuthError(400, "invalid_request", "Expected a JSON object");
    }
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v === "string") out[k] = v;
      else if (typeof v === "number" || typeof v === "boolean") out[k] = String(v);
    }
    return out;
  }
  return searchParamsToRecord(new URLSearchParams(text));
}

function readRawBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new GatewayError(413, "payload_too_large", "Request body exceeds 128 KB limit"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8").trim()));
    req.on("error", () => reject(new GatewayError(400, "invalid_request", "Failed to read request body")));
  });
}

async function readJsonObject(req: IncomingMessage): Promise<Record<string, unknown>> {
  const parsed = await readJson(req, false);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new GatewayError(400, "invalid_request", "Expected a JSON object");
  }
  return parsed as Record<string, unknown>;
}

async function readOptionalJsonObject(req: IncomingMessage): Promise<Record<string, unknown>> {
  const parsed = await readJson(req, true);
  if (parsed === undefined) return {};
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new GatewayError(400, "invalid_request", "Expected a JSON object");
  }
  return parsed as Record<string, unknown>;
}

function readJson(req: IncomingMessage, allowEmpty: boolean): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new GatewayError(413, "payload_too_large", "Request body exceeds 128 KB limit"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      const text = Buffer.concat(chunks).toString("utf8").trim();
      if (!text) {
        if (allowEmpty) resolve(undefined);
        else reject(new GatewayError(400, "invalid_request", "Expected a JSON body"));
        return;
      }
      try {
        resolve(JSON.parse(text));
      } catch {
        reject(new GatewayError(400, "invalid_json", "Request body is not valid JSON"));
      }
    });
    req.on("error", () => reject(new GatewayError(400, "invalid_request", "Failed to read request body")));
  });
}
