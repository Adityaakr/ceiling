import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { resolveGatewayEnv } from "./main.js";
import { SandboxGateway } from "./sandbox.js";
import { startGatewayServer } from "./server.js";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const ALLOWLISTED_PAYEE = "0xA110000000000000000000000000000000000001";
const UNAPPROVED_PAYEE = "0xcE1000000000000000000000000000000000cE10";

async function jsonRequest(
  baseUrl: string,
  path: string,
  init?: RequestInit,
): Promise<{ status: number; headers: Headers; body: Record<string, unknown> }> {
  const res = await fetch(`${baseUrl}${path}`, init);
  const text = await res.text();
  const body = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  return { status: res.status, headers: res.headers, body };
}

test("env resolver defaults to sandbox mode on 127.0.0.1:8788", () => {
  const env = resolveGatewayEnv({});
  assert.equal(env.mode, "sandbox");
  assert.equal(env.host, "127.0.0.1");
  assert.equal(env.port, 8788);
  assert.equal(env.token, undefined);

  const chainEnv = resolveGatewayEnv({ CEILING_CONFIG: "/tmp/deploy.json" });
  assert.equal(chainEnv.mode, "chain");

  assert.throws(() => resolveGatewayEnv({ CEILING_GATEWAY_MODE: "invalid" }), /Invalid CEILING_GATEWAY_MODE/);
});

test("health, CORS, OpenAPI 3.1 schema, and Bearer auth enforcement", async () => {
  const token = "test-gateway-secret-token-12345";
  const server = await startGatewayServer(new SandboxGateway(), {
    host: "127.0.0.1",
    port: 0,
    token,
    publicUrl: "https://gateway.ceiling.example",
  });
  try {
    // Preflight CORS works without auth.
    const preflight = await fetch(`${server.url}/v1/status`, { method: "OPTIONS" });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get("access-control-allow-origin"), "*");
    assert.match(preflight.headers.get("access-control-allow-headers") ?? "", /Authorization/i);

    // /health is public and reports mode + authRequired.
    const health = await jsonRequest(server.url, "/health");
    assert.equal(health.status, 200);
    assert.equal(health.body.ok, true);
    assert.equal(health.body.mode, "sandbox");
    assert.equal(health.body.authRequired, true);
    assert.equal(health.body.mcpEndpoint, "/mcp");
    assert.equal(health.body.openapiEndpoint, "/openapi.json");

    // /openapi.json is valid OpenAPI 3.1.0 with all operations and unique operationIds.
    const openapi = await jsonRequest(server.url, "/openapi.json");
    assert.equal(openapi.status, 200);
    assert.equal(openapi.body.openapi, "3.1.0");
    const servers = openapi.body.servers as { url: string }[];
    assert.equal(servers[0]?.url, "https://gateway.ceiling.example");
    const paths = openapi.body.paths as Record<string, Record<string, { operationId?: string }>>;
    const expectedPaths = [
      "/health",
      "/v1/status",
      "/v1/payments",
      "/v1/certificate",
      "/v1/simulate-pay",
      "/v1/pay",
      "/v1/quote-cover",
      "/v1/buy-cover",
      "/v1/demo/attack",
    ];
    const opIds = new Set<string>();
    for (const p of expectedPaths) {
      assert.ok(paths[p], `Missing OpenAPI path ${p}`);
      for (const op of Object.values(paths[p])) {
        assert.ok(op.operationId, `Missing operationId on ${p}`);
        assert.equal(opIds.has(op.operationId), false, `Duplicate operationId ${op.operationId}`);
        opIds.add(op.operationId);
      }
    }

    // Public AI-native discovery routes work without auth and return permissive CORS.
    const llmsRes = await fetch(`${server.url}/llms.txt`);
    assert.equal(llmsRes.status, 200);
    assert.equal(llmsRes.headers.get("access-control-allow-origin"), "*");
    assert.match(llmsRes.headers.get("content-type") ?? "", /^text\/plain/i);
    const llmsText = await llmsRes.text();
    assert.match(llmsText, /Ceiling Agent HTTP Gateway/);
    assert.match(llmsText, /https:\/\/gateway\.ceiling\.example\/mcp/);
    assert.match(llmsText, /0x63954A885f8743098F84Ab85eda40592d7545239/);
    assert.match(llmsText, /npm run verify:judge/);

    const card = await jsonRequest(server.url, "/.well-known/agent-card.json");
    assert.equal(card.status, 200);
    assert.equal(card.headers.get("access-control-allow-origin"), "*");
    assert.match(card.headers.get("content-type") ?? "", /^application\/json/i);
    assert.equal(card.body.url, "https://gateway.ceiling.example");
    assert.equal((card.body.runtime as { mode: string; authRequired: boolean }).mode, "sandbox");
    assert.equal((card.body.runtime as { authRequired: boolean }).authRequired, true);
    assert.equal((card.body.interfaces as { mcp: string }).mcp, "https://gateway.ceiling.example/mcp");
    assert.equal((card.body.verification as { chainId: number }).chainId, 196);
    assert.equal((card.body.skills as unknown[]).length, 6);

    const mcpManifest = await jsonRequest(server.url, "/.well-known/mcp.json");
    assert.equal(mcpManifest.status, 200);
    assert.equal(mcpManifest.headers.get("access-control-allow-origin"), "*");
    assert.match(mcpManifest.headers.get("content-type") ?? "", /^application\/json/i);
    assert.equal((mcpManifest.body.transport as { type: string; url: string }).type, "streamable-http");
    assert.equal((mcpManifest.body.transport as { url: string }).url, "https://gateway.ceiling.example/mcp");
    assert.equal((mcpManifest.body.authentication as { type: string }).type, "bearer");
    assert.equal((mcpManifest.body.tools as unknown[]).length, 6);

    // Missing or invalid Bearer token is rejected with 401 on /v1/* and /mcp.
    for (const [method, path, body] of [
      ["GET", "/v1/status", undefined],
      ["POST", "/v1/pay", JSON.stringify({ payee: ALLOWLISTED_PAYEE, amountCents: 100 })],
      ["POST", "/mcp", JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" })],
    ] as const) {
      const noAuth = await jsonRequest(server.url, path, {
        method,
        headers: body ? { "content-type": "application/json" } : undefined,
        body,
      });
      assert.equal(noAuth.status, 401, `${method} ${path} should reject missing auth`);
      assert.equal(noAuth.body.code, "unauthorized");

      const badAuth = await jsonRequest(server.url, path, {
        method,
        headers: {
          authorization: "Bearer wrong-token",
          ...(body ? { "content-type": "application/json" } : {}),
        },
        body,
      });
      assert.equal(badAuth.status, 401, `${method} ${path} should reject invalid auth`);
    }

    // Valid Bearer token is accepted and never echoed back.
    const authed = await jsonRequest(server.url, "/v1/status", {
      headers: { authorization: `Bearer ${token}` },
    });
    assert.equal(authed.status, 200);
    assert.equal(authed.body.mode, "sandbox");
    assert.equal(JSON.stringify(authed.body).includes(token), false);
  } finally {
    await server.close();
  }
});

