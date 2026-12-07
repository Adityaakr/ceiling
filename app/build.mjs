import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import esbuild from "esbuild";
import { getAddress, id } from "ethers";

const args = process.argv.slice(2);
const positional = [];
let vercelDir = null;
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--vercel") {
    const next = args[i + 1];
    if (next && !next.startsWith("--")) {
      vercelDir = next;
      i++;
    } else {
      vercelDir = fileURLToPath(new URL("./dist-vercel", import.meta.url));
    }
  } else {
    positional.push(args[i]);
  }
}

const [configFile, output] = positional;
if (!configFile || !output) {
  throw new Error("Usage: node app/build.mjs deployment.json output.html [--vercel [distDir]]");
}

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

  const html = await readFile(new URL("./index.html", import.meta.url), "utf8");
  if (!html.includes("/*__CEILING_BUNDLE__*/")) throw new Error("Missing bundle marker");
  const withBundle = html.replace("/*__CEILING_BUNDLE__*/", () => script);

  // Primary: pure single-file DeWEB HTML
  const dewebPage = logic.injectConfig(withBundle.replace("<!--__CEILING_META__-->", ""), config);
  assertCleanPage(dewebPage, 220 * 1024);
  await writeFile(output, dewebPage);
  const bytes = Buffer.byteLength(dewebPage);
  console.log(`Wrote DeWEB bundle ${output} (${bytes} bytes)`);

  // Secondary: static Vercel-ready bundle with OpenGraph / Twitter meta tags and web fonts
  if (vercelDir) {
    await mkdir(vercelDir, {recursive: true});
    const ogMeta = [
      '<link rel="preconnect" href="https://fonts.googleapis.com">',
      '<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>',
      '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@400;500;600&family=Plus+Jakarta+Sans:wght@400;500;600;700;800&display=swap">',
      '<meta property="og:type" content="website">',
      '<meta property="og:site_name" content="Ceiling">',
      '<meta property="og:title" content="Ceiling — Provable spending cover for AI agents">',
      '<meta property="og:description" content="Insurers can\'t read an LLM. They can read a chip. Ceiling proves your agent\'s TapeOut policy chip across 2^54 inputs and backs it with full-reserve USDT0 on X Layer.">',
      '<meta property="og:image" content="/og-card.svg">',
      '<meta name="twitter:card" content="summary_large_image">',
      '<meta name="twitter:title" content="Ceiling — Provable spending cover for AI agents">',
      '<meta name="twitter:description" content="Formally verified TapeOut policy chips backed by full-reserve USDT0 cover on X Layer.">',
      '<meta name="twitter:image" content="/og-card.svg">',
    ].join("\n");
    const vercelConfig = {...config, enableGatewayHealth: true};
    const vercelPage = logic.injectConfig(withBundle.replace("<!--__CEILING_META__-->", () => ogMeta), vercelConfig);
    assertCleanPage(vercelPage, 230 * 1024);
    const vercelHtml = join(vercelDir, "index.html");
    const vercelJson = join(vercelDir, "vercel.json");
    const ogCard = join(vercelDir, "og-card.svg");
    await writeFile(vercelHtml, vercelPage);
    await writeFile(ogCard, buildOgSvg());
    await writeFile(vercelJson, JSON.stringify({
      cleanUrls: true,
      headers: [
        {
          source: "/(.*)",
          headers: [
            {key: "X-Content-Type-Options", value: "nosniff"},
            {key: "X-Frame-Options", value: "DENY"},
            {key: "Referrer-Policy", value: "strict-origin-when-cross-origin"},
          ],
        },
      ],
      rewrites: [
        {source: "/((?!og-card\\.svg$).*)", destination: "/index.html"},
      ],
    }, null, 2) + "\n");
    console.log(`Wrote Vercel bundle ${vercelDir} (${Buffer.byteLength(vercelPage)} bytes)`);
  }
} finally {
  await cleanup();
}

function assertCleanPage(page, maxBytes) {
  if (page.includes("/*__CEILING_CONFIG__*/") || page.includes("/*__CEILING_BUNDLE__*/") || page.includes("<!--__CEILING_META__-->")) {
    throw new Error("Build left a placeholder in the page");
  }
  if (/<script[^>]+src=/i.test(page) || /url\s*\(\s*https?:/i.test(page)) {
    throw new Error("Page requests an external resource");
  }
  const bytes = Buffer.byteLength(page);
  if (bytes > maxBytes) throw new Error(`Page is ${bytes} bytes, above the ${Math.round(maxBytes / 1024)} KB budget`);
}

function buildOgSvg() {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
  <rect width="1200" height="630" fill="#F6F8FB"/>
  <rect x="44" y="44" width="1112" height="542" rx="24" fill="#FFFFFF" stroke="#E2E8F0" stroke-width="2"/>
  <g transform="translate(96, 98)">
    <rect width="38" height="38" rx="10" fill="#0A0E17"/>
    <path d="M9 26V16l10-6 10 6v10" fill="none" stroke="#FFFFFF" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>
    <line x1="14" y1="26" x2="24" y2="26" stroke="#2563EB" stroke-width="2.6" stroke-linecap="round"/>
    <text x="52" y="28" fill="#0A0E17" font-family="system-ui, -apple-system, sans-serif" font-size="30" font-weight="700" letter-spacing="-0.8">Ceiling</text>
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
    <text x="0" y="0" fill="#64748B" font-family="system-ui, sans-serif" font-size="16" font-weight="500">Policy Silicon</text>
    <text x="0" y="34" fill="#0A0E17" font-family="ui-monospace, monospace" font-size="26" font-weight="700">471 NAND</text>
  </g>
  <g transform="translate(620, 476)">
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
