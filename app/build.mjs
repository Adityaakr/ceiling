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
  assertCleanPage(dewebPage, 160 * 1024);
  await writeFile(output, dewebPage);
  const bytes = Buffer.byteLength(dewebPage);
  console.log(`Wrote DeWEB bundle ${output} (${bytes} bytes)`);

  // Secondary: static Vercel-ready bundle with OpenGraph / Twitter meta tags
  if (vercelDir) {
    await mkdir(vercelDir, {recursive: true});
    const ogMeta = [
      '<meta property="og:type" content="website">',
      '<meta property="og:site_name" content="Ceiling">',
      '<meta property="og:title" content="Ceiling · Insurers can\'t read an LLM. They can read a chip.">',
      '<meta property="og:description" content="Formally verified TapeOut policy chips (2^54 inputs proven in browser) backed by full-reserve USDT0 cover on X Layer.">',
      '<meta property="og:image" content="/og-card.svg">',
      '<meta name="twitter:card" content="summary_large_image">',
      '<meta name="twitter:title" content="Ceiling · Provable Cover for AI Agents on X Layer">',
      '<meta name="twitter:description" content="Insurers can\'t read an LLM. They can read a chip. Live 3-chip simulator, in-browser SAT proof re-check (P1-P7), and full-reserve USDT0 cover.">',
      '<meta name="twitter:image" content="/og-card.svg">',
    ].join("\n");
    const vercelPage = logic.injectConfig(withBundle.replace("<!--__CEILING_META__-->", () => ogMeta), config);
    assertCleanPage(vercelPage, 170 * 1024);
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
  <rect width="1200" height="630" fill="#0c0f0e"/>
  <rect x="44" y="44" width="1112" height="542" rx="24" fill="#161b19" stroke="#3a4740" stroke-width="2"/>
  <path d="M96 138V110L122 92l26 18v28" fill="none" stroke="#d0fa72" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"/>
  <text x="166" y="132" fill="#eef3ea" font-family="system-ui, sans-serif" font-size="38" font-weight="750">Ceiling</text>
  <text x="96" y="218" fill="#d0fa72" font-family="ui-monospace, monospace" font-size="22" letter-spacing="3">TAPEOUT CHIPS × X LAYER MAINNET (CHAIN 196)</text>
  <text x="96" y="302" fill="#eef3ea" font-family="system-ui, sans-serif" font-size="58" font-weight="750">Insurers can't read an LLM.</text>
  <text x="96" y="372" fill="#d0fa72" font-family="system-ui, sans-serif" font-size="58" font-weight="750">They can read a chip.</text>
  <text x="96" y="444" fill="#9aa89d" font-family="system-ui, sans-serif" font-size="26">471-NAND policy chips formally proven across 2^54 inputs · Full-reserve USDT0 cover</text>
  <rect x="96" y="492" width="230" height="46" rx="10" fill="rgba(208,250,114,0.14)" stroke="#d0fa72"/>
  <text x="122" y="522" fill="#d0fa72" font-family="ui-monospace, monospace" font-size="20" font-weight="700">P1–P7 SAT PROVEN</text>
  <rect x="346" y="492" width="290" height="46" rx="10" fill="#121614" stroke="#3a4740"/>
  <text x="372" y="522" fill="#eef3ea" font-family="ui-monospace, monospace" font-size="20">locked ≤ totalAssets</text>
  <rect x="656" y="492" width="270" height="46" rx="10" fill="#121614" stroke="#3a4740"/>
  <text x="682" y="522" fill="#7dd3fc" font-family="ui-monospace, monospace" font-size="20">USDT0 · x402 · DeWEB</text>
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
