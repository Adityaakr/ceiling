import { timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { buildAgentCard, buildGatewayLlmsTxt, buildMcpManifest } from "./discovery.js";
import { scrubSecrets } from "./explain.js";
import { handleMcpPayload } from "./mcp-http.js";
import { buildOpenApiSpec } from "./openapi.js";
import { GatewayError, type GatewayBackend } from "./types.js";

const MAX_BODY_BYTES = 128 * 1024;

export interface GatewayServerOptions {
  host?: string;
  port?: number;
  token?: string;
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

  const server = createServer((req, res) => {
    void handleRequest(backend, req, res, { token, publicUrl });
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
  options: { token?: string; publicUrl?: string },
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

    // Protected routes: /v1/* and /mcp require Bearer auth when CEILING_GATEWAY_TOKEN is set.
    if (options.token && !isAuthorized(req, options.token)) {
      sendJson(
        res,
        401,
        { error: "Unauthorized: valid Bearer token required", code: "unauthorized", mode: backend.mode },
        { "www-authenticate": 'Bearer realm="ceiling-gateway"' },
      );
      return;
    }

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
      const result = await handleMcpPayload(backend, payload, sessionId);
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
      const body = await readOptionalJsonObject(req);
      const reset = typeof body.reset === "boolean" ? body.reset : undefined;
      const result = await backend.demoAttack({ reset });
      sendJson(res, 200, result);
      return;
    }

    sendJson(res, 404, { error: "Not found", code: "not_found", mode: backend.mode });
  } catch (error) {
    if (error instanceof GatewayError) {
      sendJson(res, error.status, {
        error: scrubSecrets(error.message),
        code: error.code,
        mode: backend.mode,
      });
      return;
    }
    const message = scrubSecrets(error instanceof Error ? error.message : "Internal server error");
    sendJson(res, 500, { error: message, code: "internal_error", mode: backend.mode });
  }
}

function isAuthorized(req: IncomingMessage, expectedToken: string): boolean {
  const header = headerValue(req.headers.authorization);
  if (!header) return false;
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  if (!match) return false;
  const provided = Buffer.from(match[1].trim(), "utf8");
  const expected = Buffer.from(expectedToken, "utf8");
  if (provided.length !== expected.length) return false;
  return timingSafeEqual(provided, expected);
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
