import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import esbuild from "esbuild";
import { getAddress, id } from "ethers";

const [configFile, output] = process.argv.slice(2);
if (!configFile || !output) throw new Error("Usage: node app/build.mjs deployment.json output.html");

const logic = await loadLogic();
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
const page = logic.injectConfig(html.replace("/*__CEILING_BUNDLE__*/", () => script), config);
if (page.includes("/*__CEILING_CONFIG__*/") || page.includes("/*__CEILING_BUNDLE__*/")) {
  throw new Error("Build left a placeholder in the page");
}
if (/<script[^>]+src=/i.test(page) || /url\s*\(\s*https?:/i.test(page)) {
  throw new Error("Page requests an external resource");
}
const bytes = Buffer.byteLength(page);
if (bytes > 300 * 1024) throw new Error(`Page is ${bytes} bytes, above the 300 KB budget`);
await writeFile(output, page);
console.log(`Wrote ${output} (${bytes} bytes)`);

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
  return import(pathToFileURL(file).href);
}
