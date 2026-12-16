import { randomUUID } from "node:crypto";
import { scrubSecrets } from "./explain.js";
import { READ_SIMULATE_PAY_NOTE, type AuthScope } from "./keys.js";
import { GatewayError, type GatewayBackend } from "./types.js";

const SUPPORTED_PROTOCOL_VERSIONS = new Set(["2025-06-18", "2025-03-26", "2024-11-05"]);
const DEFAULT_PROTOCOL_VERSION = "2025-03-26";

export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export const MCP_TOOLS: readonly McpToolDefinition[] = [
  {
    name: "ceiling_status",
    description: "Inspect this Ceiling vault's USDT0 balance, today's autonomous spend vs daily and new-payee caps, active cover policy remaining capacity, CoverPool solvency, and pending Held payments.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: "ceiling_certificate",
    description: "Read the vault's TapeOut policy chip certificate, exact spending limits (capTx, capTxNew, capDay, capDayNew, holdAbove, hours), NAND gate count, netlist hash, and P1-P7 proof verification summary.",
    inputSchema: {
      type: "object",
      properties: {
        certId: {
          type: "string",
          description: "Optional 32-byte certificate id (0x...). Omit to inspect the vault's own certificate.",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "ceiling_simulate_pay",
    description: "Dry-run a USDT0 payment through the TapeOut NAND policy chip without moving funds or mutating state. Returns Paid, Held, or Refused with the exact chip reason and packed 54-bit inputs.",
    inputSchema: {
      type: "object",
      required: ["payee", "amountCents"],
      properties: {
        payee: { type: "string", description: "Destination EVM address (0x...)." },
        amountCents: { type: "integer", minimum: 1, description: "Payment amount in whole USDT cents (100 = $1.00)." },
        memo: { type: "string", description: "Optional UTF-8 memo (<= 31 bytes) or 32-byte 0x hex string." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "ceiling_pay",
    description: "Execute a chip-gated USDT0 payment from the Ceiling vault. In sandbox mode this runs against the in-memory compiled NAND chip ($0 real spend). In chain mode set send=true to broadcast on a pinned loopback Anvil fork within localLimitCents; MCP cannot broadcast on mainnet and models cannot override chip or local caps.",
    inputSchema: {
      type: "object",
      required: ["payee", "amountCents"],
      properties: {
        payee: { type: "string", description: "Destination EVM address (0x...)." },
        amountCents: { type: "integer", minimum: 1, description: "Payment amount in whole USDT cents (100 = $1.00)." },
        memo: { type: "string", description: "Optional UTF-8 memo (<= 31 bytes) or 32-byte 0x hex string." },
        send: { type: "boolean", description: "In chain mode, set true to broadcast on a guarded loopback fork; defaults to dry-run (false). In sandbox mode, defaults to executing in memory." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "ceiling_quote_cover",
    description: "Quote a 7-day parametric cover premium in USDT0 cents using the 370-NAND pricing chip. Does not purchase cover.",
    inputSchema: {
      type: "object",
      required: ["limitCents"],
      properties: {
        limitCents: { type: "integer", minimum: 1, description: "Desired 7-day cover limit in whole USDT cents (must be <= 7 * capDay)." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "ceiling_list_payments",
    description: "List recent payments recorded by this Ceiling vault (Paid, Held, Refused, Flagged, Settled).",
    inputSchema: {
      type: "object",
      properties: {
        limit: { type: "integer", minimum: 1, maximum: 500, description: "Optional maximum number of recent payments to return." },
      },
      additionalProperties: false,
    },
  },
];

interface JsonRpcRequest {
  jsonrpc?: unknown;
  id?: string | number | null;
  method?: unknown;
  params?: unknown;
}

interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

export interface McpHttpResult {
  status: number;
  body?: unknown;
  headers?: Record<string, string>;
}

export interface McpRequestContext {
  scope?: AuthScope;
}

export async function handleMcpPayload(
  backend: GatewayBackend,
  payload: unknown,
  sessionId?: string,
  context?: McpRequestContext,
): Promise<McpHttpResult> {
  if (Array.isArray(payload)) {
    if (payload.length === 0) {
      return {
        status: 400,
        body: rpcError(null, -32600, "Invalid Request: empty batch"),
      };
    }
    const responses: JsonRpcResponse[] = [];
    let resolvedSession = sessionId;
    for (const item of payload) {
      const single = await handleSingleMessage(backend, item, resolvedSession, context);
      if (single.sessionId) resolvedSession = single.sessionId;
      if (single.response) responses.push(single.response);
    }
    const headers = resolvedSession ? { "mcp-session-id": resolvedSession } : undefined;
    if (responses.length === 0) return { status: 202, headers };
    return { status: 200, body: responses, headers };
  }

  const single = await handleSingleMessage(backend, payload, sessionId, context);
  const headers = single.sessionId ? { "mcp-session-id": single.sessionId } : undefined;
  if (!single.response) {
    return { status: 202, headers };
  }
  return { status: 200, body: single.response, headers };
}

async function handleSingleMessage(
  backend: GatewayBackend,
  raw: unknown,
  existingSessionId?: string,
  context?: McpRequestContext,
): Promise<{ response?: JsonRpcResponse; sessionId?: string }> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { response: rpcError(null, -32600, "Invalid Request: expected JSON-RPC object") };
  }
  const msg = raw as JsonRpcRequest;
  const hasId = Object.prototype.hasOwnProperty.call(msg, "id") && msg.id !== undefined;
  const id = hasId ? (msg.id as string | number | null) : null;

  if (msg.jsonrpc !== "2.0" || typeof msg.method !== "string") {
    return { response: rpcError(id, -32600, "Invalid Request: expected jsonrpc '2.0' and string method") };
  }

  const method = msg.method;
  const params = (msg.params && typeof msg.params === "object" && !Array.isArray(msg.params))
    ? msg.params as Record<string, unknown>
    : {};

  // JSON-RPC notifications have no id and receive 202 Accepted with no body.
  if (!hasId || method.startsWith("notifications/")) {
    return { sessionId: existingSessionId };
  }

  if (method === "initialize") {
    const requested = typeof params.protocolVersion === "string" ? params.protocolVersion : DEFAULT_PROTOCOL_VERSION;
    const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.has(requested) ? requested : DEFAULT_PROTOCOL_VERSION;
    const sessionId = existingSessionId ?? randomUUID();
    return {
      sessionId,
      response: {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion,
          capabilities: {
            tools: { listChanged: false },
          },
          serverInfo: {
            name: "ceiling-agent-gateway",
            version: "0.1.0",
          },
          instructions: [
            "Ceiling bounds autonomous agent spending with a formally verified TapeOut NAND policy chip.",
            "Always check ceiling_status before paying, dry-run uncertain payments with ceiling_simulate_pay, and never blindly retry Refused or Held payments.",
            `Current mode: ${backend.mode}.`,
          ].join(" "),
        },
      },
    };
  }

  if (method === "ping") {
    return {
      sessionId: existingSessionId,
      response: { jsonrpc: "2.0", id, result: {} },
    };
  }

  if (method === "tools/list") {
    return {
      sessionId: existingSessionId,
      response: {
        jsonrpc: "2.0",
        id,
        result: {
          tools: MCP_TOOLS,
        },
      },
    };
  }

  if (method === "tools/call") {
    const name = typeof params.name === "string" ? params.name : "";
    const args = (params.arguments && typeof params.arguments === "object" && !Array.isArray(params.arguments))
      ? params.arguments as Record<string, unknown>
      : {};
    if (!name) {
      return {
        sessionId: existingSessionId,
        response: rpcError(id, -32602, "Invalid params: missing tool name"),
      };
    }
    const toolResult = await callTool(backend, name, args, context);
    return {
      sessionId: existingSessionId,
      response: {
        jsonrpc: "2.0",
        id,
        result: toolResult,
      },
    };
  }

  return {
    sessionId: existingSessionId,
    response: rpcError(id, -32601, `Method not found: ${method}`),
  };
}

async function callTool(
  backend: GatewayBackend,
  name: string,
  args: Record<string, unknown>,
  context?: McpRequestContext,
) {
  try {
    let data: unknown;
    switch (name) {
      case "ceiling_status":
        data = await backend.status();
        break;
      case "ceiling_certificate":
        data = await backend.certificate(typeof args.certId === "string" ? args.certId : undefined);
        break;
      case "ceiling_simulate_pay":
        data = await backend.simulatePay({
          payee: args.payee as string,
          amountCents: args.amountCents as number,
          memo: typeof args.memo === "string" ? args.memo : undefined,
        });
        break;
      case "ceiling_pay":
        if (context?.scope === "read-simulate") {
          const simResult = await backend.simulatePay({
            payee: args.payee as string,
            amountCents: args.amountCents as number,
            memo: typeof args.memo === "string" ? args.memo : undefined,
          });
          data = {
            ...simResult,
            simulated: true,
            broadcast: false,
            keyScope: "read-simulate",
            note: READ_SIMULATE_PAY_NOTE,
          };
        } else {
          data = await backend.pay(
            {
              payee: args.payee as string,
              amountCents: args.amountCents as number,
              memo: typeof args.memo === "string" ? args.memo : undefined,
              send: typeof args.send === "boolean" ? args.send : undefined,
            },
            { viaMcp: true },
          );
        }
        break;
      case "ceiling_quote_cover":
        data = await backend.quoteCover({
          limitCents: args.limitCents as number,
        });
        break;
      case "ceiling_list_payments": {
        let limit: number | undefined;
        if (args.limit !== undefined) {
          if (typeof args.limit !== "number" || !Number.isSafeInteger(args.limit) || args.limit < 1) {
            throw new GatewayError(400, "invalid_limit", "limit must be a positive integer");
          }
          limit = args.limit;
        }
        data = await backend.payments(limit);
        break;
      }
      default:
        return formatToolResult(
          { ok: false, mode: backend.mode, code: "unknown_tool", error: `Unknown tool: ${name}` },
          true,
        );
    }
    return formatToolResult(data, false);
  } catch (error) {
    const code = error instanceof GatewayError ? error.code : "tool_error";
    const message = scrubSecrets(error instanceof Error ? error.message : "Tool execution failed");
    const details = error instanceof GatewayError ? error.details : {};
    return formatToolResult({ ok: false, mode: backend.mode, code, error: message, ...details }, true);
  }
}

function formatToolResult(value: unknown, isError: boolean) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(value) }],
    structuredContent: value as Record<string, unknown>,
    isError,
  };
}

function rpcError(id: string | number | null, code: number, message: string): JsonRpcResponse {
  return {
    jsonrpc: "2.0",
    id,
    error: { code, message },
  };
}
