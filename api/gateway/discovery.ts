import { MCP_TOOLS } from "./mcp-http.js";
import type { GatewayHealth } from "./types.js";

export const MAINNET_FACTS = {
  chainId: 196,
  network: "X Layer Mainnet",
  rpc: "https://rpc.xlayer.tech",
  repo: "https://github.com/Adityaakr/ceiling",
  dashboard: "https://ceiling-cover.vercel.app",
  deweb: "https://3-2-499.tapekit.org/",
  dewebServerFile: "https://3-2-499-open.tapekit.org/index.html",
  tapeName: "3.2.499.tape",
  dewebSha256: "0x697ae37ef1d33e1c0d97b1921567ab178d3b55d5fe71b815cc15959eabdfc798",
  token: "0x779Ded0c9e1022225f8E0630b35a9b54bE713736",
  processor: "0x63954A885f8743098F84Ab85eda40592d7545239",
  processorIndex: 499,
  pricingChip: 1,
  claimsChip: 2,
  policyChip: 3,
  policyGates: 525,
  pool: "0xf4a82F379F3d1c84ce38f3dC6ED22fFa3C5f9746",
  factory: "0x60F33d540880BBb48d26de1bd845b62a4545CDeb",
  vaultImplementation: "0x510F63c0E7Fc04B77332E786b305900C53C8f59C",
  registry: "0xAC049dc7254fFE02036cB9C5c366307B5877022E",
  cover: "0x2F242d250329b7c98bE55bF1d8d40603cE44B7a1",
  claims: "0xBC1f52194c0A98c1b240c078B360d851fE547678",
  flags: "0x72b427D285a40068B9469a4D5f26e07B8140950f",
  vault: "0x5EBCF071905ac3b1dCa24Be91bB66a10AFdA8817",
  policyId: 1,
  certId: "0xfcc5d3a26cad2d0668bf2f1cff3f2329a0aa556d920dd18d313d0612b5207fdd",
  vaultCodehash: "0x8260d123948aa89dff28e7229e891e796d18234d98b588619eec6bf97a12509c",
} as const;

export interface DiscoveryContext {
  serverUrl: string;
  health: GatewayHealth;
}

