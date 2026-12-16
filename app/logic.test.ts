import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { AbiCoder, getAddress, id, keccak256 as ethersKeccak } from "ethers";
import { compileClaims, compilePolicy, compilePricing, policyParams, pricingSpec, type Policy } from "../chips/index.js";
import {
  CALLS, CENT_BASE_UNITS, DEFAULT_GATEWAY_URL, assertCoverFits, formatShares, utilizationPct, EVENTS, TAPEOUT_COMMAND, assetsForShares, builtinTemplates, ceilingSentence,
  chainMessage, circuitMatches, decodeBytes, decodeCertificate, decodeCircuitInfo, decodePayment,
  encodeCall, eventMap, formatBaseUnits, formatCents, injectConfig, insuredBadge, keccak256,
  liveChipGates, maxCoverCents, oklinkAddress, oklinkTx, parseAddress, parseBytes32, parseId, parseLimits, parseTemplates, quoteCover,
  parseUsdt, pickProvider, policyFile, prepareConfig, quoteWithdrawal, reserveState, riskFlags, rulesInWords,
  selectorMap, simulateThreeChips, verifyCommand, type Eip1193,
} from "./src/logic.js";

const limits = (over: Partial<Policy> = {}): Policy => ({
  capTx: 2000, capTxNew: 500, capDay: 10000, capDayNew: 1000, holdAbove: 4000, hourStart: 0, hourEnd: 24, ...over,
});

test("limit validation matches policyParams", () => {
  const caps = [0, 1, 500, 65534];
  const hours = [0, 1, 23, 24];
  for (const capTx of caps) for (const capDay of caps) for (const hourStart of hours) for (const hourEnd of hours) {
    const fields = {
      capTx: String(capTx), capTxNew: String(capTx), capDay: String(capDay), capDayNew: String(capDay),
      holdAbove: String(capTx), hourStart: String(hourStart), hourEnd: String(hourEnd),
    };
    const numeric = {
      capTx, capTxNew: capTx, capDay, capDayNew: capDay, holdAbove: capTx, hourStart, hourEnd,
    };
    let expected: Policy | undefined;
    let expectedError: string | undefined;
    try { expected = policyParams(numeric); }
    catch (error) { expectedError = error instanceof Error ? error.message : "throw"; }
    if (expectedError) {
      assert.throws(() => parseLimits(fields), (error: Error) => error instanceof RangeError && error.message === expectedError);
    } else {
      assert.deepEqual(parseLimits(fields), expected);
    }
  }
  for (const [key, value] of [["capTx", "65535"], ["capDay", "-1"], ["holdAbove", "1.5"], ["capTxNew", ""], ["hourEnd", "25"], ["hourStart", "no"]] as const) {
    const fields = {capTx: "1", capTxNew: "1", capDay: "1", capDayNew: "1", holdAbove: "1", hourStart: "0", hourEnd: "24", [key]: value};
    assert.throws(() => parseLimits(fields), RangeError);
  }
  assert.throws(() => policyParams(limits({capTx: 65535})), /Invalid policy cap/);
  assert.throws(() => policyParams(limits({hourEnd: 25})), /Invalid hours/);
  assert.throws(() => policyParams(limits({hourStart: 10, hourEnd: 9})), /Invalid hours/);
});

test("ceiling sentence uses the daily caps", () => {
  assert.equal(ceilingSentence(limits()),
    "This agent can never pay out more than $100 a day, or more than $10 a day to payees you haven't approved");
  assert.equal(ceilingSentence(limits({capDay: 2000, capDayNew: 500})),
    "This agent can never pay out more than $20 a day, or more than $5 a day to payees you haven't approved");
  assert.equal(formatCents(109), "$1.09");
  assert.equal(formatCents(50), "$0.50");
  assert.equal(formatBaseUnits(1_090_000n), "$1.09");
  assert.equal(formatBaseUnits(200_000_000n), "$200.00");
});

