import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import esbuild from "esbuild";
import { getAddress, id } from "ethers";

const args = process.argv.slice(2);
const positional = [];
// Static web bundles: --vercel writes vercel.json, --cloudflare writes _headers for Workers static assets.
const hosts = [];
let siteFlag = null;
for (let i = 0; i < args.length; i++) {
  const host = args[i] === "--vercel" ? "vercel" : args[i] === "--cloudflare" ? "cloudflare" : null;
  if (host) {
    const next = args[i + 1];
    if (next && !next.startsWith("--")) {
      hosts.push({host, dir: next});
      i++;
    } else {
      hosts.push({host, dir: fileURLToPath(new URL(`./dist-${host}`, import.meta.url))});
    }
  } else if (args[i] === "--site") {
    siteFlag = args[++i];
    if (!siteFlag || !/^https:\/\/[^/\s]+$/.test(siteFlag.replace(/\/+$/, ""))) throw new Error("--site needs an https:// origin");
  } else {
    positional.push(args[i]);
  }
}

const [configFile, output] = positional;
if (!configFile || !output) {
  throw new Error("Usage: node app/build.mjs deployment.json output.html [--vercel [distDir]] [--cloudflare [distDir]] [--site https://origin]");
}

// Self-hosted in the static bundles only; the DeWEB page is a single file and falls back to system faces.
const FONTS = [
  ["Ceiling Sans", "ceiling-sans", ["400 600"], "font-stretch:100% 112%;"],
  ["Martian Mono", "martian-mono", ["400 600"]],
  // The workspace was drawn against these fixed steps, so in-between weights round to them.
  ["Plus Jakarta Sans", "plus-jakarta-sans", [400, 500, 600, 700, 800]],
  ["JetBrains Mono", "jetbrains-mono", [400, 500, 600]],
];

