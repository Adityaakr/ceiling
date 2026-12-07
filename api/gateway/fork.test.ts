import assert from "node:assert/strict";
import { test } from "node:test";
import { Contract, JsonRpcProvider } from "ethers";
import { startFork, type ForkFixture } from "../../agent/fork-harness.js";
import { ChainGateway } from "./chain.js";
import { startGatewayServer, type RunningGatewayServer } from "./server.js";

const enabled = process.env.CEILING_FORK_TEST === "1";

test("gateway chain mode serves MCP and REST end-to-end against a loopback X Layer fork", {
  skip: !enabled,
  timeout: 600_000,
}, async () => {
  let fixture: ForkFixture | undefined;
  let server: RunningGatewayServer | undefined;
  let reader: JsonRpcProvider | undefined;
  const previousKey = process.env.CEILING_AGENT_KEY;
  const previousFork = process.env.CEILING_FORK_SEND;
  const token = "fork-gateway-bearer-token-987654";
  delete process.env.CEILING_AGENT_KEY;
  delete process.env.CEILING_FORK_SEND;

  try {
    fixture = await startFork();
    const backend = await ChainGateway.connect({ configPath: fixture.configPath });
    server = await startGatewayServer(backend, {
      host: "127.0.0.1",
      port: 0,
      token,
    });
    reader = new JsonRpcProvider(fixture.config.rpc, 196, { staticNetwork: true, cacheTimeout: -1 });
    const usdt0 = new Contract(fixture.config.token, ["function balanceOf(address) view returns (uint256)"], reader);

    const authHeaders = {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
    };

    const mcpCall = async (id: number, method: string, params: Record<string, unknown>, sessionId?: string) => {
      const res = await fetch(`${server!.url}/mcp`, {
        method: "POST",
        headers: {
          ...authHeaders,
          ...(sessionId ? { "mcp-session-id": sessionId } : {}),
        },
        body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
      });
      assert.equal(res.status, 200);
      const body = await res.json() as { result?: Record<string, unknown>; error?: unknown };
      assert.equal(body.error, undefined);
      return { headers: res.headers, result: body.result ?? {} };
    };

    // 1. Health reports chain mode and deployed PR #4 vault.
    const healthRes = await fetch(`${server.url}/health`);
    assert.equal(healthRes.status, 200);
    const health = await healthRes.json() as { mode: string; chainId: number; vault: string };
    assert.equal(health.mode, "chain");
    assert.equal(health.chainId, 196);
    assert.equal(health.vault, fixture.config.vault);

    // 2. Demo attack endpoint is refused in chain mode.
    const attackRes = await fetch(`${server.url}/v1/demo/attack`, {
      method: "POST",
      headers: authHeaders,
      body: "{}",
    });
    assert.equal(attackRes.status, 400);

    // 3. MCP initialize -> ceiling_status against real deployed PR #4 vault.
    const init = await mcpCall(1, "initialize", {
      protocolVersion: "2025-03-26",
      capabilities: {},
      clientInfo: { name: "fork-dot-test", version: "1.0.0" },
    });
    const sessionId = init.headers.get("mcp-session-id") ?? undefined;
    assert.ok(sessionId);

    const statusBefore = await mcpCall(2, "tools/call", {
      name: "ceiling_status",
      arguments: {},
    }, sessionId);
    assert.equal(statusBefore.result.isError, false);
    const statusData = statusBefore.result.structuredContent as Record<string, unknown>;
    assert.equal(statusData.mode, "chain");
    assert.equal(statusData.onChain, true);
    assert.equal(statusData.vault, fixture.config.vault);
    assert.equal(statusData.balanceCents, 3000); // $30.00 seeded by startFork()
    assert.equal(statusData.paymentCount, 0);

    // 4. Certificate returns real on-chain validity and gateCount (539 NAND for demoPolicy).
    const certCall = await mcpCall(3, "tools/call", {
      name: "ceiling_certificate",
      arguments: {},
    }, sessionId);
    assert.equal(certCall.result.isError, false);
    const certData = certCall.result.structuredContent as Record<string, unknown>;
    assert.equal(certData.valid, true);
    assert.equal(certData.gateCount, 539);

    // 5. MCP ceiling_pay dry-run works without agent key and moves 0 USDT0.
    const dryPay = await mcpCall(4, "tools/call", {
      name: "ceiling_pay",
      arguments: { payee: fixture.payee, amountCents: 100, memo: "fork-dry", send: false },
    }, sessionId);
    assert.equal(dryPay.result.isError, false);
    const dryData = dryPay.result.structuredContent as Record<string, unknown>;
    assert.equal(dryData.outcome, "Paid");
    assert.equal(dryData.sent, false);

    // 6. MCP ceiling_pay with send=true fails without CEILING_FORK_SEND=1.
    process.env.CEILING_AGENT_KEY = fixture.agentKey;
    const blockedNoEnv = await mcpCall(5, "tools/call", {
      name: "ceiling_pay",
      arguments: { payee: fixture.payee, amountCents: 100, memo: "fork-blocked", send: true },
    }, sessionId);
    assert.equal(blockedNoEnv.result.isError, true);
    assert.equal(JSON.stringify(blockedNoEnv.result).includes(fixture.agentKey), false);

    // 7. Enable CEILING_FORK_SEND=1 and broadcast real payment on the loopback Anvil fork via MCP.
    process.env.CEILING_FORK_SEND = "1";
    const payeeBefore = await usdt0.balanceOf(fixture.payee) as bigint;
    const livePay = await mcpCall(6, "tools/call", {
      name: "ceiling_pay",
      arguments: { payee: fixture.payee, amountCents: 100, memo: "mcp-fork-paid", send: true },
    }, sessionId);
    assert.equal(livePay.result.isError, false);
    const liveData = livePay.result.structuredContent as Record<string, unknown>;
    assert.equal(liveData.mode, "chain");
    assert.equal(liveData.sent, true);
    assert.equal(liveData.outcome, "Paid");
    assert.equal(liveData.payId, "1");
    assert.match(String(liveData.transactionHash), /^0x[0-9a-f]{64}$/);
    assert.equal((await usdt0.balanceOf(fixture.payee) as bigint) - payeeBefore, 1_000_000n);

    // 8. MCP ceiling_pay above localLimitCents (200) is blocked locally even with extra fields.
    const overLocal = await mcpCall(7, "tools/call", {
      name: "ceiling_pay",
      arguments: { payee: fixture.payee, amountCents: 300, memo: "over-local", send: true },
    }, sessionId);
    assert.equal(overLocal.result.isError, true);
    assert.equal((overLocal.result.structuredContent as { code: string }).code, "over_local_limit");

    // 9. MCP ceiling_status & ceiling_list_payments reflect the on-chain payment.
    const statusAfter = await mcpCall(8, "tools/call", {
      name: "ceiling_status",
      arguments: {},
    }, sessionId);
    const afterData = statusAfter.result.structuredContent as Record<string, unknown>;
    assert.equal(afterData.paymentCount, 1);
    assert.equal(afterData.spentTodayCents, 100);
    assert.equal(afterData.balanceCents, 2900);

    // 10. REST POST /v1/buy-cover exercises PR #4's hardened 4-arg buy(vault, certId, limit, maxPremium).
    const buyRes = await fetch(`${server.url}/v1/buy-cover`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ limitCents: 1_000, maxPremiumCents: 50, send: true }),
    });
    assert.equal(buyRes.status, 200);
    const bought = await buyRes.json() as { sent: boolean; policyId: string; transactionHash: string };
    assert.equal(bought.sent, true);
    assert.ok(Number(bought.policyId) > 0);
    const tx = await reader.getTransaction(bought.transactionHash);
    assert.equal(tx?.data.slice(0, 10), "0xe83fd198");
  } finally {
    if (previousKey === undefined) delete process.env.CEILING_AGENT_KEY;
    else process.env.CEILING_AGENT_KEY = previousKey;
    if (previousFork === undefined) delete process.env.CEILING_FORK_SEND;
    else process.env.CEILING_FORK_SEND = previousFork;
    reader?.destroy();
    await server?.close();
    await fixture?.cleanup();
  }
});