test("builtin templates match the published premiums including micro-cap demo", () => {
  const [api, social, shopper, micro] = builtinTemplates;
  assert.deepEqual(riskFlags(api.params), {A: false, B: false});
  assert.deepEqual(riskFlags(social.params), {A: true, B: false});
  assert.deepEqual(riskFlags(shopper.params), {A: true, B: true});
  assert.deepEqual(riskFlags(micro.params), {A: true, B: false});
  assert.equal(pricingSpec(maxCoverCents(api.params), false, false), 109);
  assert.equal(pricingSpec(maxCoverCents(social.params), true, false), 81);
  assert.equal(pricingSpec(20_000, true, true), 312);
  assert.equal(pricingSpec(600, true, false), 50);
  assert.equal(maxCoverCents(api.params), 14_000);
  assert.equal(maxCoverCents(micro.params), 2_100);
  assert.match(rulesInWords(api.params).join(" "), /\$20/);
  assert.match(rulesInWords(shopper.params).join(" "), /No payment waits/);
  assert.equal(TAPEOUT_COMMAND, "npm run tapeout:mainnet -- --policy <file>");
  assert.deepEqual(policyParams(JSON.parse(policyFile(api.params))), api.params);

  // Verify the 3 staged presets through the real compiled Policy, Pricing, and Claims NAND chips
  const held = simulateThreeChips(micro.params, {
    amountCents: 500_000, spentCents: 0, spentNewCents: 0, approved: false, hour: 14, coverLimitCents: 600, flagged: false,
  });
  assert.equal(held.outcome, "Held");
  assert.equal(held.pay, false);
  assert.equal(held.hold, true);
  assert.equal(held.saturatedAmountCents, 65535);
  assert.equal(held.weeklyPremiumCents, 50);
  assert.equal(held.claimPayoutCents, 0);

  const refused = simulateThreeChips(micro.params, {
    amountCents: 220, spentCents: 0, spentNewCents: 0, approved: false, hour: 14, coverLimitCents: 600, flagged: false,
  });
  assert.equal(refused.outcome, "Refused");
  assert.equal(refused.pay, false);
  assert.equal(refused.hold, false);
  assert.equal(refused.claimPayoutCents, 0);

  const paidClaim = simulateThreeChips(micro.params, {
    amountCents: 200, spentCents: 0, spentNewCents: 0, approved: false, hour: 14, coverLimitCents: 600, flagged: true,
  });
  assert.equal(paidClaim.outcome, "Paid");
  assert.equal(paidClaim.pay, true);
  assert.equal(paidClaim.hold, false);
  assert.equal(paidClaim.weeklyPremiumCents, 50);
  assert.equal(paidClaim.claimPayoutCents, 100);
});

test("templates.json accepts the CE-05 object or a bare array", () => {
  const parsed = parseTemplates({templates: [{
    id: "custom", name: "Custom", blurb: "A tight chip",
    limits: {capTx: 10, capTxNew: 10, capDay: 10, capDayNew: 10, holdAbove: 10, hourStart: 0, hourEnd: 24},
  }]});
  assert.equal(parsed[0].summary, "A tight chip");
  assert.deepEqual(parseTemplates(builtinTemplates).map(item => item.id), ["api-buyer", "social-tipper", "shopper", "micro-cap"]);
  assert.throws(() => parseTemplates([{name: "Broken", params: {capTx: 1}}]), /capTxNew/);
});

