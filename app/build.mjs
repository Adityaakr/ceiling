import { readFile, writeFile } from "node:fs/promises";
import { getAddress, id } from "ethers";
import esbuild from "esbuild";

const tapesendHub = "0xe61A9C7213a6Aa616C246a2B569e555B417b25ee";

const [configFile, output] = process.argv.slice(2);
if (!configFile || !output) throw new Error("Usage: node app/build.mjs deployment.json output.html");

const raw = JSON.parse(await readFile(configFile, "utf8"));
const addresses = ["token", "processor", "factory", "registry", "cover", "claims", "pool"];
const config = Object.fromEntries(addresses.map(key => [key, getAddress(raw[key])]));
if (Object.values(config).some(address => /^0x0+$/.test(address))) throw new Error("Zero deployment address");
if (raw.chainId !== 196) throw new Error("Expected X Layer chain ID 196");
config.chainId = raw.chainId;
if (raw.readRpc) {
  const url = new URL(raw.readRpc);
  const local = url.protocol === "http:" && url.hostname === "127.0.0.1";
  if ((!local && url.protocol !== "https:") || url.username || url.password) {
    throw new Error("Expected a public HTTPS RPC or a loopback rehearsal RPC");
  }
  config.readRpc = url.href;
}
config.fork = raw.fork === true;

const signatures = {
  vault: "create(address,address,address,uint256)",
  valid: "isValid(bytes32)",
  certificate: "get(bytes32)",
  quote: "quote(bytes32,uint32)",
  approve: "approve(address,uint256)",
  allowance: "allowance(address,address)",
  transfer: "transfer(address,uint256)",
  buy: "buy(address,bytes32,uint32)",
  deposit: "deposit(uint256)",
  file: "file(uint256,uint256,uint8)",
  fileSealed: "file(uint256,uint256,uint8,bytes32)",
  settle: "settle(uint256)",
  assets: "totalAssets()",
  locked: "locked()",
  premiums: "premiumsEarned()",
  payouts: "claimsPaid()",
};
config.selectors = Object.fromEntries(Object.entries(signatures).map(([key, signature]) => [key, id(signature).slice(0, 10)]));
config.selectors.outboxCount = id("outboxCount(address)").slice(0, 10);
config.selectors.outboxPage = id("outboxPage(address,uint256,uint256)").slice(0, 10);
config.events = {
  vault: id("VaultCreated(address,address,address,uint256)"),
  policy: id("Bought(uint256,address,bytes32,uint32,uint256)"),
  claim: id("Filed(uint256,uint256,uint256,bytes32)"),
  sent: id("Sent(bytes32,address,bytes32,uint256,uint256,bytes)"),
};
const notices = raw.notices ?? {};
config.notices = {
  hub: getAddress(notices.hub ?? tapesendHub),
  container: notices.container ? getAddress(notices.container) : null,
  endpoint: typeof notices.endpoint === "string" ? notices.endpoint : null,
  mode: notices.mode === "json" ? "json" : "tapesend",
  label: typeof notices.label === "string" ? notices.label : null,
  items: Array.isArray(notices.items) ? notices.items : [],
};

const bundled = await esbuild.build({
  entryPoints: [new URL("./tapesend-entry.js", import.meta.url).pathname],
  bundle: true,
  format: "iife",
  platform: "browser",
  target: "es2022",
  write: false,
  minify: true,
  legalComments: "none",
});
const decoder = bundled.outputFiles[0].text.replaceAll("</", "<\\/");

const source = await readFile(new URL("index.html", import.meta.url), "utf8");
await writeFile(output, source
  .replace("/*__CEILING_CONFIG__*/ null", () => JSON.stringify(config).replaceAll("<", "\\u003c"))
  .replace("/*__CEILING_TAPESEND__*/", () => decoder));