export function buildGatewayLlmsTxt(ctx: DiscoveryContext): string {
  const { serverUrl, health } = ctx;
  const authNote = health.authRequired
    ? "Bearer token required (`Authorization: Bearer <CEILING_GATEWAY_TOKEN>`)"
    : "No authentication required (open instance)";

  return [
    "# Ceiling Agent HTTP Gateway",
    "",
    "> Discretionary cover and hardware-bounded USDT0 spending vaults for autonomous AI agents on X Layer (chain 196). Every payment is evaluated on-chain by a TapeOut NAND policy chip (525 NAND gates on mainnet) formally proven with Z3 SMT across all 2^54 inputs (P1-P7). Discretionary cover, not a regulated insurance contract.",
    "",
    "## Live Gateway Runtime",
    "",
    `- Base URL: ${serverUrl}`,
    `- Operating Mode: ${health.mode}`,
    `- Chain ID: ${health.chainId}`,
    `- Active Vault: ${health.vault}`,
    `- Protected Route Auth: ${authNote}`,
    "",
    "## Public Discovery Endpoints (No Auth)",
    "",
    `- [Health](${serverUrl}/health): Readiness, mode (\`chain\` | \`sandbox\`), chainId, and vault address.`,
    `- [OpenAPI 3.1 Schema](${serverUrl}/openapi.json): Full REST specification with ChatGPT Dots / OpenAI Actions operationIds.`,
    `- [Agent Card (A2A)](${serverUrl}/.well-known/agent-card.json): Machine-readable agent metadata, capabilities, skills, and mainnet proof coordinates.`,
    `- [MCP Manifest](${serverUrl}/.well-known/mcp.json): Streamable HTTP MCP transport metadata and JSON Schema definitions for all 6 tools.`,
    `- [llms.txt](${serverUrl}/llms.txt): This concise discovery manifest.`,
    "",
    "## Agent Integration Endpoints",
    "",
    `- Streamable HTTP MCP: \`POST ${serverUrl}/mcp\` (JSON-RPC 2.0: \`initialize\`, \`notifications/initialized\`, \`tools/list\`, \`tools/call\`)`,
    `- REST API: \`GET /v1/status\`, \`GET /v1/certificate\`, \`GET /v1/payments\`, \`POST /v1/simulate-pay\`, \`POST /v1/pay\`, \`POST /v1/quote-cover\`, \`POST /v1/buy-cover\``,
    `- MCP Tools: ${MCP_TOOLS.map(tool => `\`${tool.name}\``).join(", ")}`,
    "",
    "## Live X Layer Mainnet Ground Truth (Chain 196)",
    "",
    `- TapeOut Processor (#${MAINNET_FACTS.processorIndex}): \`${MAINNET_FACTS.processor}\` (Pricing #${MAINNET_FACTS.pricingChip}, Claims #${MAINNET_FACTS.claimsChip}, Ultra-Micro Policy #${MAINNET_FACTS.policyChip} / ${MAINNET_FACTS.policyGates} NAND)`,
    `- CoverPool: \`${MAINNET_FACTS.pool}\``,
    `- VaultFactory: \`${MAINNET_FACTS.factory}\` (vaultCodehash \`${MAINNET_FACTS.vaultCodehash}\`)`,
    `- CertificateRegistry: \`${MAINNET_FACTS.registry}\``,
    `- CoverDesk: \`${MAINNET_FACTS.cover}\``,
    `- FlagRegistry: \`${MAINNET_FACTS.flags}\``,
    `- ClaimsDesk: \`${MAINNET_FACTS.claims}\``,
    `- Insured Vault (policyId=${MAINNET_FACTS.policyId}): \`${MAINNET_FACTS.vault}\``,
    `- Registered Certificate ID (P1-P7): \`${MAINNET_FACTS.certId}\``,
    `- Dashboard (Vercel): ${MAINNET_FACTS.dashboard}`,
    `- DeWEB App (${MAINNET_FACTS.tapeName}): ${MAINNET_FACTS.deweb}`,
    `- Repository & Docs: ${MAINNET_FACTS.repo}`,
    "",
    "## Independent 15-Second Verification",
    "",
    "- Run `npm run verify:judge` (read-only, zero keys, zero funds) from the repository root to independently re-verify all 7 live mainnet proofs, including re-fetching the live Policy #3 netlist from X Layer RPC and re-proving P1-P7 in Z3.",
    "",
    "## Security Boundaries",
    "",
    "- Prompts and tool arguments cannot raise chip spending caps or gateway `localLimitCents`.",
    "- MCP tools never broadcast on X Layer mainnet; mainnet sends require the SDK with explicit confirmation guards.",
    "- Always inspect `ceiling_status` before paying, dry-run uncertain payments with `ceiling_simulate_pay`, and stop immediately on `Held` or `Refused` outcomes.",
    "",
  ].join("\n");
}