test("config injection checksums addresses and embeds selectors", () => {
  const raw = {
    chainId: 196,
    token: "0x779ded0c9e1022225f8e0630b35a9b54be713736",
    processor: "0x0000000000000000000000000000000000000001",
    factory: "0x0000000000000000000000000000000000000002",
    registry: "0x0000000000000000000000000000000000000003",
    cover: "0x0000000000000000000000000000000000000004",
    claims: "0x0000000000000000000000000000000000000005",
    pool: "0x0000000000000000000000000000000000000006",
    readRpc: "http://127.0.0.1:18547",
    fork: true,
    fromBlock: 77763195,
    extra: "ignored",
  };
  const config = prepareConfig(raw, getAddress, signature => id(signature), parseTemplates(builtinTemplates));
  assert.equal(config.token, getAddress(raw.token));
  assert.equal(config.fork, true);
  assert.equal(config.readRpc, "http://127.0.0.1:18547/");
  assert.equal(config.gatewayUrl, DEFAULT_GATEWAY_URL);
  assert.equal(config.enableGatewayHealth, false);
  const customGw = prepareConfig({...raw, gatewayUrl: "https://gw.example.com/"}, getAddress, id, config.templates);
  assert.equal(customGw.gatewayUrl, "https://gw.example.com");
  assert.throws(() => prepareConfig({...raw, gatewayUrl: "http://example.com"}, getAddress, id, config.templates), /gateway URL/);
  assert.equal(BigInt(config.fromBlock ?? "0"), 77763195n);
  assert.equal(config.selectors.approve, "0x095ea7b3");
  assert.equal(config.selectors.transfer, "0xa9059cbb");
  assert.equal(config.selectors.balanceOf, "0x70a08231");
  assert.equal(config.selectors.allowance, "0xdd62ed3e");
  assert.equal(config.selectors.buy, "0xe83fd198");
  assert.equal(config.events.claim, id("Filed(uint256,uint256,uint256,bytes32)"));
  for (const [key, signature] of Object.entries(CALLS)) assert.equal(config.selectors[key], id(signature).slice(0, 10));
  for (const [key, signature] of Object.entries(EVENTS)) assert.equal(config.events[key], id(signature));
  assert.deepEqual(selectorMap(signature => id(signature)).create, id(CALLS.create).slice(0, 10));
  assert.equal(eventMap(signature => id(signature)).registered, id(EVENTS.registered));
  const page = injectConfig("const deployment = /*__CEILING_CONFIG__*/ null;", {...config, templates: [{...config.templates[0], summary: "<script>"}]});
  assert.equal(page.includes("/*__CEILING_CONFIG__*/"), false);
  assert.match(page, /\\u003cscript\\u003e/);
  assert.doesNotMatch(page, /<script>/);
  assert.throws(() => prepareConfig({...raw, chainId: 1}, getAddress, id, config.templates), /chain ID 196/);
  assert.throws(() => prepareConfig({...raw, pool: "0x0000000000000000000000000000000000000000"}, getAddress, id, config.templates), /Zero/);
  assert.throws(() => prepareConfig({...raw, readRpc: "http://example.com"}, getAddress, id, config.templates), /loopback/);
  assert.throws(() => prepareConfig({...raw, readRpc: "https://user:pass@rpc.xlayer.tech"}, getAddress, id, config.templates), /loopback/);
  assert.throws(() => injectConfig("no marker", config), /marker/);
});

test("selectors, calldata, and ABI decoders match ethers", () => {
  const coder = AbiCoder.defaultAbiCoder();
  const cert = coder.encode([
    "tuple(uint256,bytes32,bytes32,bytes32,tuple(uint16,uint16,uint16,uint16,uint16,uint8,uint8))",
  ], [[3n, "0x" + "11".repeat(32), "0x" + "22".repeat(32), "0x" + "33".repeat(32), [1500, 500, 2000, 500, 1000, 0, 24]]]);
  const decoded = decodeCertificate(cert);
  assert.equal(decoded.circuitId, 3n);
  assert.equal(decoded.limits.capDay, 2000);
  assert.equal(decoded.limits.hourEnd, 24);
  assert.equal(decoded.jsonHash, "0x" + "33".repeat(32));
  const payment = coder.encode(
    ["address", "uint64", "uint8", "bool", "uint256", "uint256", "bytes32"],
    ["0x00000000000000000000000000000000000000ab", 10n, 1, false, 5_000_000n, 0n, "0x" + "44".repeat(32)],
  );
  const row = decodePayment(payment);
  assert.equal(row.outcome, "Paid");
  assert.equal(row.approved, false);
  assert.equal(row.amount, 5_000_000n);
  assert.equal(row.payee, "0x00000000000000000000000000000000000000ab");
  const info = coder.encode(["uint32", "uint32", "uint32", "uint32"], [54, 2, 0, 525]);
  assert.deepEqual(decodeCircuitInfo(info), {nIn: 54, nOut: 2, nState: 0, gates: 525});
  const netlist = Uint8Array.from([0, 1, 2, 3, 4, 5, 6]);
  assert.deepEqual(decodeBytes(coder.encode(["bytes"], [netlist])), netlist);
  const chip = compilePolicy(builtinTemplates[0].params);
  assert.equal(circuitMatches(chip.netlist, chip.netlist, {nIn: 54, nOut: 2, nState: 0, gates: chip.netlist.length / 7}), true);
  assert.equal(circuitMatches(chip.netlist, netlist, {nIn: 54, nOut: 2, nState: 0, gates: 1}), false);
  const data = encodeCall(id(CALLS.buy).slice(0, 10), ["0x00000000000000000000000000000000000000ab", "0x" + "33".repeat(32), 14000n, 1_090_000n]);
  assert.equal(data.slice(0, 10), "0xe83fd198");
  assert.equal(data.length, 10 + 64 * 4);
  assert.equal(parseUsdt("140.00").cents, 14000n);
  assert.equal(parseUsdt("1.09").base, 109n * CENT_BASE_UNITS);
  assert.throws(() => parseUsdt("1.091"), /two decimal/);
  assert.throws(() => parseAddress("0x0000000000000000000000000000000000000000"), /valid/);
  assert.equal(parseBytes32("0x" + "ab".repeat(32)), "0x" + "ab".repeat(32));
  assert.equal(parseId("3"), 3n);
});