const {logic, cleanup} = await loadLogic();
try {
  const raw = JSON.parse(await readFile(configFile, "utf8"));
  const templates = await loadTemplates(logic);
  const config = logic.prepareConfig(raw, getAddress, signature => id(signature), templates);

  const bundled = await esbuild.build({
    entryPoints: [fileURLToPath(new URL("./src/main.ts", import.meta.url))],
    bundle: true,
    format: "iife",
    platform: "browser",
    target: "es2022",
    minify: true,
    legalComments: "none",
    write: false,
    banner: {js: "const deployment = /*__CEILING_CONFIG__*/ null;"},
  });
  const script = bundled.outputFiles[0].text.replaceAll("</", "<\\/");
  if (/\beval\s*\(|\bnew Function\s*\(/.test(script)) throw new Error("Bundle contains eval");

  let html = await readFile(new URL("./index.html", import.meta.url), "utf8");
  if (!html.includes("/*__CEILING_BUNDLE__*/")) throw new Error("Missing bundle marker");
  // The head styles cover the landing; the workspace styles follow its markup so they do not hold up first paint.
  for (const [block, css] of html.matchAll(/<style>([\s\S]*?)<\/style>/g)) {
    const minCss = await esbuild.transform(css, {loader: "css", minify: true});
    html = html.replace(block, () => `<style>${minCss.code.trim()}</style>`);
  }
  html = html.replace(/<!--(?!__CEILING_META__-->)[\s\S]*?-->/g, "").replace(/^\s+/gm, "");
  // Strip line breaks between structural tags while preserving spacing within inline text.
  html = html.replace(/>\r?\n(?=<\/?(?:article|aside|div|footer|header|li|main|nav|section|table|tbody|td|th|thead|tr|ol|ul|p|h[1-6]|svg|g|path|rect|circle|line|polyline|polygon)\b)/g, ">");
  const withBundle = html.replace("/*__CEILING_BUNDLE__*/", () => script);

  // Primary: pure single-file DeWEB HTML
  const dewebPage = logic.injectConfig(withBundle.replace("<!--__CEILING_META__-->", ""), config);
  // Twelve 24,000-byte DeWEB chunks (scripts/deweb.ts CHUNK_MAX), the same chunk count the old 270 KiB cap needed.
  assertCleanPage(dewebPage, 12 * 24_000);
  await mkdir(dirname(output), {recursive: true});
  await writeFile(output, dewebPage);
  const bytes = Buffer.byteLength(dewebPage);
  console.log(`Wrote DeWEB bundle ${output} (${bytes} bytes)`);

  // Secondary: static web bundles with OpenGraph / Twitter meta tags, web fonts, and AI discovery files
  for (const {host, dir} of hosts) {
    const site = (siteFlag ?? process.env.CEILING_SITE_URL ?? raw?.access?.vercel ?? "https://ceiling-cover.vercel.app").replace(/\/+$/, "");
    await writeStaticBundle({host, dir, site, raw, config, withBundle, logic});
  }
} finally {
  await cleanup();
}

async function writeStaticBundle({host, dir, site, raw, config, withBundle, logic}) {
  await mkdir(join(dir, ".well-known"), {recursive: true});
  const ogMeta = [
    // Only the landing faces are preloaded; the browser fetches the other two when the workspace opens.
    '<link rel="preload" href="/fonts/ceiling-sans.woff2" as="font" type="font/woff2" crossorigin>',
    '<link rel="preload" href="/fonts/martian-mono.woff2" as="font" type="font/woff2" crossorigin>',
    `<style>${FONTS.flatMap(([family, file, weights, extra = ""]) => weights.map(weight =>
      `@font-face{font-family:"${family}";src:url(/fonts/${file}.woff2) format("woff2");font-weight:${weight};${extra}font-display:swap}`)).join("")}</style>`,
    '<meta property="og:type" content="website">',
    '<meta property="og:site_name" content="Ceiling">',
    '<meta property="og:title" content="Ceiling — Provable spending cover for AI agents">',
    '<meta property="og:description" content="Insurers can\'t read an LLM. They can read a chip. Ceiling proves your agent\'s TapeOut policy chip across 2^54 inputs and backs it with full-reserve USDT0 on X Layer.">',
    `<meta property="og:url" content="${site}/">`,
    `<meta property="og:image" content="${site}/og-card.png">`,
    '<meta property="og:image:type" content="image/png">',
    '<meta property="og:image:width" content="1200">',
    '<meta property="og:image:height" content="630">',
    '<meta name="twitter:card" content="summary_large_image">',
    '<meta name="twitter:title" content="Ceiling — Provable spending cover for AI agents">',
    '<meta name="twitter:description" content="Formally verified TapeOut policy chips backed by full-reserve USDT0 cover on X Layer. Works inside ChatGPT Dots, Claude/Codex MCP, and OKX Onchain OS.">',
    `<meta name="twitter:image" content="${site}/og-card.png">`,
  ].join("\n");
  const siteConfig = {...config, enableGatewayHealth: true};
  // The DeWEB page links the hosted guide by absolute URL; the hosted bundle serves it from the same origin.
  const sitePage = logic.injectConfig(withBundle.replace("<!--__CEILING_META__-->", () => ogMeta), siteConfig)
    .replaceAll("https://ceiling-cover.vercel.app/guide.html", "/guide.html");
  assertCleanPage(sitePage, 300 * 1024);
  const siteHtml = join(dir, "index.html");
  const ogCard = join(dir, "og-card.svg");
  const llmsTxt = join(dir, "llms.txt");
  const agentCard = join(dir, ".well-known", "agent-card.json");
  const mcpManifest = join(dir, ".well-known", "mcp.json");
  await writeFile(siteHtml, sitePage);
  await mkdir(join(dir, "fonts"), {recursive: true});
  for (const name of [...FONTS.map(([, file]) => `${file}.woff2`), "OFL.txt"]) {
    await writeFile(join(dir, "fonts", name), await readFile(new URL(`./fonts/${name}`, import.meta.url)));
  }
  await writeFile(join(dir, "guide.html"), await readFile(new URL("./guide.html", import.meta.url)));
  await writeFile(ogCard, buildOgSvg(logic.liveChipGates(config)));
  // 1200x630 PNG rendered from buildOgSvg(): social crawlers do not accept SVG previews.
  await writeFile(join(dir, "og-card.png"), await readFile(new URL("./og-card.png", import.meta.url)));
  await writeFile(llmsTxt, buildLlmsTxt(raw, site, siteConfig, logic.liveChipGates(config)));
  await writeFile(join(dir, "robots.txt"), `User-agent: *\nAllow: /\n\n# Agent-readable overview: ${site}/llms.txt\n`);
  // Both hosts serve 404.html with status 404 for any path without a file; the app itself routes by #hash.
  await writeFile(join(dir, "404.html"), buildNotFoundPage());
  await writeFile(agentCard, JSON.stringify(buildAgentCard(raw, site, siteConfig), null, 2) + "\n");
  await writeFile(mcpManifest, JSON.stringify(buildMcpManifest(site, siteConfig), null, 2) + "\n");
  if (host === "vercel") {
    await writeFile(join(dir, "vercel.json"), JSON.stringify({
      cleanUrls: true,
      headers: [
        {
          source: "/llms.txt",
          headers: [
            {key: "Content-Type", value: "text/plain; charset=utf-8"},
            {key: "Access-Control-Allow-Origin", value: "*"},
            {key: "Cache-Control", value: "public, max-age=300"},
          ],
        },
        {
          source: "/.well-known/:path*",
          headers: [
            {key: "Content-Type", value: "application/json; charset=utf-8"},
            {key: "Access-Control-Allow-Origin", value: "*"},
            {key: "Cache-Control", value: "public, max-age=300"},
          ],
        },
        {
          source: "/fonts/:path*",
          headers: [{key: "Cache-Control", value: "public, max-age=2592000"}],
        },
        {
          source: "/(.*)",
          headers: [
            {key: "X-Content-Type-Options", value: "nosniff"},
            {key: "X-Frame-Options", value: "DENY"},
            {key: "Referrer-Policy", value: "strict-origin-when-cross-origin"},
          ],
        },
      ],
    }, null, 2) + "\n");
  } else {
    await writeFile(join(dir, "_headers"), buildCloudflareHeaders());
  }
  console.log(`Wrote ${host} bundle ${dir} (${Buffer.byteLength(sitePage)} bytes + llms.txt + .well-known/{agent-card,mcp}.json)`);
}

// Workers static assets read _headers with the Pages syntax; it mirrors the vercel.json headers.
function buildCloudflareHeaders() {
  return [
    "/llms.txt",
    "  Content-Type: text/plain; charset=utf-8",
    "  Access-Control-Allow-Origin: *",
    "  Cache-Control: public, max-age=300",
    "",
    "/.well-known/*",
    "  Content-Type: application/json; charset=utf-8",
    "  Access-Control-Allow-Origin: *",
    "  Cache-Control: public, max-age=300",
    "",
    "/fonts/*",
    "  Cache-Control: public, max-age=2592000",
    "",
    "/og-card.png",
    "  Cache-Control: public, max-age=86400",
    "",
    "/*",
    "  X-Content-Type-Options: nosniff",
    "  X-Frame-Options: DENY",
    "  Referrer-Policy: strict-origin-when-cross-origin",
    "",
  ].join("\n");
}

function assertCleanPage(page, maxBytes) {
  if (page.includes("/*__CEILING_CONFIG__*/") || page.includes("/*__CEILING_BUNDLE__*/") || page.includes("<!--__CEILING_META__-->")) {
    throw new Error("Build left a placeholder in the page");
  }
  if (/<script[^>]+src=/i.test(page) || /url\s*\(\s*https?:/i.test(page)) {
    throw new Error("Page requests an external resource");
  }
  const bytes = Buffer.byteLength(page);
  if (bytes > maxBytes) throw new Error(`Page is ${bytes} bytes, above the ${maxBytes} byte budget`);
}

function buildLlmsTxt(raw, site, config, gates) {
  const repo = raw?.access?.repo ?? "https://github.com/Adityaakr/ceiling";
  const gw = config.gatewayUrl ?? "https://gateway-production-26d85310.up.railway.app";
  const dewebUrl = config.dewebUrl ?? raw?.deweb?.gatewayUrl ?? "https://3-2-499.tapekit.org/";
  const dewebName = config.dewebName ?? raw?.deweb?.name ?? "3.2.499.tape";
  const dewebSha = config.dewebSha256 ?? raw?.deweb?.sha256 ?? "0x697ae37ef1d33e1c0d97b1921567ab178d3b55d5fe71b815cc15959eabdfc798";
  const procIdx = config.processorIndex ?? "499";
  const vault = config.defaultVault ?? "0x5EBCF071905ac3b1dCa24Be91bB66a10AFdA8817";
  const certId = config.defaultCertId ?? "0xfcc5d3a26cad2d0668bf2f1cff3f2329a0aa556d920dd18d313d0612b5207fdd";
  const flags = config.flags ?? "0x72b427D285a40068B9469a4D5f26e07B8140950f";
  const payments = Array.isArray(raw?.liveDemo?.payments) ? raw.liveDemo.payments : [];
  const heldTx = payments[0]?.tx ?? "0xedeb3961714d9fbae5d6d01eeb1214fec51e4e82d955d35d4c5ff2bd62e33c1f";
  const refusedTx = payments[1]?.tx ?? "0xd539f53f95c002e50b9997b4845847b4e1a8b4dfbf8457fb8a6745d0606a9039";
  const paidTx = payments[2]?.tx ?? "0xbd06ba66b4d3bc6c14c9ae3dec51aba155c572df6151d1ee07be2a8c08559c6d";
  const settleTx = raw?.liveDemo?.claim?.settleTx ?? "0x5c4fd45b335b22d5fcb61a3c0687e97cd2077bfab3e2923b72b8cdee48b9d0f8";

  return [
    "# Ceiling — Provable Spending Cover for AI Agents",
    "",
    "> Insurers can't read an LLM. They can read a chip. Ceiling compiles an AI agent's spending policy into an immutable TapeOut NAND silicon circuit on X Layer (chain 196), formally proves worst-case daily spend across all 2^54 inputs (properties P1-P7), and backs it with full-reserve USDT0 cover (`locked() <= totalAssets()`).",
    "",
    "## Live Verification Endpoints",
    `- Web App & Landing: ${site}/`,
    `- 1-Click Live Mainnet Self-Audit (in browser): ${site}/#/app/audit`,
    `- Connect Agent Hub (ChatGPT Dots / Claude / OKX Onchain OS): ${site}/#/app/connect`,
    `- On-Chain TapeOut DeWEB Bundle (${dewebName}): ${dewebUrl}`,
    `- DeWEB Pinned SHA-256: ${dewebSha}`,
    `- Remote Streamable HTTP MCP Endpoint (ChatGPT Dots): ${gw}/mcp`,
    `- Self-Service API Key Minting (Public, zero-spend \`read-simulate\`): \`POST ${gw}/v1/keys\` (or 1-click at ${site}/#/app/connect)`,
    `- OpenAPI 3.1 Action Schema: ${gw}/openapi.json`,
    `- Gateway Health: ${gw}/health`,
    `- A2A Agent Card: ${site}/.well-known/agent-card.json`,
    `- MCP Discovery Manifest: ${site}/.well-known/mcp.json`,
    `- Source Repository: ${repo}`,
    `- Terminal 1-Command Judge Verifier: \`npm run verify:judge\``,
    "",
    "## Live X Layer Mainnet Deployment (Chain 196)",
    `- RPC: ${config.readRpc ?? "https://rpc.xlayer.tech"}`,
    `- USDT0 Token: ${config.token}`,
    `- TapeOut Processor (#${procIdx}): ${config.processor}`,
    `- TapeOut Chips: Pricing #${config.pricingChip ?? 1}, Claims #${config.claimsChip ?? 2}, Ultra-Micro Policy #${config.policyChip ?? 3} (${gates.policy ?? "?"} NAND, 54 in, 2 out, 0 state); pricing ${gates.pricing} NAND, claims ${gates.claims} NAND (compiled counts)`,
    `- CoverPool: ${config.pool}`,
    `- VaultFactory: ${config.factory}`,
    `- CertificateRegistry: ${config.registry}`,
    `- CoverDesk: ${config.cover}`,
    `- ClaimsDesk: ${config.claims}`,
    `- FlagRegistry (2-of-N): ${flags}`,
    `- Live Insured Vault: ${vault}`,
    `- Live Registered Certificate (P1-P7 proven): ${certId}`,
    "",
    "## Verified Live Mainnet Attack & Settlement Transactions (OKLink)",
    `- $5,000 Prompt Injection -> Held (0 USDT0 moved): https://www.oklink.com/x-layer/tx/${heldTx}`,
    `- $1.50 Over New-Payee Cap -> Refused (0 USDT0 moved): https://www.oklink.com/x-layer/tx/${refusedTx}`,
    `- $1.25 Flagged Scam -> Paid inside cap: https://www.oklink.com/x-layer/tx/${paidTx}`,
    `- Trigger A Claim Settlement (+$0.25 USDT0 returned to vault): https://www.oklink.com/x-layer/tx/${settleTx}`,
    "",
    "## Honest v1 Scope & Security Limits",
    "- Discretionary on-chain cover governed by published TapeOut chip and smart-contract rules, not regulated insurance.",
    "- Owner withdrawals, owner-released held payments, and allowlist edits (`setAllowed`) are explicitly outside cover.",
    "- Trigger A requires 2-of-N FlagRegistry confirmations after payment timestamp and within 7 days, subject to a $1.00 deductible.",
    "- 16-bit cent inputs saturate at 65,535 cents ($655.35) inside the vault before chip evaluation; amounts above `holdAbove` always resolve to Held.",
    "",
  ].join("\n");
}

function buildAgentCard(raw, site, config) {
  const gw = config.gatewayUrl ?? "https://gateway-production-26d85310.up.railway.app";
  return {
    name: "Ceiling — Provable Spending Cover for AI Agents",
    description: "Formally verified TapeOut NAND policy chips on X Layer (chain 196) backed by full-reserve USDT0 cover. Compatible with ChatGPT Dots, Claude/Codex MCP, OKX Onchain OS, and OpenAPI 3.1 / x402.",
    url: site,
    version: "1.0.0",
    provider: {
      organization: "Ceiling Protocol",
      url: raw?.access?.repo ?? "https://github.com/Adityaakr/ceiling",
    },
    documentationUrl: `${site}/llms.txt`,
    capabilities: {
      streaming: false,
      pushNotifications: false,
      stateTransitionHistory: true,
    },
    protocols: {
      mcp: {
        transport: "streamable-http",
        endpoint: `${gw}/mcp`,
        discovery: `${site}/.well-known/mcp.json`,
        selfServiceKeyEndpoint: `${gw}/v1/keys`,
        selfServiceKeyScope: "read-simulate",
      },
      openapi: {
        version: "3.1.0",
        url: `${gw}/openapi.json`,
      },
      health: `${gw}/health`,
    },
    skills: [
      {
        id: "ceiling_status",
        name: "Inspect Insured Vault & Silicon Ceiling",
        description: "Reads live X Layer USDT0 balance, remaining daily & new-payee caps, hold threshold, and active 7-day cover status.",
      },
      {
        id: "ceiling_pay",
        name: "Execute Hardware-Bounded Agent Payment",
        description: "Evaluates the immutable TapeOut NAND policy chip on X Layer before moving USDT0; outputs Paid, Held (0 outflow), or Refused (0 outflow).",
      },
      {
        id: "ceiling_verify",
        name: "In-Browser P1-P7 SAT Proof & Mainnet Self-Audit",
        description: "Re-verifies all 7 safety properties across 2^54 inputs directly against live on-chain netlist bytes.",
        url: `${site}/#/app/audit`,
      },
    ],
    deployment: {
      network: "xlayer-mainnet",
      chainId: config.chainId,
      rpc: config.readRpc ?? "https://rpc.xlayer.tech",
      processor: config.processor,
      processorIndex: config.processorIndex ?? "499",
      chips: {
        pricing: config.pricingChip ?? 1,
        claims: config.claimsChip ?? 2,
        policy: config.policyChip ?? 3,
      },
      pool: config.pool,
      factory: config.factory,
      registry: config.registry,
      cover: config.cover,
      claims: config.claims,
      flags: config.flags ?? "0x72b427D285a40068B9469a4D5f26e07B8140950f",
      vault: config.defaultVault ?? "0x5EBCF071905ac3b1dCa24Be91bB66a10AFdA8817",
      certificate: config.defaultCertId ?? "0xfcc5d3a26cad2d0668bf2f1cff3f2329a0aa556d920dd18d313d0612b5207fdd",
      deweb: {
        name: config.dewebName ?? "3.2.499.tape",
        url: config.dewebUrl ?? "https://3-2-499.tapekit.org/",
        sha256: config.dewebSha256 ?? "0x697ae37ef1d33e1c0d97b1921567ab178d3b55d5fe71b815cc15959eabdfc798",
      },
    },
  };
}

function buildMcpManifest(site, config) {
  const gw = config.gatewayUrl ?? "https://gateway-production-26d85310.up.railway.app";
  return {
    schemaVersion: "2025-03-26",
    name: "ceiling-agent-gateway",
    description: "Streamable HTTP MCP server for Ceiling insured agent vaults on X Layer (chain 196). Every payment is hardware-bounded by a formally proven TapeOut NAND policy chip.",
    transport: {
      type: "streamable-http",
      url: `${gw}/mcp`,
    },
    authentication: {
      type: "bearer",
      header: "Authorization",
      scheme: "Bearer",
      selfServiceEndpoint: `${gw}/v1/keys`,
      selfServiceScope: "read-simulate",
      dashboardUrl: `${site}/#/app/connect`,
    },
    openapi: `${gw}/openapi.json`,
    health: `${gw}/health`,
    chainId: config.chainId,
    vault: config.defaultVault ?? "0x5EBCF071905ac3b1dCa24Be91bB66a10AFdA8817",
    tools: [
      "ceiling_status",
      "ceiling_pay",
      "ceiling_simulate_pay",
      "ceiling_quote_cover",
    ],
  };
}

function buildNotFoundPage() {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Page not found · Ceiling</title>
<style>
body{margin:0;min-height:100vh;display:grid;place-items:center;background:#F6F8FB;color:#0A0E17;font:16px/1.6 system-ui,-apple-system,sans-serif}
main{max-width:30rem;padding:32px 24px;text-align:center}
h1{margin:0 0 8px;font-size:1.6rem;letter-spacing:-0.02em}
p{margin:0 0 20px;color:#475569}
a{display:inline-block;margin:4px;padding:10px 16px;border-radius:10px;background:#0A0E17;color:#FFF;text-decoration:none;font-weight:600}
a.alt{background:#FFF;color:#0A0E17;border:1px solid #CBD5E1}
</style>
</head>
<body>
<main>
<h1>404: page not found</h1>
<p>Ceiling has no page at this address. The app lives at the root and routes with <code>#/app</code>.</p>
<a href="/">Ceiling home</a><a class="alt" href="/#/app">Open the app</a>
</main>
</body>
</html>
`;
}

function buildOgSvg(gates) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
  <rect width="1200" height="630" fill="#F6F8FB"/>
  <rect x="44" y="44" width="1112" height="542" rx="24" fill="#FFFFFF" stroke="#E2E8F0" stroke-width="2"/>
  <g transform="translate(96, 98)">
    <g transform="scale(0.38)" fill="#0A0E17">
      <path d="M35 14.5H78.2C79.4 14.5 80.5 15.1 81.2 16L90 27.1H36.6C35.2 27.1 33.9 27.7 32.9 28.6L24.5 37C23.6 38 23.1 39.2 23.1 40.6V62.3C23.1 63.6 23.6 64.9 24.5 65.8L31.9 73.1C32.8 73.8 33.9 74.2 35.1 74.2H85.9L76.3 83.8C75.3 84.9 73.8 85.5 72.3 85.5H33.2C30.4 85.5 27.7 84.4 25.8 82.4L13.1 69.8C11.2 67.8 10.1 65.2 10.1 62.4V39.2C10.1 36.4 11.2 33.8 13.1 31.8L27.5 17.6C29.5 15.6 32.2 14.5 35 14.5Z"/>
      <path d="M33.1 34.5H90L81.5 43H25.3L33.1 34.5Z"/>
      <path d="M30.9 65.1C30.9 64.1 31.6 63.2 32.6 62.9L43.6 59.8V68.8H30.9V65.1Z"/>
      <path d="M46.1 59.4C46.1 58.3 46.8 57.4 47.8 57.1L59.7 53.3V68.8H46.1V59.4Z"/>
      <path d="M62.3 52.8C62.3 51.7 63 50.8 64 50.4L74.3 46.9C75.1 46.6 75.8 47.2 75.8 48V68.8H62.3V52.8Z"/>
    </g>
    <text x="50" y="28" fill="#0A0E17" font-family="system-ui, -apple-system, sans-serif" font-size="30" font-weight="700" letter-spacing="-0.8">Ceiling</text>
  </g>
  <rect x="876" y="102" width="228" height="36" rx="18" fill="#ECFDF5" stroke="#A7F3D0"/>
  <circle cx="898" cy="120" r="5" fill="#059669"/>
  <text x="912" y="126" fill="#065F46" font-family="ui-monospace, monospace" font-size="16" font-weight="600">P1–P7 SAT Proven</text>
  <text x="96" y="252" fill="#0A0E17" font-family="system-ui, -apple-system, sans-serif" font-size="56" font-weight="750" letter-spacing="-1.6">Provable spending cover</text>
  <text x="96" y="318" fill="#0A0E17" font-family="system-ui, -apple-system, sans-serif" font-size="56" font-weight="750" letter-spacing="-1.6">for AI agents.</text>
  <text x="96" y="388" fill="#475569" font-family="system-ui, -apple-system, sans-serif" font-size="25">Insurers can't read an LLM. They can read a TapeOut policy chip on X Layer.</text>
  <line x1="96" y1="444" x2="1104" y2="444" stroke="#E2E8F0" stroke-width="1.5"/>
  <g transform="translate(96, 476)">
    <text x="0" y="0" fill="#64748B" font-family="system-ui, sans-serif" font-size="16" font-weight="500">Input Space Checked</text>
    <text x="0" y="34" fill="#1D4ED8" font-family="ui-monospace, monospace" font-size="26" font-weight="700">2^54 states</text>
  </g>
  <g transform="translate(360, 476)">
    <text x="0" y="0" fill="#64748B" font-family="system-ui, sans-serif" font-size="16" font-weight="500">Policy Silicon (#499)</text>
    <text x="0" y="34" fill="#0A0E17" font-family="ui-monospace, monospace" font-size="26" font-weight="700">${gates.policy ?? "?"} NAND · Live</text>
  </g>
  <g transform="translate(660, 476)">
    <text x="0" y="0" fill="#64748B" font-family="system-ui, sans-serif" font-size="16" font-weight="500">Pool Reserve Invariant</text>
    <text x="0" y="34" fill="#059669" font-family="ui-monospace, monospace" font-size="26" font-weight="700">locked &lt;= totalAssets</text>
  </g>
</svg>\n`;
}

async function loadTemplates(module) {
  try {
    const text = await readFile(new URL("../deployments/templates.json", import.meta.url), "utf8");
    return module.parseTemplates(JSON.parse(text));
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
    return module.builtinTemplates;
  }
}

async function loadLogic() {
  const built = await esbuild.build({
    entryPoints: [fileURLToPath(new URL("./src/logic.ts", import.meta.url))],
    bundle: true,
    format: "esm",
    platform: "node",
    target: "es2022",
    write: false,
    legalComments: "none",
  });
  const dir = await mkdtemp(join(tmpdir(), "ceiling-app-"));
  const file = join(dir, "logic.mjs");
  await writeFile(file, built.outputFiles[0].text);
  const logic = await import(pathToFileURL(file).href);
  return {logic, cleanup: () => rm(dir, {recursive: true, force: true})};
}