export function buildAgentCard(ctx: DiscoveryContext) {
  const { serverUrl, health } = ctx;
  return {
    name: "Ceiling Agent Gateway",
    description:
      "Hardware-bounded USDT0 spending vault and discretionary parametric cover gateway for autonomous AI agents on X Layer mainnet, backed by a formally verified 525-NAND TapeOut policy chip (P1-P7 across all 2^54 inputs).",
    url: serverUrl,
    version: health.version,
    provider: {
      organization: "Ceiling",
      url: MAINNET_FACTS.repo,
    },
    documentationUrl: `${MAINNET_FACTS.repo}/blob/main/AGENTS.md`,
    capabilities: {
      streaming: false,
      pushNotifications: false,
      stateTransitionHistory: true,
    },
    authentication: {
      schemes: health.authRequired ? ["Bearer"] : ["none"],
    },
    defaultInputModes: ["application/json", "text/plain"],
    defaultOutputModes: ["application/json", "text/plain"],
    interfaces: {
      mcp: `${serverUrl}/mcp`,
      openapi: `${serverUrl}/openapi.json`,
      llmsTxt: `${serverUrl}/llms.txt`,
      mcpManifest: `${serverUrl}/.well-known/mcp.json`,
      health: `${serverUrl}/health`,
    },
    runtime: {
      mode: health.mode,
      chainId: health.chainId,
      vault: health.vault,
      authRequired: health.authRequired,
    },
    skills: MCP_TOOLS.map(tool => ({
      id: tool.name,
      name: tool.name,
      description: tool.description,
      tags: ["ceiling", "xlayer", "usdt0", "tapeout", "policy-chip", "agent-cover"],
    })),
    verification: {
      network: MAINNET_FACTS.network,
      chainId: MAINNET_FACTS.chainId,
      rpc: MAINNET_FACTS.rpc,
      processor: MAINNET_FACTS.processor,
      processorIndex: MAINNET_FACTS.processorIndex,
      circuits: {
        pricing: MAINNET_FACTS.pricingChip,
        claims: MAINNET_FACTS.claimsChip,
        policy: MAINNET_FACTS.policyChip,
      },
      contracts: {
        token: MAINNET_FACTS.token,
        pool: MAINNET_FACTS.pool,
        factory: MAINNET_FACTS.factory,
        registry: MAINNET_FACTS.registry,
        cover: MAINNET_FACTS.cover,
        flags: MAINNET_FACTS.flags,
        claims: MAINNET_FACTS.claims,
      },
      vault: MAINNET_FACTS.vault,
      certId: MAINNET_FACTS.certId,
      vaultCodehash: MAINNET_FACTS.vaultCodehash,
      deweb: MAINNET_FACTS.deweb,
      tapeName: MAINNET_FACTS.tapeName,
      dewebSha256: MAINNET_FACTS.dewebSha256,
      dashboard: MAINNET_FACTS.dashboard,
      verifierCommand: "npm run verify:judge",
    },
    disclosures: {
      productType: "Discretionary parametric cover (not regulated insurance)",
      mcpMainnetBroadcast: false,
      triggerBStatus: "Fork-verified via time-warped Foundry tests (72h refund window + 2-of-3 review)",
    },
  };
}

export function buildMcpManifest(ctx: DiscoveryContext) {
  const { serverUrl, health } = ctx;
  return {
    name: "ceiling-agent-gateway",
    version: health.version,
    description:
      "Streamable HTTP MCP server for Ceiling hardware-bounded USDT0 vaults, TapeOut P1-P7 chip certificate verification, payment dry-runs, and parametric cover quotes.",
    homepage: MAINNET_FACTS.repo,
    transport: {
      type: "streamable-http",
      url: `${serverUrl}/mcp`,
      protocolVersions: ["2025-06-18", "2025-03-26", "2024-11-05"],
    },
    authentication: health.authRequired
      ? {
          type: "bearer",
          header: "Authorization",
          scheme: "Bearer",
          description: "Bearer token matching CEILING_GATEWAY_TOKEN.",
        }
      : {
          type: "none",
        },
    runtime: {
      mode: health.mode,
      chainId: health.chainId,
      vault: health.vault,
    },
    tools: MCP_TOOLS.map(tool => ({
      name: tool.name,
      description: tool.description,
      inputSchema: tool.inputSchema,
    })),
    discovery: {
      health: `${serverUrl}/health`,
      openapi: `${serverUrl}/openapi.json`,
      llmsTxt: `${serverUrl}/llms.txt`,
      agentCard: `${serverUrl}/.well-known/agent-card.json`,
    },
    safety: {
      mcpMainnetBroadcastAllowed: false,
      modelCanOverrideChipCaps: false,
      modelCanOverrideLocalLimit: false,
    },
  };
}