test("keccak256 matches ethers and withdrawal shares round down", () => {
  for (const text of ["", "abc", "ceiling"]) {
    assert.equal(keccak256(new TextEncoder().encode(text)), ethersKeccak(new TextEncoder().encode(text)));
  }
  const chip = compilePolicy(limits());
  assert.equal(keccak256(chip.netlist), ethersKeccak(chip.netlist));
  const totalAssets = 200_000_000n;
  const totalShares = 200_000_000n * 1_000_000_000_000n;
  const quote = quoteWithdrawal(1_000_000n, totalAssets, totalShares, totalAssets, totalShares);
  assert.equal(quote.assets <= 1_000_000n, true);
  assert.equal(quote.assets > 0n, true);
  assert.equal(assetsForShares(quote.shares, totalAssets, totalShares), quote.assets);
  assert.throws(() => quoteWithdrawal(1_000_000n, totalAssets, totalShares, 0n, totalShares), /not free/);
});

test("cover above free capital is rejected and utilization reads the real ratio", () => {
  const free = 104_000_000n;
  assertCoverFits(10_400n, free);
  assert.throws(() => assertCoverFits(10_401n, free), /Insufficient capital.*; you can buy up to \$104\.00\.$/);
  assert.throws(() => assertCoverFits(1n, 0n), /you can buy up to \$0\.00\.$/);
  // Cover is sold in whole cents, so the offer rounds down to one that fits.
  assert.throws(() => assertCoverFits(43n, 425_000n), /free \$0\.425; you can buy up to \$0\.42\.$/);
  assertCoverFits(42n, 425_000n);
  assert.equal(utilizationPct(146_000_000n, 250_000_000n), 58.4);
  assert.equal(utilizationPct(0n, 0n), 0);
  assert.equal(utilizationPct(250_000_000n, 250_000_000n), 100);
});

test("reserve state flips to Under-reserved the moment locked exceeds totalAssets", () => {
  const full = reserveState(250_000_000n, 250_000_000n);
  assert.equal(full.underReserved, false);
  assert.equal(full.status, "Full reserve");
  assert.equal(full.label, "Full reserve · 100.0% utilized");
  const over = reserveState(250_000_001n, 250_000_000n);
  assert.equal(over.underReserved, true);
  assert.equal(over.status, "Under-reserved");
  const real = reserveState(267_000_000n, 250_000_000n);
  assert.equal(real.pct, 106.8);
  assert.equal(real.pctText, "106.8%");
  assert.equal(real.label, "Under-reserved · 106.8% locked");
  const empty = reserveState(1n, 0n);
  assert.equal(empty.underReserved, true);
  assert.equal(empty.pctText, "n/a");
  assert.equal(reserveState(0n, 0n).underReserved, false);
});

test("live chip NAND counts compile from the certified template and match the mainnet netlists", async () => {
  const raw = JSON.parse(await readFile("deployments/xlayer-mainnet.json", "utf8"));
  const templates = parseTemplates(JSON.parse(await readFile("deployments/templates.json", "utf8")));
  const config = prepareConfig(raw, getAddress, signature => id(signature), templates);
  assert.equal(config.policyTemplate, raw.certificate.template);
  const gates = liveChipGates(config);
  const tpl = templates.find(item => item.id === raw.certificate.template);
  assert.ok(tpl);
  const policy = compilePolicy(policyParams(tpl.params));
  assert.equal(keccak256(policy.netlist), raw.netlistHashes.policy);
  assert.equal(keccak256(compilePricing().netlist), raw.netlistHashes.pricing);
  assert.equal(keccak256(compileClaims().netlist), raw.netlistHashes.claims);
  assert.equal(gates.policy, policy.netlist.length / 7);
  assert.equal(gates.pricing, compilePricing().netlist.length / 7);
  assert.equal(gates.claims, compileClaims().netlist.length / 7);
  assert.equal(liveChipGates({templates, policyTemplate: "no-such-template"}).policy, null);
});

