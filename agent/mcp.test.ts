import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { mcpMayBroadcast, overLocalLimit } from "./mcp.js";
import { startFork, type ForkFixture } from "./fork-harness.js";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

test("the local limit ignores any model-supplied approval", () => {
  assert.equal(overLocalLimit(201, 200), true);
  assert.equal(overLocalLimit(200, 200), false);
  assert.equal(overLocalLimit(1, 0), true);
  assert.equal(mcpMayBroadcast(true), true);
  assert.equal(mcpMayBroadcast(false), false);
});

test("MCP pay over the local limit needs the human CLI", {
  skip: process.env.CEILING_FORK_TEST !== "1",
  timeout: 180_000,
}, async () => {
  let fixture: ForkFixture | undefined;
  let client: Client | undefined;
  let stderr = "";
  let cliText = "";
  try {
    fixture = await startFork();
    const env = childEnv({
      CEILING_CONFIG: fixture.configPath,
      CEILING_AGENT_KEY: fixture.agentKey,
      CEILING_FORK_SEND: "1",
    });
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: ["--import", "tsx", "agent/mcp.ts"],
      cwd: repoRoot,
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
    const payTool = listed.tools.find(tool => tool.name === "ceiling_pay");
    const buyTool = listed.tools.find(tool => tool.name === "ceiling_buy_cover");
    assert.equal(JSON.stringify(payTool?.inputSchema).includes("confirm"), false);
    assert.equal(JSON.stringify(buyTool?.inputSchema).includes("send"), false);

    const status = body(await client.callTool({ name: "ceiling_status", arguments: {} }));
    assert.equal(status.vault, fixture.config.vault);
    assert.equal(status.paymentCount, "0");

    const certificate = body(await client.callTool({ name: "ceiling_certificate", arguments: {} }));
    assert.equal(certificate.valid, true);

    const preview = body(await client.callTool({
      name: "ceiling_pay",
      arguments: { payee: fixture.payee, amountCents: 100, memo: "mcp", send: false },
    }));
    assert.equal((preview.payment as { outcome: string; sent: boolean }).outcome, "Paid");
    assert.equal((preview.payment as { sent: boolean }).sent, false);
    assert.equal(preview.pendingId, undefined);

    const paid = body(await client.callTool({
      name: "ceiling_pay",
      arguments: { payee: fixture.payee, amountCents: 100, memo: "mcp", send: true },
    }));
    assert.equal((paid.payment as { outcome: string; sent: boolean }).outcome, "Paid");
    assert.equal((paid.payment as { sent: boolean }).sent, true);

    const blocked = body(await client.callTool({
      name: "ceiling_pay",
      arguments: {
        payee: fixture.payee,
        amountCents: 300,
        memo: "over-limit",
        send: true,
        confirm: true,
      },
    }));
    assert.equal(blocked.ok, false);
    assert.match(String(blocked.pendingId), /^[0-9a-f]{32}$/);
    assert.equal(body(await client.callTool({ name: "ceiling_status", arguments: {} })).paymentCount, "1");
    assert.equal(JSON.stringify(blocked).includes(fixture.agentKey), false);

    const approved = await runCli(["approve", String(blocked.pendingId)], env);
    cliText = approved.stdout + approved.stderr;
    assert.equal(approved.code, 0, approved.stderr);
    const approval = JSON.parse(approved.stdout) as { approved: boolean; outcome: string };
    assert.equal(approval.approved, true);
    assert.equal(approval.outcome, "Paid");
    assert.equal(body(await client.callTool({ name: "ceiling_status", arguments: {} })).paymentCount, "2");

    const saturated = body(await client.callTool({
      name: "ceiling_pay",
      arguments: { payee: fixture.payee, amountCents: 70_000, memo: "saturate", send: true, confirm: true },
    }));
    const saturatedPayment = saturated.payment as { outcome: string; inputs: string; sent: boolean };
    assert.notEqual(saturatedPayment.outcome, "Paid");
    assert.equal(saturatedPayment.sent, false);
    assert.equal(BigInt(saturatedPayment.inputs) & 0xffffn, 65_535n);
    assert.equal(body(await client.callTool({ name: "ceiling_status", arguments: {} })).paymentCount, "2");

    const quote = body(await client.callTool({
      name: "ceiling_buy_cover",
      arguments: { limitCents: 1_000, send: true },
    }));
    assert.equal(quote.premiumCents, 50);
    assert.equal(quote.sent, undefined);
    const policies = body(await client.callTool({ name: "ceiling_status", arguments: {} })).policies;
    assert.equal(Array.isArray(policies) ? policies.length : -1, 0);
  } finally {
    const secret = fixture?.agentKey ?? "";
    const leaked = secret.length > 0 && (stderr.includes(secret) || cliText.includes(secret));
    await client?.close();
    await fixture?.cleanup();
    assert.equal(leaked, false);
  }
});

function childEnv(extra: Record<string, string>): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) if (value !== undefined) env[key] = value;
  return { ...env, ...extra };
}

function runCli(args: string[], env: Record<string, string>): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--import", "tsx", "agent/cli.ts", ...args], {
      cwd: repoRoot,
      env,
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", chunk => { stdout += String(chunk); });
    child.stderr.on("data", chunk => { stderr += String(chunk); });
    child.on("error", reject);
    child.on("close", code => resolve({ code: code ?? 1, stdout, stderr }));
  });
}

function body(result: unknown): Record<string, unknown> {
  if (!result || typeof result !== "object") throw new Error("Tool returned no JSON");
  const record = result as { content?: { type?: string; text?: string }[]; structuredContent?: unknown; isError?: boolean };
  if (record.structuredContent && typeof record.structuredContent === "object") {
    return record.structuredContent as Record<string, unknown>;
  }
  const text = record.content?.find(item => item.type === "text")?.text;
  if (!text) throw new Error("Tool returned no JSON");
  return JSON.parse(text) as Record<string, unknown>;
}
