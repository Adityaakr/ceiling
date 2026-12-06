import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { paymentNeedsConfirm } from "./mcp.js";
import { startFork, type ForkFixture } from "./fork-harness.js";

test("payments over the local limit need an explicit confirm", () => {
  assert.equal(paymentNeedsConfirm(201, 200, undefined), true);
  assert.equal(paymentNeedsConfirm(201, 200, false), true);
  assert.equal(paymentNeedsConfirm(201, 200, true), false);
  assert.equal(paymentNeedsConfirm(200, 200, undefined), false);
  assert.equal(paymentNeedsConfirm(1, 0, undefined), true);
});

test("MCP server lists four tools and pays on the fork", { skip: process.env.CEILING_FORK_TEST !== "1", timeout: 180_000 }, async () => {
  let fixture: ForkFixture | undefined;
  let client: Client | undefined;
  let stderr = "";
  try {
    fixture = await startFork();
    const env: Record<string, string> = {};
    for (const [key, value] of Object.entries(process.env)) if (value !== undefined) env[key] = value;
    env.CEILING_CONFIG = fixture.configPath;
    env.CEILING_AGENT_KEY = fixture.agentKey;
    env.CEILING_FORK_SEND = "1";
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: ["--import", "tsx", "agent/mcp.ts"],
      cwd: join(dirname(fileURLToPath(import.meta.url)), ".."),
      env,
      stderr: "pipe",
    });
    transport.stderr?.on("data", chunk => { stderr += String(chunk); });
    client = new Client({ name: "ceiling-mcp-test", version: "0.0.0" });
    await client.connect(transport);

    const listed = await client.listTools();
    assert.deepEqual(listed.tools.map(tool => tool.name).sort(), [
      "ceiling_buy_cover", "ceiling_certificate", "ceiling_pay", "ceiling_status",
    ]);

    const status = body(await client.callTool({ name: "ceiling_status", arguments: {} }));
    assert.equal(status.vault, fixture.config.vault);
    assert.equal(status.paymentCount, "0");

    const certificate = body(await client.callTool({ name: "ceiling_certificate", arguments: {} }));
    assert.equal(certificate.valid, true);
    assert.equal((certificate.limits as { capDay: number }).capDay, 2000);

    const preview = body(await client.callTool({
      name: "ceiling_pay",
      arguments: { payee: fixture.payee, amountCents: 100, memo: "mcp", send: false },
    }));
    assert.equal(preview.ok, true);
    assert.equal((preview.payment as { outcome: string; sent: boolean }).outcome, "Paid");
    assert.equal((preview.payment as { sent: boolean }).sent, false);

    const blocked = body(await client.callTool({
      name: "ceiling_pay",
      arguments: { payee: fixture.payee, amountCents: 500, memo: "over-limit", send: true },
    }));
    assert.equal(blocked.needsConfirm, true);
    assert.equal(blocked.ok, false);
    assert.equal(body(await client.callTool({ name: "ceiling_status", arguments: {} })).paymentCount, "0");

    const saturated = body(await client.callTool({
      name: "ceiling_pay",
      arguments: { payee: fixture.payee, amountCents: 70_000, memo: "saturate" },
    }));
    const saturatedPayment = saturated.payment as { outcome: string; inputs: string };
    assert.notEqual(saturatedPayment.outcome, "Paid");
    assert.equal(BigInt(saturatedPayment.inputs) & 0xffffn, 65_535n);

    const paid = body(await client.callTool({
      name: "ceiling_pay",
      arguments: { payee: fixture.payee, amountCents: 100, memo: "mcp", send: true },
    }));
    assert.equal(paid.ok, true);
    assert.equal((paid.payment as { outcome: string; sent: boolean }).outcome, "Paid");
    assert.equal((paid.payment as { sent: boolean }).sent, true);
    assert.equal(body(await client.callTool({ name: "ceiling_status", arguments: {} })).paymentCount, "1");

    const quote = body(await client.callTool({
      name: "ceiling_buy_cover",
      arguments: { limitCents: 1_000, send: false },
    }));
    assert.equal(quote.sent, false);
    assert.equal((quote.quote as { premiumCents: number }).premiumCents, 50);
  } finally {
    const leaked = fixture !== undefined && stderr.includes(fixture.agentKey);
    await client?.close();
    await fixture?.cleanup();
    assert.equal(leaked, false);
  }
});

function body(result: unknown): Record<string, unknown> {
  if (!result || typeof result !== "object") throw new Error("Tool returned no JSON");
  const record = result as { content?: { type?: string; text?: string }[]; structuredContent?: unknown };
  if (record.structuredContent && typeof record.structuredContent === "object") {
    return record.structuredContent as Record<string, unknown>;
  }
  const text = record.content?.find(item => item.type === "text")?.text;
  if (!text) throw new Error("Tool returned no JSON");
  return JSON.parse(text) as Record<string, unknown>;
}