/** Digits written next to "NAND" in source: a count typed by hand instead of read from a compiled chip. */
const HARDCODED_NAND = [/\b\d{2,}(?:\s|-|&nbsp;)*NAND\b/gi, /\bNAND(?:\s|:|=)+\d{2,}\b/gi, /\b\d{2,}-gate\b/gi];

function nandLiterals(text: string): string[] {
  return HARDCODED_NAND.flatMap(pattern => [...text.matchAll(pattern)].map(match => match[0]));
}

test("app source has no hardcoded NAND counts", async () => {
  assert.deepEqual(nandLiterals("the live 525-NAND chip, 370 NAND, NAND: 383, 539-gate"), ["525-NAND", "370 NAND", "NAND: 383", "539-gate"]);
  assert.deepEqual(nandLiterals("${gates} NAND gates, nIn 54"), []);
  const {readdir} = await import("node:fs/promises");
  const sources = ["app/index.html", "app/guide.html", "app/build.mjs",
    ...(await readdir("app/src")).filter(name => name.endsWith(".ts")).map(name => `app/src/${name}`)];
  for (const file of sources) {
    assert.deepEqual(nandLiterals(await readFile(file, "utf8")), [], `${file} hardcodes a NAND count; read it from the compiled chip`);
  }
});

test("pool shares format out of 18-decimal units", () => {
  assert.equal(formatShares(100_000_000n * 1_000_000_000_000n), "100");
  assert.equal(formatShares(1_234_567_890_000_000_000_000n), "1,234.5678");
  assert.equal(formatShares(1n), "<0.0001");
  assert.equal(formatShares(0n), "0");
});

