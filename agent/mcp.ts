import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { JsonRpcProvider } from "ethers";
import { z } from "zod";
import { Ceiling, isPinnedAnvilFork, loadConfig, toJson } from "./client.js";
import { pendingDirectory, savePending } from "./pending.js";

/** The local limit is the deployment file. No tool argument can raise it. */
export function overLocalLimit(amountCents: number, localLimitCents: number): boolean {
  return amountCents > localLimitCents;
}

/** MCP broadcasts only on a pinned loopback fork. Mainnet payments use the SDK. */
export function mcpMayBroadcast(fork: boolean): boolean {
  return fork === true;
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
  const fork = await localFork(config.rpc, config.chainId);
  const pendingDir = pendingDirectory(configPath);
  const server = new McpServer({ name: "ceiling", version: "0.0.0" });

  server.registerTool("ceiling_status", {
    description: "Read this Ceiling vault: balance, today's spend, pool, and policies. The agent wallet holds gas only; USDT sits in the vault.",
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
    description: "Simulate a vault payment in USDT cents. Set send true to broadcast on a loopback fork when the amount is within localLimitCents. A larger amount returns a pending id and sends nothing. This server cannot broadcast on mainnet. The chip, not the prompt, bounds what you can spend.",
    inputSchema: {
      payee: z.string().describe("Payee address"),
      amountCents: z.number().int().positive().describe("Payment in whole USDT cents"),
      memo: z.string().optional().describe("UTF-8 memo, at most 31 bytes, or a 32-byte hex string"),
      send: z.boolean().optional().describe("Broadcast on a loopback fork when the amount is within the local limit"),
    },
  }, async ({ payee, amountCents, memo, send }) => {
    try {
      const simulated = await ceiling.vault.pay(payee, amountCents, memo ?? "");
      if (overLocalLimit(amountCents, limit)) {
        const pending = savePending(pendingDir, {
          payee: simulated.payee,
          amountCents,
          memo: memo ?? "",
          dryRunHash: simulated.dryRunHash,
          vault: config.vault,
          chainId: config.chainId,
        });
        return result({
          ok: false,
          pendingId: pending.id,
          localLimitCents: limit,
          payment: simulated,
        });
      }
      if (send !== true) return result({ ok: true, payment: simulated });
      if (!mcpMayBroadcast(fork)) {
        return result({
          ok: false,
          error: "MCP cannot broadcast on mainnet. Pay on mainnet through the SDK.",
        }, true);
      }
      const payment = await ceiling.vault.pay(payee, amountCents, memo ?? "", { send: true });
      return result({ ok: true, payment });
    } catch (error) {
      return result({ ok: false, error: publicError(error) }, true);
    }
  });

  server.registerTool("ceiling_buy_cover", {
    description: "Quote weekly cover for this vault in USDT cents. This tool does not buy cover. The owner buys it in the app or with the SDK.",
    inputSchema: {
      limitCents: z.number().int().positive().describe("Cover limit in whole USDT cents"),
    },
  }, async ({ limitCents }) => {
    try {
      return result(await ceiling.quoteCover(limitCents));
    } catch (error) {
      return result({ ok: false, error: publicError(error) }, true);
    }
  });

  process.stdin.on("end", () => ceiling.close());
  await server.connect(new StdioServerTransport());
}

async function localFork(rpc: string, chainId: number): Promise<boolean> {
  const provider = new JsonRpcProvider(rpc, chainId, { staticNetwork: true, cacheTimeout: -1 });
  try {
    return await isPinnedAnvilFork(provider, rpc);
  } finally {
    provider.destroy();
  }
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
