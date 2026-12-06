import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { Ceiling, loadConfig, toJson } from "./client.js";

/** A payment above the local limit is not broadcast unless confirm is exactly true. */
export function paymentNeedsConfirm(amountCents: number, localLimitCents: number, confirm: boolean | undefined): boolean {
  return amountCents > localLimitCents && confirm !== true;
}

function publicError(error: unknown): string {
  const message = error instanceof Error ? error.message : "Ceiling tool failed";
  const key = process.env.CEILING_AGENT_KEY;
  if (typeof key === "string" && key.length > 8) return message.split(key).join("[redacted]");
  return message;
}

function result(value: unknown, isError = false) {
  const structured = toJson(value) as Record<string, unknown>;
  return {
    content: [{ type: "text" as const, text: JSON.stringify(structured) }],
    structuredContent: structured,
    isError,
  };
}

async function main(): Promise<void> {
  const configPath = process.env.CEILING_CONFIG;
  if (!configPath) {
    console.error("Set CEILING_CONFIG to a deployment file");
    process.exit(1);
  }
  const config = loadConfig(configPath);
  const ceiling = await Ceiling.connect(config);
  const limit = config.localLimitCents ?? 0;
  const server = new McpServer({ name: "ceiling", version: "0.0.0" });

  server.registerTool("ceiling_status", {
    description: "Read this Ceiling vault: balance, today's spend, pool, and policies.",
  }, async () => {
    try {
      return result(await ceiling.status());
    } catch (error) {
      return result({ ok: false, error: publicError(error) }, true);
    }
  });

  server.registerTool("ceiling_certificate", {
    description: "Read the on-chain certificate and the chip limits for this vault.",
    inputSchema: { certId: z.string().optional() },
  }, async ({ certId }) => {
    try {
      return result(await ceiling.readCertificate(certId));
    } catch (error) {
      return result({ ok: false, error: publicError(error) }, true);
    }
  });

  server.registerTool("ceiling_pay", {
    description: "Simulate a vault payment in USDT cents. Set send true to broadcast. Amounts above localLimitCents also need confirm true. The chip, not the prompt, bounds what you can spend.",
    inputSchema: {
      payee: z.string().describe("Payee address"),
      amountCents: z.number().int().positive().describe("Payment in whole USDT cents"),
      memo: z.string().optional().describe("UTF-8 memo, at most 31 bytes, or a 32-byte hex string"),
      send: z.boolean().optional().describe("Broadcast the simulated payment"),
      confirm: z.boolean().optional().describe("Required when amountCents is above the local limit"),
    },
  }, async ({ payee, amountCents, memo, send, confirm }) => {
    try {
      const simulated = await ceiling.vault.pay(payee, amountCents, memo ?? "");
      if (paymentNeedsConfirm(amountCents, limit, confirm)) {
        return result({ ok: false, needsConfirm: true, localLimitCents: limit, payment: simulated });
      }
      if (send !== true) return result({ ok: true, needsConfirm: false, payment: simulated });
      const payment = await ceiling.vault.pay(payee, amountCents, memo ?? "", { send: true });
      return result({ ok: true, needsConfirm: false, payment });
    } catch (error) {
      return result({ ok: false, error: publicError(error) }, true);
    }
  });

  server.registerTool("ceiling_buy_cover", {
    description: "Quote cover for this vault. Set send true to buy it with the agent key. Premiums are whole USDT cents.",
    inputSchema: {
      limitCents: z.number().int().positive().describe("Cover limit in whole USDT cents"),
      send: z.boolean().optional().describe("Broadcast the purchase"),
    },
  }, async ({ limitCents, send }) => {
    try {
      return result(await ceiling.buyCover(limitCents, send === true ? { send: true } : undefined));
    } catch (error) {
      return result({ ok: false, error: publicError(error) }, true);
    }
  });

  process.stdin.on("end", () => ceiling.close());
  await server.connect(new StdioServerTransport());
}

function startedDirectly(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return import.meta.url === pathToFileURL(realpathSync(entry)).href;
  } catch {
    return false;
  }
}

if (startedDirectly()) {
  main().catch(error => {
    console.error(publicError(error));
    process.exit(1);
  });
}