test("wallet choice, chain prompt, badge, and OKLink links", () => {
  const okx = {request: async () => []};
  const ethereum = {request: async () => []};
  assert.equal(pickProvider({okxwallet: {ethereum: okx}, ethereum})?.provider, okx);
  assert.equal(pickProvider({okxwallet: okx, ethereum})?.name, "OKX Wallet");
  assert.equal(pickProvider({ethereum})?.name, "Browser wallet");
  assert.equal(pickProvider({}), null);
  assert.match(chainMessage(false), /X Layer \(chain 196\)/);
  assert.match(chainMessage(true), /fork/);
  const badge = insuredBadge("https://ceiling.example/app.html", "0x" + "ab".repeat(32));
  assert.equal(badge.html, `<a href="https://ceiling.example/app.html#/cert/${"0x" + "ab".repeat(32)}">Insured by Ceiling</a>`);
  assert.match(badge.markdown, /^\[Insured by Ceiling\]\(/);
  assert.equal(verifyCommand("0x" + "cd".repeat(32)), `npm run ceiling -- verify CERT.json --vault-codehash ${"0x" + "cd".repeat(32)}`);
  assert.equal(oklinkAddress("0x779Ded0c9e1022225f8E0630b35a9b54bE713736"),
    "https://www.oklink.com/x-layer/address/0x779ded0c9e1022225f8e0630b35a9b54be713736");
  assert.equal(oklinkTx("0xedeb3961714d9fbae5d6d01eeb1214fec51e4e82d955d35d4c5ff2bd62e33c1f"),
    "https://www.oklink.com/x-layer/tx/0xedeb3961714d9fbae5d6d01eeb1214fec51e4e82d955d35d4c5ff2bd62e33c1f");
  const unused: Eip1193 = ethereum;
  assert.equal(typeof unused.request, "function");
});

test("the landing and the insure slip quote what the pricing chip answers", () => {
  const limits = {capTx: 2000, capTxNew: 500, capDay: 2000, capDayNew: 500, holdAbove: 1000, hourStart: 0, hourEnd: 24};
  const quote = quoteCover(limits, maxCoverCents(limits));
  assert.equal(quote.cents, 109, "$20 a day is $140 of cover, and 1/128 of that");
  assert.equal(quote.output[0] | quote.output[1] << 8, 109);
  assert.equal(quoteCover({...limits, capTxNew: 1000, capDayNew: 1000}, 14_000).cents, 163);
  assert.equal(quoteCover({...limits, capDayNew: 1000, holdAbove: 65_534}, 14_000).cents, 217);
  assert.equal(quoteCover(limits, 100).cents, 50, "never below the minimum");
});

test("node app/build.mjs writes DeWEB single-file HTML and Vercel and Cloudflare static bundles", async () => {
  const dir = await mkdtemp(join(tmpdir(), "ceiling-build-"));
  const config = join(dir, "deployments.json");
  const output = join(dir, "ceiling.html");
  const vercel = join(dir, "dist-vercel");
  const cloudflare = join(dir, "dist-cloudflare");
  await writeFile(config, JSON.stringify({
    chainId: 196,
    token: "0x779ded0c9e1022225f8e0630b35a9b54be713736",
    processor: "0x0000000000000000000000000000000000000001",
    factory: "0x0000000000000000000000000000000000000002",
    registry: "0x0000000000000000000000000000000000000003",
    cover: "0x0000000000000000000000000000000000000004",
    claims: "0x0000000000000000000000000000000000000005",
    pool: "0x0000000000000000000000000000000000000006",
    fork: true,
    readRpc: "http://127.0.0.1:18547",
  }));
  const {spawn} = await import("node:child_process");
  const code = await new Promise<number>((resolve, reject) => {
    const child = spawn(process.execPath, ["app/build.mjs", config, output, "--vercel", vercel, "--cloudflare", cloudflare, "--site", "https://ceiling.example"], {stdio: "inherit"});
    child.on("error", reject);
    child.on("exit", status => resolve(status ?? 1));
  });
  assert.equal(code, 0);
  const page = await readFile(output, "utf8");
  assert.equal(page.includes("/*__CEILING_CONFIG__*/"), false);
  assert.equal(page.includes("/*__CEILING_BUNDLE__*/"), false);
  assert.equal(page.includes("<!--__CEILING_META__-->"), false);
  assert.match(page, /0x779Ded0c9e1022225f8E0630b35a9b54bE713736/);
  assert.match(page, /0x095ea7b3/);
  assert.match(page, /0xe83fd198/);
  assert.match(page, /Insurers can't read an LLM/);
  assert.match(page, /Micro-cap demo/);
  assert.match(page, /payees you haven't approved/);
  assert.match(page, /npm run tapeout:mainnet -- --policy <file>/);
  assert.match(page, /API buyer/);
  assert.doesNotMatch(page, /<script[^>]+src=/i);
  assert.doesNotMatch(page, /\beval\s*\(/);
  assert.doesNotMatch(page, /fonts\.googleapis|satoshi/i);
  assert.equal(Buffer.byteLength(page) <= 12 * 24_000, true, `DeWEB bundle too large: ${Buffer.byteLength(page)} bytes`);

  const vercelIndex = await readFile(join(vercel, "index.html"), "utf8");
  assert.match(vercelIndex, /property="og:title"/);
  assert.match(vercelIndex, /name="twitter:card"/);
  // Fonts are self-hosted: no third-party request, and every face the page names is in the bundle.
  assert.doesNotMatch(vercelIndex, /fonts\.(googleapis|gstatic)/);
  const faces = new Set([...vercelIndex.matchAll(/url\(\/fonts\/([\w-]+\.woff2)\)/g)].map(match => match[1]));
  assert.equal(faces.size, 2);
  for (const face of faces) assert.equal((await readFile(join(vercel, "fonts", face))).subarray(0, 4).toString(), "wOF2", face);
  assert.doesNotMatch(page, /@font-face/, "the DeWEB page has no fonts beside it");
  const vercelCfg = JSON.parse(await readFile(join(vercel, "vercel.json"), "utf8"));
  assert.equal(vercelCfg.cleanUrls, true);
  assert.ok(vercelCfg.headers.some((h: {source: string}) => h.source === "/llms.txt"));
  assert.ok(vercelCfg.headers.some((h: {source: string}) => h.source === "/.well-known/:path*"));
  assert.equal(vercelCfg.rewrites, undefined, "no catch-all rewrite: unknown paths must reach 404.html");
  assert.match(await readFile(join(vercel, "404.html"), "utf8"), /404: page not found/);
  assert.match(await readFile(join(vercel, "robots.txt"), "utf8"), /^User-agent: \*\nAllow: \/\n/);
  assert.match(vercelIndex, /property="og:image" content="https:\/\/[^"]+\/og-card\.png"/);
  assert.match(vercelIndex, /name="twitter:image" content="https:\/\/[^"]+\/og-card\.png"/);
  const ogPng = await readFile(join(vercel, "og-card.png"));
  assert.equal(ogPng.subarray(1, 4).toString(), "PNG");
  assert.deepEqual([ogPng.readUInt32BE(16), ogPng.readUInt32BE(20)], [1200, 630]);
  const ogSvg = await readFile(join(vercel, "og-card.svg"), "utf8");
  assert.match(ogSvg, /Insurers can't read an LLM/);
  const llms = await readFile(join(vercel, "llms.txt"), "utf8");
  // Every NAND count the build writes must be one the chips compile to.
  const ultraMicro = parseTemplates(JSON.parse(await readFile("deployments/templates.json", "utf8"))).find(item => item.id === "ultra-micro");
  assert.ok(ultraMicro);
  const compiled = new Set([compilePolicy(policyParams(ultraMicro.params)), compilePricing(), compileClaims()]
    .map(chip => String(chip.netlist.length / 7)));
  for (const [name, text] of [["index.html", vercelIndex], ["DeWEB page", page], ["og-card.svg", ogSvg], ["llms.txt", llms]]) {
    for (const literal of nandLiterals(text)) {
      assert.ok(compiled.has(literal.match(/\d+/)![0]), `${name} prints ${literal}, not a compiled count (${[...compiled].join(", ")})`);
    }
  }
  assert.match(llms, new RegExp(`Policy #3 \\(${compilePolicy(policyParams(ultraMicro.params)).netlist.length / 7} NAND`));
  assert.match(llms, /npm run verify:judge/);
  assert.match(llms, /3\.2\.499\.tape/);
  const agentCard = JSON.parse(await readFile(join(vercel, ".well-known", "agent-card.json"), "utf8"));
  assert.equal(agentCard.protocols.mcp.transport, "streamable-http");
  const mcpJson = JSON.parse(await readFile(join(vercel, ".well-known", "mcp.json"), "utf8"));
  assert.match(mcpJson.transport.url, /\/mcp$/);
  assert.equal(mcpJson.authentication.dashboardUrl, "https://ceiling.example/#/app/connect");
  assert.match(vercelIndex, /property="og:url" content="https:\/\/ceiling\.example\/"/);
  assert.match(vercelIndex, /href="\/guide\.html"/);
  assert.doesNotMatch(vercelIndex, /ceiling-cover\.vercel\.app\/guide\.html/);
  assert.match(page, /ceiling-cover\.vercel\.app\/guide\.html/, "the DeWEB page has no guide.html beside it");

  // Cloudflare: the same static files with _headers instead of vercel.json.
  assert.equal(await readFile(join(cloudflare, "index.html"), "utf8"), vercelIndex);
  await assert.rejects(readFile(join(cloudflare, "vercel.json")));
  const headers = await readFile(join(cloudflare, "_headers"), "utf8");
  assert.match(headers, /^\/llms\.txt\n  Content-Type: text\/plain; charset=utf-8\n  Access-Control-Allow-Origin: \*\n/m);
  assert.match(headers, /^\/\.well-known\/\*\n  Content-Type: application\/json; charset=utf-8\n/m);
  assert.match(headers, /^\/\*\n  X-Content-Type-Options: nosniff\n  X-Frame-Options: DENY\n/m);
  for (const file of ["404.html", "guide.html", "robots.txt", "llms.txt", "og-card.png", ".well-known/agent-card.json", ".well-known/mcp.json"]) {
    assert.deepEqual(await readFile(join(cloudflare, file)), await readFile(join(vercel, file)), file);
  }
  await rm(dir, {recursive: true});
});