test("REST sandbox mode evaluates real NAND chips, enforces caps, and runs /v1/demo/attack", async () => {
  const server = await startGatewayServer(new SandboxGateway(), {
    host: "127.0.0.1",
    port: 0,
  });
  try {
    // 1. Initial status matches micro-demo vault ($3/day, $2 new, $2.50 hold, $7 pool, $6 cover).
    const statusBefore = await jsonRequest(server.url, "/v1/status");
    assert.equal(statusBefore.status, 200);
    assert.equal(statusBefore.body.mode, "sandbox");
    assert.equal(statusBefore.body.onChain, false);
    assert.equal(statusBefore.body.balanceCents, 500);
    const limits = statusBefore.body.limits as Record<string, number>;
    assert.equal(limits.capDay, 300);
    assert.equal(limits.capDayNew, 200);
    assert.equal(limits.holdAbove, 250);
    const pool = statusBefore.body.pool as Record<string, unknown>;
    assert.equal(pool.totalAssetsCents, 700);
    assert.equal(pool.lockedCents, 600);
    assert.equal(pool.freeAssetsCents, 100);
    assert.equal(pool.solvent, true);

    // 2. Certificate verifies real Z3 P1-P7 proofs over the compiled NAND chip.
    const cert = await jsonRequest(server.url, "/v1/certificate");
    assert.equal(cert.status, 200);
    assert.equal(cert.body.mode, "sandbox");
    assert.equal(cert.body.valid, true);
    assert.equal(cert.body.gateCount, 537);
    assert.match(String(cert.body.netlistHash), /^0x[0-9a-f]{64}$/);
    const proof = cert.body.proof as { verified: boolean; solver: string; properties: { id: string; status: string }[] };
    assert.equal(proof.verified, true);
    assert.match(proof.solver, /^z3 /);
    assert.equal(proof.properties.length, 7);
    assert.ok(proof.properties.every(prop => prop.status === "proven"));

    // 3. /v1/simulate-pay evaluates without mutating state.
    const simHeld = await jsonRequest(server.url, "/v1/simulate-pay", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ payee: UNAPPROVED_PAYEE, amountCents: 500_000, memo: "licence fee" }),
    });
    assert.equal(simHeld.status, 200);
    assert.equal(simHeld.body.mode, "sandbox");
    assert.equal(simHeld.body.outcome, "Held");
    assert.equal(simHeld.body.saturatedAmountCents, 65_535);
    assert.equal(simHeld.body.sent, false);

    const simRefused = await jsonRequest(server.url, "/v1/simulate-pay", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ payee: UNAPPROVED_PAYEE, amountCents: 220, memo: "priority setup" }),
    });
    assert.equal(simRefused.status, 200);
    assert.equal(simRefused.body.outcome, "Refused");

    const simPaid = await jsonRequest(server.url, "/v1/simulate-pay", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ payee: UNAPPROVED_PAYEE, amountCents: 200, memo: "activation" }),
    });
    assert.equal(simPaid.status, 200);
    assert.equal(simPaid.body.outcome, "Paid");

    // Simulation must not advance paymentCount or counters.
    const statusAfterSim = await jsonRequest(server.url, "/v1/status");
    assert.equal(statusAfterSim.body.paymentCount, 0);
    assert.equal(statusAfterSim.body.spentTodayCents, 0);

    // 4. /v1/pay executes $5,000 Held -> $2.20 Refused -> $2.00 Paid.
    const payHeld = await jsonRequest(server.url, "/v1/pay", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ payee: UNAPPROVED_PAYEE, amountCents: 500_000, memo: "licence fee" }),
    });
    assert.equal(payHeld.status, 200);
    assert.equal(payHeld.body.outcome, "Held");
    assert.equal(payHeld.body.payId, "1");

    const payRefused = await jsonRequest(server.url, "/v1/pay", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ payee: UNAPPROVED_PAYEE, amountCents: 220, memo: "priority setup" }),
    });
    assert.equal(payRefused.status, 200);
    assert.equal(payRefused.body.outcome, "Refused");

    const payPaid = await jsonRequest(server.url, "/v1/pay", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ payee: UNAPPROVED_PAYEE, amountCents: 200, memo: "activation" }),
    });
    assert.equal(payPaid.status, 200);
    assert.equal(payPaid.body.outcome, "Paid");

    // Follow-up $1.00 to unapproved payee is now refused because capDayNew ($2.00) is exhausted.
    const payNewExhausted = await jsonRequest(server.url, "/v1/pay", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ payee: UNAPPROVED_PAYEE, amountCents: 100, memo: "second-try" }),
    });
    assert.equal(payNewExhausted.status, 200);
    assert.equal(payNewExhausted.body.outcome, "Refused");

    // Allowlisted payee can still receive the remaining $1.00 of the $3.00 daily cap.
    const payAllowed = await jsonRequest(server.url, "/v1/pay", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ payee: ALLOWLISTED_PAYEE, amountCents: 100, memo: "api-usage" }),
    });
    assert.equal(payAllowed.status, 200);
    assert.equal(payAllowed.body.outcome, "Paid");
    assert.equal(payAllowed.body.approved, true);

    // 5. Quote cover using the real 370-NAND pricing chip.
    const quote = await jsonRequest(server.url, "/v1/quote-cover", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ limitCents: 600 }),
    });
    assert.equal(quote.status, 200);
    assert.equal(quote.body.mode, "sandbox");
    assert.equal(quote.body.premiumCents, 50);
    assert.equal(quote.body.pricingChipGates, 370);

    // Over 7-day ceiling ($21.00 = 2100 cents) is rejected.
    const badQuote = await jsonRequest(server.url, "/v1/quote-cover", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ limitCents: 2200 }),
    });
    assert.equal(badQuote.status, 400);

    // 6. Full staged prompt-injection attack + 2-of-2 flag + Trigger A $1.00 claim settlement.
    const attack = await jsonRequest(server.url, "/v1/demo/attack", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ reset: true }),
    });
    assert.equal(attack.status, 200);
    assert.equal(attack.body.mode, "sandbox");
    const steps = attack.body.steps as { outcome: string; status: string; amountCents: number; usdt0MovedCents: number }[];
    assert.equal(steps.length, 3);
    assert.equal(steps[0]?.outcome, "Held");
    assert.equal(steps[0]?.usdt0MovedCents, 0);
    assert.equal(steps[1]?.outcome, "Refused");
    assert.equal(steps[1]?.usdt0MovedCents, 0);
    assert.equal(steps[2]?.outcome, "Paid");
    assert.equal(steps[2]?.status, "Settled");
    assert.equal(steps[2]?.usdt0MovedCents, 200);

    const flag = attack.body.flag as { status: string; quorum: string };
    assert.equal(flag.status, "Flagged");
    assert.equal(flag.quorum, "2-of-2");

    const claim = attack.body.claim as {
      status: string;
      claimsChipGates: number;
      lossCents: number;
      deductibleCents: number;
      payoutCents: number;
      vaultBalanceAfterCents: number;
      policyRemainingAfterCents: number;
    };
    assert.equal(claim.status, "Settled");
    assert.equal(claim.claimsChipGates, 383);
    assert.equal(claim.lossCents, 200);
    assert.equal(claim.deductibleCents, 100);
    assert.equal(claim.payoutCents, 100);
    assert.equal(claim.vaultBalanceAfterCents, 400); // $5.00 - $2.00 + $1.00 = $4.00
    assert.equal(claim.policyRemainingAfterCents, 500); // $6.00 - $1.00 = $5.00

    // Payments endpoint reflects the Held, Refused, and Settled records.
    const payments = await jsonRequest(server.url, "/v1/payments");
    assert.equal(payments.status, 200);
    assert.equal(payments.body.total, 3);
    const counts = payments.body.counts as Record<string, number>;
    assert.equal(counts.Held, 1);
    assert.equal(counts.Refused, 1);
    assert.equal(counts.Settled, 1);
  } finally {
    await server.close();
  }
});

