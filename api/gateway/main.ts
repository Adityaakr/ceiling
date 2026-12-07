import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { ChainGateway } from "./chain.js";
import { scrubSecrets } from "./explain.js";
import { SandboxGateway } from "./sandbox.js";
import { startGatewayServer } from "./server.js";
import type { GatewayBackend, GatewayMode } from "./types.js";

export interface GatewayEnvConfig {
  mode: GatewayMode;
  host: string;
  port: number;
  token?: string;
  signingSecret?: string;
  keyRateLimitPerHour?: number;
  publicUrl?: string;
  configPath?: string;
  localLimitCents?: number | null;
}

export function resolveGatewayEnv(env: NodeJS.ProcessEnv = process.env): GatewayEnvConfig {
  const rawMode = env.CEILING_GATEWAY_MODE?.trim().toLowerCase();
  const configPath = env.CEILING_CONFIG?.trim() || env.CEILING_DEPLOYMENT?.trim() || undefined;
  let mode: GatewayMode;
  if (!rawMode) {
    mode = configPath ? "chain" : "sandbox";
  } else if (rawMode === "sandbox" || rawMode === "chain") {
    mode = rawMode;
  } else {
    throw new Error(`Invalid CEILING_GATEWAY_MODE "${rawMode}": expected "sandbox" or "chain"`);
  }

  const host = env.CEILING_GATEWAY_HOST?.trim() || "127.0.0.1";
  const rawPort = env.PORT?.trim() || env.CEILING_GATEWAY_PORT?.trim() || "8788";
  const port = Number(rawPort);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`Invalid port "${rawPort}"`);
  }

  const token = env.CEILING_GATEWAY_TOKEN?.trim() || undefined;
  const signingSecret = env.CEILING_KEY_SIGNING_SECRET?.trim() || undefined;
  const publicUrl = env.CEILING_GATEWAY_PUBLIC_URL?.trim() || undefined;

  let keyRateLimitPerHour: number | undefined;
  const rawRateLimit = env.CEILING_KEY_RATE_LIMIT_PER_HOUR?.trim();
  if (rawRateLimit !== undefined && rawRateLimit !== "") {
    const parsed = Number(rawRateLimit);
    if (!Number.isSafeInteger(parsed) || parsed < 0) {
      throw new Error(`Invalid CEILING_KEY_RATE_LIMIT_PER_HOUR "${rawRateLimit}"`);
    }
    keyRateLimitPerHour = parsed;
  }

  let localLimitCents: number | null | undefined;
  const rawLocalLimit = env.CEILING_GATEWAY_LOCAL_LIMIT_CENTS?.trim() ?? env.CEILING_LOCAL_LIMIT_CENTS?.trim();
  if (rawLocalLimit !== undefined && rawLocalLimit !== "") {
    const parsed = Number(rawLocalLimit);
    if (!Number.isSafeInteger(parsed) || parsed < 0) {
      throw new Error(`Invalid CEILING_GATEWAY_LOCAL_LIMIT_CENTS "${rawLocalLimit}"`);
    }
    localLimitCents = parsed;
  }

  return { mode, host, port, token, signingSecret, keyRateLimitPerHour, publicUrl, configPath, localLimitCents };
}

export async function createBackendFromEnv(config: GatewayEnvConfig): Promise<GatewayBackend> {
  if (config.mode === "chain") {
    return ChainGateway.connect({
      configPath: config.configPath,
      localLimitCents: config.localLimitCents,
    });
  }
  return new SandboxGateway({
    localLimitCents: config.localLimitCents ?? null,
  });
}

async function main(): Promise<void> {
  const envConfig = resolveGatewayEnv(process.env);
  const backend = await createBackendFromEnv(envConfig);
  const running = await startGatewayServer(backend, {
    host: envConfig.host,
    port: envConfig.port,
    token: envConfig.token,
    signingSecret: envConfig.signingSecret,
    keyRateLimitPerHour: envConfig.keyRateLimitPerHour,
    publicUrl: envConfig.publicUrl,
  });
  const health = await backend.health(Boolean(envConfig.token));
  console.log(JSON.stringify({
    event: "ceiling_gateway_started",
    url: running.url,
    host: running.host,
    port: running.port,
    mode: running.mode,
    chainId: health.chainId,
    vault: health.vault,
    authRequired: health.authRequired,
    endpoints: {
      health: "/health",
      openapi: "/openapi.json",
      llmsTxt: "/llms.txt",
      agentCard: "/.well-known/agent-card.json",
      mcpManifest: "/.well-known/mcp.json",
      mcp: "/mcp",
      rest: "/v1/*",
    },
  }));

  const shutdown = () => {
    void running.close().finally(() => process.exit(0));
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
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
    const message = scrubSecrets(error instanceof Error ? error.message : "Ceiling gateway failed to start");
    console.error(message);
    process.exit(1);
  });
}
