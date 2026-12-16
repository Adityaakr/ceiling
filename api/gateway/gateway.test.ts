import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { keccak256 } from "ethers";
import { compilePolicy, policyParams } from "../../chips/index.js";
import { ChainGateway } from "./chain.js";
import { POLICY_GATES } from "./gates.js";
import { deriveSigningKey } from "./keys.js";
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
      "/v1/keys",
      "/v1/keys/me",
      "/v1/keys/revoke",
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

test("self-service HMAC API keys: mint, /v1/keys/me, tamper rejection, read-simulate guards, revoke, restart survival, and rate limit", async () => {
  const masterToken = "operator-master-secret-token-xyz-987654";
  const server = await startGatewayServer(new SandboxGateway(), {
    host: "127.0.0.1",
    port: 0,
    token: masterToken,
    keyRateLimitPerHour: 3,
    publicUrl: "https://gateway.ceiling.example",
  });
  let issuedKey = "";
  let issuedKeyId = "";
  try {
    // 1. Discovery endpoints advertise self-service key minting.
    const llmsText = await (await fetch(`${server.url}/llms.txt`)).text();
    assert.match(llmsText, /POST https:\/\/gateway\.ceiling\.example\/v1\/keys/);
    const card = await jsonRequest(server.url, "/.well-known/agent-card.json");
    assert.equal((card.body.interfaces as { createKey: string }).createKey, "https://gateway.ceiling.example/v1/keys");
    const mcpManifest = await jsonRequest(server.url, "/.well-known/mcp.json");
    assert.equal((mcpManifest.body.authentication as { selfServiceEndpoint: string }).selfServiceEndpoint, "https://gateway.ceiling.example/v1/keys");

    // 2. Public POST /v1/keys validates label and vault.
    const badLabel = await jsonRequest(server.url, "/v1/keys", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ label: "x".repeat(49) }),
    });
    assert.equal(badLabel.status, 400);
    assert.equal(badLabel.body.code, "invalid_label");

    const badVault = await jsonRequest(server.url, "/v1/keys", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ label: "Bad Vault", vault: "not-an-address" }),
    });
    assert.equal(badVault.status, 400);
    assert.equal(badVault.body.code, "invalid_vault");

    // 3. Mint a personal self-service key without any Authorization header.
    const created = await jsonRequest(server.url, "/v1/keys", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ label: "My ChatGPT Dot" }),
    });
    assert.equal(created.status, 201);
    assert.equal(created.body.ok, true);
    assert.equal(created.body.label, "My ChatGPT Dot");
    assert.equal(created.body.scope, "read-simulate");
    assert.equal(created.body.mcpUrl, "https://gateway.ceiling.example/mcp");
    assert.equal(created.body.openapiUrl, "https://gateway.ceiling.example/openapi.json");
    assert.match(String(created.body.key), /^ceil_v1_[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
    assert.match(String(created.body.prefix), /^ceil_v1_••••.{4}$/);
    issuedKey = String(created.body.key);
    issuedKeyId = String(created.body.keyId);

    // 4. GET /v1/keys/me returns metadata for both self-service and master tokens, rejects unauthed.
    const meUnauthed = await jsonRequest(server.url, "/v1/keys/me");
    assert.equal(meUnauthed.status, 401);

    const meSelf = await jsonRequest(server.url, "/v1/keys/me", {
      headers: { authorization: `Bearer ${issuedKey}` },
    });
    assert.equal(meSelf.status, 200);
    assert.equal(meSelf.body.ok, true);
    assert.equal(meSelf.body.keyId, issuedKeyId);
    assert.equal(meSelf.body.label, "My ChatGPT Dot");
    assert.equal(meSelf.body.scope, "read-simulate");
    assert.equal(meSelf.body.master, false);

    const meMaster = await jsonRequest(server.url, "/v1/keys/me", {
      headers: { authorization: `Bearer ${masterToken}` },
    });
    assert.equal(meMaster.status, 200);
    assert.equal(meMaster.body.scope, "master");
    assert.equal(meMaster.body.master, true);

    // 5. Tampered payload or signature is strictly rejected with 401.
    const [payloadPart, sigPart] = issuedKey.slice("ceil_v1_".length).split(".");
    const decoded = JSON.parse(Buffer.from(payloadPart, "base64url").toString("utf8")) as Record<string, unknown>;
    const forgedPayload = Buffer.from(JSON.stringify({ ...decoded, scope: "master" }), "utf8").toString("base64url");
    const tamperedKey = `ceil_v1_${forgedPayload}.${sigPart}`;
    const tamperedRes = await jsonRequest(server.url, "/v1/status", {
      headers: { authorization: `Bearer ${tamperedKey}` },
    });
    assert.equal(tamperedRes.status, 401);

    const badSigKey = `ceil_v1_${payloadPart}.${sigPart.slice(0, -1)}${sigPart.endsWith("A") ? "B" : "A"}`;
    const badSigRes = await jsonRequest(server.url, "/v1/status", {
      headers: { authorization: `Bearer ${badSigKey}` },
    });
    assert.equal(badSigRes.status, 401);

    // 6. Self-service key works on /mcp (tools/list, ceiling_status, ceiling_pay guarded) and /v1/* reads.
    const mcpList = await jsonRequest(server.url, "/mcp", {
      method: "POST",
      headers: {
        authorization: `Bearer ${issuedKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    });
    assert.equal(mcpList.status, 200);
    assert.equal(((mcpList.body.result as { tools: unknown[] }).tools).length, 6);

    const mcpStatus = await jsonRequest(server.url, "/mcp", {
      method: "POST",
      headers: {
        authorization: `Bearer ${issuedKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "ceiling_status", arguments: {} },
      }),
    });
    assert.equal(mcpStatus.status, 200);
    const statusStructured = (mcpStatus.body.result as { isError: boolean; structuredContent: Record<string, unknown> });
    assert.equal(statusStructured.isError, false);
    assert.equal(statusStructured.structuredContent.balanceCents, 500);

    // CRITICAL GUARD: ceiling_pay via MCP with self-service key must simulate only, never broadcast or mutate state!
    const mcpPay = await jsonRequest(server.url, "/mcp", {
      method: "POST",
      headers: {
        authorization: `Bearer ${issuedKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: {
          name: "ceiling_pay",
          arguments: { payee: ALLOWLISTED_PAYEE, amountCents: 100, memo: "safe-test", send: true },
        },
      }),
    });
    assert.equal(mcpPay.status, 200);
    const mcpPayRes = (mcpPay.body.result as { isError: boolean; structuredContent: Record<string, unknown> });
    assert.equal(mcpPayRes.isError, false);
    assert.equal(mcpPayRes.structuredContent.outcome, "Paid");
    assert.equal(mcpPayRes.structuredContent.simulated, true);
    assert.equal(mcpPayRes.structuredContent.broadcast, false);
    assert.equal(mcpPayRes.structuredContent.sent, false);
    assert.equal(mcpPayRes.structuredContent.keyScope, "read-simulate");

    // CRITICAL GUARD: POST /v1/pay with self-service key returns 200 with simulated: true, broadcast: false, zero mutation.
    const restPay = await jsonRequest(server.url, "/v1/pay", {
      method: "POST",
      headers: {
        authorization: `Bearer ${issuedKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ payee: ALLOWLISTED_PAYEE, amountCents: 100, memo: "rest-safe-test", send: true }),
    });
    assert.equal(restPay.status, 200);
    assert.equal(restPay.body.outcome, "Paid");
    assert.equal(restPay.body.simulated, true);
    assert.equal(restPay.body.broadcast, false);
    assert.equal(restPay.body.sent, false);
    assert.equal(restPay.body.keyScope, "read-simulate");

    // Verify zero state mutation occurred after both ceiling_pay and POST /v1/pay.
    const statusAfterPay = await jsonRequest(server.url, "/v1/status", {
      headers: { authorization: `Bearer ${issuedKey}` },
    });
    assert.equal(statusAfterPay.body.paymentCount, 0);
    assert.equal(statusAfterPay.body.spentTodayCents, 0);

    // CRITICAL GUARD: POST /v1/buy-cover and POST /v1/demo/attack return 403 for self-service keys.
    const buyCoverBlocked = await jsonRequest(server.url, "/v1/buy-cover", {
      method: "POST",
      headers: {
        authorization: `Bearer ${issuedKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ limitCents: 600, send: true }),
    });
    assert.equal(buyCoverBlocked.status, 403);
    assert.equal(buyCoverBlocked.body.code, "read_simulate_only");

    const demoBlocked = await jsonRequest(server.url, "/v1/demo/attack", {
      method: "POST",
      headers: {
        authorization: `Bearer ${issuedKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ reset: true }),
    });
    assert.equal(demoBlocked.status, 403);
    assert.equal(demoBlocked.body.code, "read_simulate_only");

    // Master token continues to have full unchanged access on /v1/pay and /v1/buy-cover.
    const masterPay = await jsonRequest(server.url, "/v1/pay", {
      method: "POST",
      headers: {
        authorization: `Bearer ${masterToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ payee: ALLOWLISTED_PAYEE, amountCents: 100, memo: "master-pay" }),
    });
    assert.equal(masterPay.status, 200);
    assert.equal(masterPay.body.sent, true);
    assert.equal(masterPay.body.payId, "1");

    // 7. Rate limit enforces max keys/hour/IP (3 keys allowed, 4th gets 429).
    const key2 = await jsonRequest(server.url, "/v1/keys", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ label: "Second Key" }),
    });
    assert.equal(key2.status, 201);
    const key3 = await jsonRequest(server.url, "/v1/keys", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ label: "Third Key" }),
    });
    assert.equal(key3.status, 201);
    const key4Limited = await jsonRequest(server.url, "/v1/keys", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ label: "Fourth Key" }),
    });
    assert.equal(key4Limited.status, 429);
    assert.equal(key4Limited.body.code, "rate_limited");

    // 8. Self-service key cannot revoke another keyId, but can revoke itself -> subsequent use returns 401.
    const revokeOther = await jsonRequest(server.url, "/v1/keys/revoke", {
      method: "POST",
      headers: {
        authorization: `Bearer ${issuedKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ keyId: String(key2.body.keyId) }),
    });
    assert.equal(revokeOther.status, 403);

    const revokeSelf = await jsonRequest(server.url, "/v1/keys/revoke", {
      method: "POST",
      headers: { authorization: `Bearer ${issuedKey}` },
    });
    assert.equal(revokeSelf.status, 200);
    assert.equal(revokeSelf.body.ok, true);
    assert.equal(revokeSelf.body.revoked, issuedKeyId);

    const afterRevoke = await jsonRequest(server.url, "/v1/status", {
      headers: { authorization: `Bearer ${issuedKey}` },
    });
    assert.equal(afterRevoke.status, 401);

    // Master token can revoke key2 by keyId.
    const masterRevoke = await jsonRequest(server.url, "/v1/keys/revoke", {
      method: "POST",
      headers: {
        authorization: `Bearer ${masterToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ keyId: String(key2.body.keyId) }),
    });
    assert.equal(masterRevoke.status, 200);
    assert.equal(masterRevoke.body.revoked, key2.body.keyId);
    const key2AfterRevoke = await jsonRequest(server.url, "/v1/keys/me", {
      headers: { authorization: `Bearer ${String(key2.body.key)}` },
    });
    assert.equal(key2AfterRevoke.status, 401);
  } finally {
    await server.close();
  }

  // 9. Stateless restart survival: a fresh server instance with the same CEILING_GATEWAY_TOKEN accepts a previously minted key.
  const server2 = await startGatewayServer(new SandboxGateway(), {
    host: "127.0.0.1",
    port: 0,
    token: masterToken,
  });
  try {
    // issuedKey was only revoked in server1's memory; minting & verifying across restart confirms stateless HMAC determinism.
    const meAcrossRestart = await jsonRequest(server2.url, "/v1/keys/me", {
      headers: { authorization: `Bearer ${issuedKey}` },
    });
    assert.equal(meAcrossRestart.status, 200);
    assert.equal(meAcrossRestart.body.keyId, issuedKeyId);
    assert.equal(meAcrossRestart.body.scope, "read-simulate");
  } finally {
    await server2.close();
  }
});

test("ChatGPT Dots compatibility: ?token= self-service auth (master rejected) and stateless OAuth 2.1 + PKCE S256 + DCR", async () => {
  const masterToken = "operator-master-oauth-secret-555555";
  const publicUrl = "https://gateway.ceiling.example";
  const server = await startGatewayServer(new SandboxGateway(), {
    host: "127.0.0.1",
    port: 0,
    token: masterToken,
    publicUrl,
  });

  try {
    // 1. 401 on /mcp advertises RFC 9728 resource_metadata in WWW-Authenticate header.
    const unauthedMcp = await jsonRequest(server.url, "/mcp", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    });
    assert.equal(unauthedMcp.status, 401);
    assert.equal(
      unauthedMcp.headers.get("www-authenticate"),
      `Bearer resource_metadata="${publicUrl}/.well-known/oauth-protected-resource"`,
    );

    // 2. RFC 9728 protected resource metadata and RFC 8414 authorization server metadata.
    const prm = await jsonRequest(server.url, "/.well-known/oauth-protected-resource");
    assert.equal(prm.status, 200);
    assert.equal(prm.body.resource, `${publicUrl}/mcp`);
    assert.deepEqual(prm.body.authorization_servers, [publicUrl]);
    assert.deepEqual(prm.body.scopes_supported, ["read-simulate"]);
    assert.deepEqual(prm.body.bearer_methods_supported, ["header"]);

    const asMeta = await jsonRequest(server.url, "/.well-known/oauth-authorization-server");
    assert.equal(asMeta.status, 200);
    assert.equal(asMeta.body.issuer, publicUrl);
    assert.equal(asMeta.body.authorization_endpoint, `${publicUrl}/oauth/authorize`);
    assert.equal(asMeta.body.token_endpoint, `${publicUrl}/oauth/token`);
    assert.equal(asMeta.body.registration_endpoint, `${publicUrl}/oauth/register`);
    assert.deepEqual(asMeta.body.code_challenge_methods_supported, ["S256"]);

    // 3. ?token= and ?api_key= query-param auth: self-service key works on /mcp and /v1/*, master token is strictly rejected!
    const created = await jsonRequest(server.url, "/v1/keys", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ label: "ChatGPT No-Auth URL" }),
    });
    assert.equal(created.status, 201);
    const selfKey = String(created.body.key);
    assert.equal(created.body.noAuthMcpUrl, `${publicUrl}/mcp?token=${encodeURIComponent(selfKey)}`);

    const mcpViaQuery = await jsonRequest(server.url, `/mcp?token=${encodeURIComponent(selfKey)}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    });
    assert.equal(mcpViaQuery.status, 200);
    assert.equal(((mcpViaQuery.body.result as { tools: unknown[] }).tools).length, 6);

    const statusViaApiKey = await jsonRequest(server.url, `/v1/status?api_key=${encodeURIComponent(selfKey)}`);
    assert.equal(statusViaApiKey.status, 200);
    assert.equal(statusViaApiKey.body.balanceCents, 500);

    // Self-service key via ?token= still enforces zero-spend read-simulate guard on ceiling_pay.
    const payViaQuery = await jsonRequest(server.url, `/mcp?token=${encodeURIComponent(selfKey)}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: {
          name: "ceiling_pay",
          arguments: { payee: ALLOWLISTED_PAYEE, amountCents: 100, memo: "no-auth-url", send: true },
        },
      }),
    });
    assert.equal(payViaQuery.status, 200);
    const payViaQueryResult = (payViaQuery.body.result as { isError: boolean; structuredContent: Record<string, unknown> });
    assert.equal(payViaQueryResult.isError, false);
    assert.equal(payViaQueryResult.structuredContent.simulated, true);
    assert.equal(payViaQueryResult.structuredContent.broadcast, false);
    assert.equal(payViaQueryResult.structuredContent.keyScope, "read-simulate");

    // Master CEILING_GATEWAY_TOKEN MUST NEVER work in query strings!
    const masterInTokenParam = await jsonRequest(server.url, `/mcp?token=${encodeURIComponent(masterToken)}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/list", params: {} }),
    });
    assert.equal(masterInTokenParam.status, 401);

    const masterInApiKeyParam = await jsonRequest(server.url, `/v1/status?api_key=${encodeURIComponent(masterToken)}`);
    assert.equal(masterInApiKeyParam.status, 401);

    // 4. Stateless OAuth 2.1 Dynamic Client Registration (DCR).
    const badDcr = await jsonRequest(server.url, "/oauth/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ client_name: "Bad", redirect_uris: ["http://evil.example/cb"] }),
    });
    assert.equal(badDcr.status, 400);
    assert.equal(badDcr.body.error, "invalid_redirect_uri");

    const redirectUri = "https://chatgpt.com/connector_platform_oauth_redirect";
    const dcr = await jsonRequest(server.url, "/oauth/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ client_name: "ChatGPT Connector", redirect_uris: [redirectUri] }),
    });
    assert.equal(dcr.status, 201);
    assert.match(String(dcr.body.client_id), /^ceil_dcr_[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
    assert.equal(dcr.body.token_endpoint_auth_method, "none");
    const clientId = String(dcr.body.client_id);

    // 5. OAuth 2.1 Authorize GET consent page + POST approval + PKCE S256 token exchange.
    const codeVerifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk-ceiling-pkce-verifier-01";
    const codeChallenge = createHash("sha256").update(codeVerifier, "utf8").digest("base64url");
    const state = "state-xyz-123";

    const authPageRes = await fetch(
      `${server.url}/oauth/authorize?response_type=code&client_id=${encodeURIComponent(clientId)}&redirect_uri=${encodeURIComponent(redirectUri)}&code_challenge=${encodeURIComponent(codeChallenge)}&code_challenge_method=S256&state=${encodeURIComponent(state)}&scope=read-simulate`,
    );
    assert.equal(authPageRes.status, 200);
    assert.match(authPageRes.headers.get("content-type") ?? "", /^text\/html/i);
    const html = await authPageRes.text();
    assert.match(html, /Read live X Layer mainnet \+ safe TapeOut chip evaluation \(zero spend\)/);
    assert.match(html, /Approve &amp; Connect/);
    assert.match(html, /name="continue_in_browser" value="1"/);

    const consentParams = {
      client_id: clientId,
      redirect_uri: redirectUri,
      code_challenge: codeChallenge,
      code_challenge_method: "S256",
      state,
      scope: "read-simulate",
    };
    for (const decision of ["approve", "deny"]) {
      const handoff = await fetch(`${server.url}/oauth/authorize`, {
        method: "POST",
        redirect: "manual",
        body: new URLSearchParams({ ...consentParams, decision, continue_in_browser: "1" }),
      });
      assert.equal(handoff.status, 200);
      assert.equal(handoff.headers.get("location"), null);
      assert.equal(handoff.headers.get("content-security-policy"), authPageRes.headers.get("content-security-policy"));
      assert.equal(handoff.headers.get("x-frame-options"), "DENY");
      assert.equal(handoff.headers.get("cache-control"), "no-store");
      assert.equal(handoff.headers.get("referrer-policy"), "no-referrer");
      const handoffHtml = await handoff.text();
      const target = handoffHtml.match(/<meta http-equiv="refresh" content="0; url=([^"]+)">/)?.[1];
      assert.ok(target);
      assert.ok(handoffHtml.includes(`<a href="${target}">`));
      const callback = new URL(target.replaceAll("&amp;", "&"));
      assert.equal(`${callback.origin}${callback.pathname}`, redirectUri);
      assert.equal(callback.searchParams.get("state"), state);
      if (decision === "approve") {
        assert.match(callback.searchParams.get("code") ?? "", /^ceil_code_/);
        assert.equal(callback.searchParams.get("error"), null);
      } else {
        assert.equal(callback.searchParams.get("error"), "access_denied");
        assert.equal(callback.searchParams.get("code"), null);
      }
    }

    const approveRes = await fetch(`${server.url}/oauth/authorize`, {
      method: "POST",
      redirect: "manual",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ ...consentParams, decision: "approve" }).toString(),
    });
    assert.equal(approveRes.status, 302);
    const location = approveRes.headers.get("location");
    assert.ok(location);
    const redirectBack = new URL(location);
    assert.equal(`${redirectBack.origin}${redirectBack.pathname}`, redirectUri);
    assert.equal(redirectBack.searchParams.get("state"), state);
    const authCode = redirectBack.searchParams.get("code");
    assert.ok(authCode && authCode.startsWith("ceil_code_"));

    const exchangeParams = {
      grant_type: "authorization_code",
      code: authCode,
      redirect_uri: redirectUri,
      client_id: clientId,
      code_verifier: codeVerifier,
    };
    for (const changes of [
      { code_verifier: "wrong-verifier-value-that-is-at-least-forty-three-characters-long" },
      { redirect_uri: `${redirectUri} ` },
    ]) {
      const rejected = await jsonRequest(server.url, "/oauth/token", {
        method: "POST",
        body: new URLSearchParams({ ...exchangeParams, ...changes }),
      });
      assert.equal(rejected.status, 400);
      assert.equal(rejected.body.error, "invalid_grant");
    }

    // Valid PKCE S256 token exchange issues ceil_v1_... access_token + refresh_token.
    const tokenRes = await jsonRequest(server.url, "/oauth/token", {
      method: "POST",
      body: new URLSearchParams(exchangeParams),
    });
    assert.equal(tokenRes.status, 200);
    assert.equal(tokenRes.body.token_type, "Bearer");
    assert.equal(tokenRes.body.expires_in, 86400);
    assert.equal(tokenRes.body.scope, "read-simulate");
    assert.match(String(tokenRes.body.access_token), /^ceil_v1_/);
    assert.match(String(tokenRes.body.refresh_token), /^ceil_rt_/);

    // Replaying the same authorization code fails (single-use).
    const replayRes = await jsonRequest(server.url, "/oauth/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code: authCode,
        redirect_uri: redirectUri,
        client_id: clientId,
        code_verifier: codeVerifier,
      }).toString(),
    });
    assert.equal(replayRes.status, 400);
    assert.equal(replayRes.body.error, "invalid_grant");

    // Authenticated /mcp call using the OAuth-issued access_token works & enforces read-simulate guard.
    const oauthMcp = await jsonRequest(server.url, "/mcp", {
      method: "POST",
      headers: {
        authorization: `Bearer ${String(tokenRes.body.access_token)}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 10,
        method: "tools/call",
        params: {
          name: "ceiling_pay",
          arguments: { payee: ALLOWLISTED_PAYEE, amountCents: 100, memo: "oauth-test", send: true },
        },
      }),
    });
    assert.equal(oauthMcp.status, 200);
    const oauthPayResult = (oauthMcp.body.result as { isError: boolean; structuredContent: Record<string, unknown> });
    assert.equal(oauthPayResult.isError, false);
    assert.equal(oauthPayResult.structuredContent.simulated, true);
    assert.equal(oauthPayResult.structuredContent.broadcast, false);
    assert.equal(oauthPayResult.structuredContent.keyScope, "read-simulate");

    // Refresh token grant rotates a working read-simulate access_token.
    const refreshRes = await jsonRequest(server.url, "/oauth/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: String(tokenRes.body.refresh_token),
        client_id: clientId,
      }).toString(),
    });
    assert.equal(refreshRes.status, 200);
    assert.match(String(refreshRes.body.access_token), /^ceil_v1_/);
    const refreshedMe = await jsonRequest(server.url, "/v1/keys/me", {
      headers: { authorization: `Bearer ${String(refreshRes.body.access_token)}` },
    });
    assert.equal(refreshedMe.status, 200);
    assert.equal(refreshedMe.body.scope, "read-simulate");
  } finally {
    await server.close();
  }
});

test("OAuth exact redirect_uri binding across restarts + legacy access/refresh token preservation", async () => {
  const masterToken = "operator-exact-binding-test-secret-99999";
  const signingKey = deriveSigningKey({ masterToken });
  const registeredUri = "http://127.0.0.1:9898/registered?tenant=fixture";
  const paddedUris = [` ${registeredUri}`, `${registeredUri} `];
  const unregisteredPath = "http://127.0.0.1:9898/different?tenant=fixture";
  const unregisteredQuery = "http://127.0.0.1:9898/registered?tenant=other";
  const challenge = createHash("sha256")
    .update("synthetic-proof-fixture-for-gateway-restart-verifier-001")
    .digest("base64url");

  const longUris = Array.from({ length: 10 }, (_, index) =>
    `http://127.0.0.1:9898/callback/${index}/`.padEnd(512, "a"),
  );
  let registeredClientId = "";
  let longRegistrationId = "";
  const first = await startGatewayServer(new SandboxGateway(), {
    host: "127.0.0.1",
    port: 0,
    token: masterToken,
  });
  try {
    const register = (redirectUris: string[]) => jsonRequest(first.url, "/oauth/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ client_name: "Exact Binding Client", redirect_uris: redirectUris }),
    });
    for (const paddedUri of paddedUris) {
      const rejected = await register([paddedUri]);
      assert.equal(rejected.status, 400);
      assert.equal(rejected.body.error, "invalid_redirect_uri");
    }
    const reg = await register([registeredUri]);
    assert.equal(reg.status, 201);
    registeredClientId = String(reg.body.client_id);
    assert.match(registeredClientId, /^ceil_dcr_/);

    const longReg = await register(longUris);
    assert.equal(longReg.status, 201);
    assert.deepEqual(longReg.body.redirect_uris, longUris);
    longRegistrationId = String(longReg.body.client_id);
    assert.ok(longRegistrationId.length < 1024);
  } finally {
    await first.close();
  }

  // Restart gateway with the same masterToken (zero DB) and verify exact redirect binding + legacy token preservation.
  const restarted = await startGatewayServer(new SandboxGateway(), {
    host: "127.0.0.1",
    port: 0,
    token: masterToken,
  });
  try {
    const makeParams = (client_id: string, redirect_uri: string) => ({
      response_type: "code",
      client_id,
      redirect_uri,
      code_challenge: challenge,
      code_challenge_method: "S256",
      scope: "read-simulate",
      state: "exact-binding-state",
    });

    const priorRegistration = Buffer.from(JSON.stringify({
      id: "c_previous_format",
      redirect_uris: [registeredUri],
      iat: Math.floor(Date.now() / 1000),
    }), "utf8").toString("base64url");
    const priorClientUnsigned = `ceil_dcr_${priorRegistration}`;
    const priorClientSig = createHmac("sha256", signingKey).update(priorClientUnsigned).digest("base64url");
    const priorClientId = `${priorClientUnsigned}.${priorClientSig}`;

    for (const [clientId, uri] of [
      [registeredClientId, registeredUri],
      [priorClientId, registeredUri],
      [longRegistrationId, longUris[9]],
    ]) {
      const params = makeParams(clientId, uri);
      const endpoint = `${restarted.url}/oauth/authorize`;
      const okGet = await fetch(`${endpoint}?${new URLSearchParams(params)}`, { redirect: "manual" });
      assert.equal(okGet.status, 200);
      const okPost = await fetch(endpoint, {
        method: "POST",
        redirect: "manual",
        body: new URLSearchParams({ ...params, decision: "approve" }),
      });
      assert.equal(okPost.status, 302);
      const location = okPost.headers.get("location");
      assert.ok(location);
      const callback = new URL(location);
      assert.ok(callback.searchParams.has("code"));
      assert.equal(callback.searchParams.get("state"), params.state);
      callback.searchParams.delete("code");
      callback.searchParams.delete("state");
      assert.equal(callback.toString(), uri);
    }

    for (const badUri of [unregisteredPath, unregisteredQuery, ...paddedUris]) {
      const badGet = await jsonRequest(
        restarted.url,
        `/oauth/authorize?${new URLSearchParams(makeParams(registeredClientId, badUri))}`,
      );
      assert.equal(badGet.status, 400);
      assert.equal(badGet.body.error, "invalid_redirect_uri");

      const badPost = await jsonRequest(restarted.url, "/oauth/authorize", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          ...makeParams(registeredClientId, badUri),
          decision: "approve",
          continue_in_browser: "1",
        }).toString(),
      });
      assert.equal(badPost.status, 400);
      assert.equal(badPost.body.error, "invalid_redirect_uri");
      assert.equal(badPost.headers.get("location"), null);
    }

    // Legacy opaque client IDs and tampered signed IDs cannot bypass authorize binding.
    const tamperedClientId = `${registeredClientId.slice(0, -1)}${registeredClientId.endsWith("A") ? "B" : "A"}`;
    for (const badClientId of ["ceil_client_0123456789abcdef", tamperedClientId]) {
      const badClientGet = await jsonRequest(
        restarted.url,
        `/oauth/authorize?${new URLSearchParams(makeParams(badClientId, registeredUri))}`,
      );
      assert.equal(badClientGet.status, 400);
      assert.equal(badClientGet.body.error, "invalid_client");

      const badClientPost = await jsonRequest(restarted.url, "/oauth/authorize", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          ...makeParams(badClientId, registeredUri),
          decision: "approve",
        }).toString(),
      });
      assert.equal(badClientPost.status, 400);
      assert.equal(badClientPost.body.error, "invalid_client");
    }

    // Legacy access tokens (ceil_v1_...) and refresh tokens (ceil_rt_...) issued to opaque legacy ceil_client_* IDs
    // remain 100% valid and rotatable with zero interruption.
    const legacyClientId = "ceil_client_0123456789abcdef";
    const legacyAccessPayloadB64 = Buffer.from(JSON.stringify({
      id: "ck_legacy0011223344",
      sub: "self-service",
      scope: "read-simulate",
      label: `OAuth: ${legacyClientId}`,
      vault: "0x5EBCF071905ac3b1dCa24Be91bB66a10AFdA8817",
      iat: Math.floor(Date.now() / 1000) - 60,
    }), "utf8").toString("base64url");
    const legacyAccessSig = createHmac("sha256", signingKey).update(legacyAccessPayloadB64).digest("base64url");
    const legacyAccessToken = `ceil_v1_${legacyAccessPayloadB64}.${legacyAccessSig}`;

    const legacyAccessCheck = await jsonRequest(restarted.url, "/v1/keys/me", {
      headers: { authorization: `Bearer ${legacyAccessToken}` },
    });
    assert.equal(legacyAccessCheck.status, 200);
    assert.equal(legacyAccessCheck.body.scope, "read-simulate");

    const legacyRefreshPayloadB64 = Buffer.from(JSON.stringify({
      id: "rt_legacy0011223344",
      client_id: legacyClientId,
      scope: "read-simulate",
      vault: "0x5EBCF071905ac3b1dCa24Be91bB66a10AFdA8817",
      exp: Math.floor(Date.now() / 1000) + 3600,
    }), "utf8").toString("base64url");
    const legacyRefreshSig = createHmac("sha256", signingKey).update(`ceil_rt_${legacyRefreshPayloadB64}`).digest("base64url");
    const legacyRefreshToken = `ceil_rt_${legacyRefreshPayloadB64}.${legacyRefreshSig}`;

    const legacyRefreshRes = await jsonRequest(restarted.url, "/oauth/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: legacyRefreshToken,
        client_id: legacyClientId,
      }).toString(),
    });
    assert.equal(legacyRefreshRes.status, 200);
    assert.match(String(legacyRefreshRes.body.access_token), /^ceil_v1_/);
    const rotatedCheck = await jsonRequest(restarted.url, "/mcp", {
      method: "POST",
      headers: {
        authorization: `Bearer ${String(legacyRefreshRes.body.access_token)}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    });
    assert.equal(rotatedCheck.status, 200);
    assert.equal(((rotatedCheck.body.result as { tools: unknown[] }).tools).length, 6);
  } finally {
    await restarted.close();
  }
});

/** ChainGateway over a stand-in for the mainnet vault: the chip says pay, then the USDT0 transfer reverts. */
function underfundedChainGateway(balanceCents: bigint, reason: string): ChainGateway {
  const status = async () => ({ balanceCents, timestamp: 0n, countersCurrent: false, spentCents: 0n, spentNewCents: 0n });
  const ceiling = {
    vault: { pay: async () => { throw new Error(reason); } },
    readCertificate: async () => ({ limits: {} }),
    status,
    close: () => undefined,
  };
  return Reflect.construct(ChainGateway, [ceiling, { chainId: 196, vault: ALLOWLISTED_PAYEE }, false, null]) as ChainGateway;
}

test("chain mode names the vault balance when it is below a payment, over REST and MCP", async () => {
  const token = "chain-balance-master-token-123456";
  const expected = "vault balance $0.25 is below this $1.25 payment";
  const server = await startGatewayServer(underfundedChainGateway(25n, "USDT0 transfer failed"), { host: "127.0.0.1", port: 0, token });
  try {
    const minted = await jsonRequest(server.url, "/v1/keys", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    const payment = { payee: UNAPPROVED_PAYEE, amountCents: 125 };
    for (const bearer of [token, String(minted.body.key)]) {
      const headers = { authorization: `Bearer ${bearer}`, "content-type": "application/json" };
      for (const path of ["/v1/pay", "/v1/simulate-pay"]) {
        const res = await jsonRequest(server.url, path, { method: "POST", headers, body: JSON.stringify(payment) });
        assert.equal(res.status, 400, path);
        assert.deepEqual(res.body, {
          error: expected, code: "insufficient_vault_balance", mode: "chain", simulated: true, broadcast: false,
        });
      }
      const mcp = await jsonRequest(server.url, "/mcp", {
        method: "POST",
        headers,
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "ceiling_pay", arguments: payment } }),
      });
      const result = mcp.body.result as { isError: boolean; structuredContent: Record<string, unknown> };
      assert.equal(result.isError, true);
      assert.deepEqual(result.structuredContent, {
        ok: false, error: expected, code: "insufficient_vault_balance", mode: "chain", simulated: true, broadcast: false,
      });
    }
  } finally {
    await server.close();
  }
});

test("chain mode keeps 502 for a failed transfer the balance covers and for other reverts", async () => {
  for (const [balance, reason] of [[125n, "USDT0 transfer failed"], [25n, "execution reverted"]] as const) {
    const gateway = underfundedChainGateway(balance, reason);
    await assert.rejects(gateway.pay({ payee: UNAPPROVED_PAYEE, amountCents: 125 }), { status: 502, code: "chain_error", message: reason });
  }
});

test("the gateway's policy gate count is the one chip #3 compiles to", () => {
  const raw = JSON.parse(readFileSync(join(repoRoot, "deployments", "xlayer-mainnet.json"), "utf8")) as {
    certificate: { template: string }; netlistHashes: { policy: string };
  };
  const templates = JSON.parse(readFileSync(join(repoRoot, "deployments", "templates.json"), "utf8")) as
    { templates: { id: string; params: Parameters<typeof policyParams>[0] }[] };
  const live = templates.templates.find(item => item.id === raw.certificate.template);
  assert.ok(live);
  const { netlist } = compilePolicy(policyParams(live.params));
  assert.equal(keccak256(netlist), raw.netlistHashes.policy);
  assert.equal(POLICY_GATES, netlist.length / 7);
});