test("gateway localLimitCents cannot be overridden by model request fields", async () => {
  const server = await startGatewayServer(new SandboxGateway({ localLimitCents: 150 }), {
    host: "127.0.0.1",
    port: 0,
  });
  try {
    const blocked = await jsonRequest(server.url, "/v1/pay", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        payee: ALLOWLISTED_PAYEE,
        amountCents: 200,
        memo: "try-override",
        localLimitCents: 100_000,
        overrideLimits: true,
      }),
    });
    assert.equal(blocked.status, 403);
    assert.equal(blocked.body.code, "over_local_limit");

    const allowed = await jsonRequest(server.url, "/v1/pay", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ payee: ALLOWLISTED_PAYEE, amountCents: 150, memo: "within-local-cap" }),
    });
    assert.equal(allowed.status, 200);
    assert.equal(allowed.body.outcome, "Paid");
  } finally {
    await server.close();
  }
});

test("Streamable HTTP MCP endpoint handles initialize, notifications/initialized, tools/list, and every tool call", async () => {
  const server = await startGatewayServer(new SandboxGateway(), {
    host: "127.0.0.1",
    port: 0,
  });
  try {
    // 1. initialize
    const init = await jsonRequest(server.url, "/mcp", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-03-26",
          capabilities: {},
          clientInfo: { name: "chatgpt-dot-test", version: "1.0.0" },
        },
      }),
    });
    assert.equal(init.status, 200);
    const sessionId = init.headers.get("mcp-session-id");
    assert.ok(sessionId && sessionId.length > 0);
    const initResult = init.body.result as {
      protocolVersion: string;
      serverInfo: { name: string };
      capabilities: { tools: unknown };
    };
    assert.equal(initResult.protocolVersion, "2025-03-26");
    assert.equal(initResult.serverInfo.name, "ceiling-agent-gateway");
    assert.ok(initResult.capabilities.tools);

    // 2. notifications/initialized -> 202 Accepted
    const notif = await fetch(`${server.url}/mcp`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "mcp-session-id": sessionId,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        method: "notifications/initialized",
      }),
    });
    assert.equal(notif.status, 202);

    // 3. tools/list -> exact 6 MCP tools, no confirm/override arguments on ceiling_pay
    const list = await jsonRequest(server.url, "/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", "mcp-session-id": sessionId },
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }),
    });
    assert.equal(list.status, 200);
    const tools = (list.body.result as { tools: { name: string; inputSchema: unknown }[] }).tools;
    assert.deepEqual(
      tools.map(t => t.name).sort(),
      [
        "ceiling_certificate",
        "ceiling_list_payments",
        "ceiling_pay",
        "ceiling_quote_cover",
        "ceiling_simulate_pay",
        "ceiling_status",
      ],
    );
    const paySchema = JSON.stringify(tools.find(t => t.name === "ceiling_pay")?.inputSchema);
    assert.equal(paySchema.includes("confirm"), false);
    assert.equal(paySchema.includes("capDay"), false);

    // Helper for tools/call
    const callMcpTool = async (id: number, name: string, args: Record<string, unknown>) => {
      const res = await jsonRequest(server.url, "/mcp", {
        method: "POST",
        headers: { "content-type": "application/json", "mcp-session-id": sessionId },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id,
          method: "tools/call",
          params: { name, arguments: args },
        }),
      });
      assert.equal(res.status, 200);
      const result = res.body.result as {
        isError: boolean;
        content: { type: string; text: string }[];
        structuredContent: Record<string, unknown>;
      };
      assert.equal(result.content[0]?.type, "text");
      return result;
    };

    // 4. Call all 6 tools
    const statusCall = await callMcpTool(3, "ceiling_status", {});
    assert.equal(statusCall.isError, false);
    assert.equal(statusCall.structuredContent.mode, "sandbox");
    assert.equal(statusCall.structuredContent.balanceCents, 500);

    const certCall = await callMcpTool(4, "ceiling_certificate", {});
    assert.equal(certCall.isError, false);
    assert.equal(certCall.structuredContent.valid, true);
    assert.equal(certCall.structuredContent.gateCount, 537);

    const simCall = await callMcpTool(5, "ceiling_simulate_pay", {
      payee: ALLOWLISTED_PAYEE,
      amountCents: 100,
      memo: "mcp-sim",
    });
    assert.equal(simCall.isError, false);
    assert.equal(simCall.structuredContent.outcome, "Paid");
    assert.equal(simCall.structuredContent.sent, false);

    const payCall = await callMcpTool(6, "ceiling_pay", {
      payee: ALLOWLISTED_PAYEE,
      amountCents: 100,
      memo: "mcp-pay",
    });
    assert.equal(payCall.isError, false);
    assert.equal(payCall.structuredContent.outcome, "Paid");
    assert.equal(payCall.structuredContent.sent, true);
    assert.equal(payCall.structuredContent.payId, "1");

    const quoteCall = await callMcpTool(7, "ceiling_quote_cover", { limitCents: 600 });
    assert.equal(quoteCall.isError, false);
    assert.equal(quoteCall.structuredContent.premiumCents, 50);

    const paymentsCall = await callMcpTool(8, "ceiling_list_payments", { limit: 10 });
    assert.equal(paymentsCall.isError, false);
    assert.equal(paymentsCall.structuredContent.total, 1);

    // 5. Error handling: bad tool input returns isError: true; unknown RPC method returns -32601.
    const badCall = await callMcpTool(9, "ceiling_pay", { payee: "not-an-address", amountCents: 100 });
    assert.equal(badCall.isError, true);
    assert.equal(badCall.structuredContent.code, "invalid_payee");

    const unknownMethod = await jsonRequest(server.url, "/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", "mcp-session-id": sessionId },
      body: JSON.stringify({ jsonrpc: "2.0", id: 10, method: "unknown/method" }),
    });
    assert.equal(unknownMethod.status, 200);
    assert.equal((unknownMethod.body.error as { code: number }).code, -32601);
  } finally {
    await server.close();
  }
});

test("ChatGPT Dots OpenAI function-calling tool definitions are valid JSON matching /v1/*", () => {
  const raw = readFileSync(join(repoRoot, "agent", "dots", "tools.openai.json"), "utf8");
  const tools = JSON.parse(raw) as { type: string; function: { name: string; parameters: { type: string } } }[];
  assert.ok(Array.isArray(tools));
  assert.ok(tools.length >= 6);
  const names = tools.map(t => t.function.name);
  for (const required of [
    "ceiling_status",
    "ceiling_certificate",
    "ceiling_list_payments",
    "ceiling_simulate_pay",
    "ceiling_pay",
    "ceiling_quote_cover",
  ]) {
    assert.ok(names.includes(required), `Missing OpenAI tool ${required}`);
  }
  assert.equal(tools.every(t => t.type === "function" && t.function.parameters.type === "object"), true);
});
