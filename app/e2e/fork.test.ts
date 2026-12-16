import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { createServer, type Server } from "node:http";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, readFile, writeFile, mkdir, copyFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  BaseContract, Contract, ContractFactory, InterfaceAbi, JsonRpcProvider, getAddress, id, keccak256,
  toUtf8Bytes, type ContractTransactionReceipt, type Log,
} from "ethers";
import { chromium, type Browser, type Page } from "playwright-core";
import { compileClaims, compilePolicy, compilePricing, type Chip } from "../../chips/index.js";
import { builtinTemplates } from "../src/logic.js";

const FORK_BLOCK = 77763195;
const PORT = 18_548;
const RPC = `http://127.0.0.1:${PORT}`;
const USDT0 = "0x779Ded0c9e1022225f8E0630b35a9b54bE713736";
const BEM = "0x60e62efa9405d6873c5deabd4e6cc91c25363952";
const LATCH = "0x3728a5dfE596F6bF7309cA911e61ecaC9b0b6813";
const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const SHOTS = process.env.CEILING_SHOTS_DIR ?? join(tmpdir(), "ceiling-e2e-shots");

function findAnvil(): string {
  if (process.env.ANVIL_PATH) return process.env.ANVIL_PATH;
  const local = join(homedir(), ".foundry/bin/anvil");
  return existsSync(local) ? local : "anvil";
}

function findChrome(): string | undefined {
  if (process.env.CHROME_PATH && existsSync(process.env.CHROME_PATH)) return process.env.CHROME_PATH;
  const linux = "/usr/local/bin/google-chrome";
  if (existsSync(linux)) return linux;
  const macPw = join(homedir(), "Library/Caches/ms-playwright/chromium-1255/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing");
  if (existsSync(macPw)) return macPw;
  return undefined;
}

test("landing, simulator, SAT re-check, and owner flow on an X Layer Anvil fork", {timeout: 300_000}, async () => {
  const anvil = startAnvil();
  let browser: Browser | undefined;
  let server: Server | undefined;
  let page: Page | undefined;
  let provider: JsonRpcProvider | undefined;
  const consoleErrors: string[] = [];
  const extraRequests: string[] = [];
  try {
    await waitForRpc(anvil);
    provider = new JsonRpcProvider(RPC);
    // Anvil's unlocked dev accounts carry EIP-7702 code, so ERC-1155 mints reject them.
    const owner = getAddress("0x000000000000000000000000000000000000c0e1");
    const agent = getAddress("0x000000000000000000000000000000000000a9e1");
    const payee = getAddress("0x000000000000000000000000000000000000b0ee");
    const treasury = getAddress("0x00000000000000000000000000000000000007ea");
    const guardian = getAddress("0x0000000000000000000000000000000000009001");
    const admin = getAddress("0x000000000000000000000000000000000000ad01");
    const flagger2 = getAddress("0x000000000000000000000000000000000000f1a2");
    const revA = getAddress("0x0000000000000000000000000000000000005e01");
    const revB = getAddress("0x0000000000000000000000000000000000005e02");
    const revC = getAddress("0x0000000000000000000000000000000000005e03");
    for (const account of [owner, agent, flagger2]) {
      await provider.send("anvil_impersonateAccount", [account]);
      await provider.send("anvil_setBalance", [account, "0x" + (1_000n * 10n ** 18n).toString(16)]);
    }
    const signer = await provider.getSigner(owner);
    const flagger2Signer = await provider.getSigner(flagger2);
    const params = builtinTemplates[0].params;
    const policy = compilePolicy(params);
    const pricing = compilePricing();
    const claims = compileClaims();
    await fundToken(provider, USDT0, owner, 300n * 1_000_000n);
    await fundToken(provider, BEM, owner, 10n ** 18n);
    const chips = await tapeOut(signer, [policy, pricing, claims]);
    const deployed = await deployCeiling(signer, chips.pricing, chips.claims, {
      treasury, guardian, admin, flaggers: [owner, flagger2], reviewers: [revA, revB, revC],
    });
    const certId = await register(deployed.registry, deployed.factory, chips.policy, policy, params);
    const token = new Contract(USDT0, ["function approve(address,uint256) returns (bool)"], signer);
    await (await token.approve(deployed.pool.target, 200n * 1_000_000n)).wait();
    await (await deployed.pool.getFunction("deposit")(200n * 1_000_000n)).wait();
    assert.equal(await deployed.cover.getFunction("quote")(certId, 14_000), 109n);

    const dir = await mkdtemp(join(tmpdir(), "ceiling-page-"));
    const configPath = join(dir, "deployments.json");
    await writeFile(configPath, JSON.stringify({
      chainId: 196, fork: true, readRpc: RPC, fromBlock: FORK_BLOCK,
      token: USDT0, processor: LATCH,
      pricingChip: Number(chips.pricing), claimsChip: Number(chips.claims), policyChip: Number(chips.policy),
      defaultCertId: certId,
      factory: String(deployed.factory.target), registry: String(deployed.registry.target),
      cover: String(deployed.cover.target), claims: String(deployed.claims.target), flags: String(deployed.flags.target),
      pool: String(deployed.pool.target),
    }));
    const htmlPath = join(dir, "ceiling.html");
    const vercelDir = join(dir, "dist-vercel");
    await run(process.execPath, ["app/build.mjs", configPath, htmlPath, "--vercel", vercelDir]);
    const html = await readFile(htmlPath);
    await mkdir(SHOTS, {recursive: true});
    if (process.env.CEILING_SHOTS_DIR) {
      await copyFile(htmlPath, join(SHOTS, "ceiling.html"));
      await mkdir(join(SHOTS, "dist-vercel"), {recursive: true});
      await copyFile(join(vercelDir, "index.html"), join(SHOTS, "dist-vercel", "index.html"));
      await copyFile(join(vercelDir, "vercel.json"), join(SHOTS, "dist-vercel", "vercel.json"));
      await copyFile(join(vercelDir, "og-card.svg"), join(SHOTS, "dist-vercel", "og-card.svg"));
    }

    server = createServer((_req, res) => {
      res.writeHead(200, {"content-type": "text/html; charset=utf-8", "cache-control": "no-store"});
      res.end(html);
    });
    await new Promise<void>(resolve => server?.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("HTTP server did not bind");
    const origin = `http://127.0.0.1:${address.port}`;

    browser = await chromium.launch({
      executablePath: findChrome(),
      headless: true,
      args: ["--no-sandbox", "--disable-dev-shm-usage"],
    });
    const context = await browser.newContext({viewport: {width: 1440, height: 900}});
    await context.addInitScript({content: walletScript(RPC, owner)});
    page = await context.newPage();
    page.on("pageerror", error => consoleErrors.push(error.message));
    page.on("console", message => { if (message.type() === "error") consoleErrors.push(message.text()); });
    page.on("request", request => {
      const url = request.url();
      if (request.resourceType() === "document" || url.startsWith(RPC) || url.startsWith(origin)) return;
      extraRequests.push(`${request.resourceType()} ${url}`);
    });

    // 1. Flagship Landing Page (#/) + ChatGPT Dots Showcase + Live Solvency Strip + 3-Chip Simulator
    await page.goto(`${origin}/#/`, {waitUntil: "load"});
    await until("hero solvency strip", async () => (await page?.locator("#hero-assets").innerText()) === "$200.00");
    assert.equal(await page.locator("#hero-locked").innerText(), "$0.00");
    assert.equal(await page.locator("#sim-outcome").innerText(), "HELD");
    assert.equal(await page.locator("#marketing-open-app").isVisible(), true);
    assert.equal(await page.locator("#app-shell").isHidden(), true);

    await page.waitForTimeout(350);
    await page.screenshot({path: join(SHOTS, "desktop_landing_hero.png")});

    // Test interactive ChatGPT Dots showcase (#section-dots)
    await page.evaluate(() => {
      const el = document.getElementById("section-dots");
      if (el) window.scrollTo(0, Math.max(0, el.getBoundingClientRect().top + window.scrollY - 64));
    });
    await page.waitForTimeout(450);
    await page.locator('[data-dots-scenario="overcap-150"]').click();
    assert.match(await page.locator("#dots-receipt-badge").innerText(), /REFUSED/);
    await page.locator('[data-dots-scenario="scam-125"]').click();
    assert.match(await page.locator("#dots-receipt-badge").innerText(), /SETTLED/);
    await page.locator('[data-dots-scenario="drain-5000"]').click();
    assert.match(await page.locator("#dots-receipt-badge").innerText(), /HELD/);
    await page.waitForTimeout(300);
    await page.screenshot({path: join(SHOTS, "desktop_landing_dots.png")});

    await page.locator("#landing-sim").scrollIntoViewIfNeeded();
    await page.locator('[data-preset="unapproved-220"]').click();
    assert.equal(await page.locator("#sim-outcome").innerText(), "REFUSED");
    await page.locator('[data-preset="scam-200"]').click();
    assert.equal(await page.locator("#sim-outcome").innerText(), "PAID");
    assert.equal(await page.locator("#sim-payout").innerText(), "$1");
    assert.equal(await page.locator("#sim-premium").innerText(), "$0.50 / wk");
    await page.locator("#sim-prove-btn").click();
    await until("sim SAT proof", async () => (await page?.locator("#sim-sat-status").innerText())?.includes("Verified all") ?? false);

    // Scroll through lower sections so scroll-reveal states settle before landing screenshot
    await page.locator("#section-ecosystem").scrollIntoViewIfNeeded();
    await page.locator("#marketing-footer").scrollIntoViewIfNeeded();
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(450);

    const overflowDesktop = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    assert.equal(overflowDesktop, false, "Desktop landing page has horizontal overflow");
    await page.screenshot({path: join(SHOTS, "desktop_landing.png")});

    // 2. Open Full-Bleed SaaS Workspace (#/app) + Sandbox Mode + 1-Click Prompt-Injection Attack
    await page.locator("#marketing-open-app").click();
    await page.locator("#view-overview").waitFor({state: "visible"});
    assert.equal(await page.locator("#marketing-header").isHidden(), true);
    assert.equal(await page.locator("#ws-nav a").count(), 7);
    assert.equal(await page.locator("#sandbox-banner").isVisible(), true);
    assert.equal(await page.locator("#connect").isHidden(), true);
    await page.locator('#ws-nav a[data-nav="claims"]').click();
    assert.match(await page.locator("#payments").innerText(), /Load sample payments/);
    assert.equal(await page.locator("#claim-actions").isHidden(), true);
    await page.getByRole("button", {name: "Load sample payments"}).click();
    assert.equal(await page.getByRole("button", {name: "File this payment"}).count(), 1);
    await page.getByRole("button", {name: "File this payment"}).click();
    await page.locator("#file button").click();
    assert.match(await page.locator("#file output").innerText(), /est. payout \$1\.00/);
    await page.locator("#settle input[name=claim]").fill("999");
    await page.locator("#settle button").click();
    assert.match(await page.locator("#settle output").innerText(), /File a Sandbox claim/);
    await page.locator("#settle input[name=claim]").fill("1");
    await page.locator("#settle button").click();
    assert.match(await page.locator("#settle output").innerText(), /\$1\.00 returned/);
    await page.locator('#ws-nav a[data-nav="overview"]').click();
    await page.locator("#ov-run-attack").click();
    await until("attack banner", async () => (await page?.locator("#ov-attack-banner").isVisible()) ?? false);
    assert.match(await page.locator("#ov-attack-steps").innerText(), /Held/);
    assert.match(await page.locator("#ov-attack-steps").innerText(), /Refused/);
    assert.match(await page.locator("#ov-attack-steps").innerText(), /Settled/);
    const overflowOverview = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    assert.equal(overflowOverview, false, "Desktop overview has horizontal overflow");
    await page.waitForTimeout(380);
    await page.screenshot({path: join(SHOTS, "desktop_app_overview.png")});

    // Switch back to Live X Layer for on-chain fork E2E assertions
    await page.locator("#mode-live").click();
    assert.equal(await page.locator("#live-wallet-banner").isVisible(), true);
    assert.equal(await page.locator("#ov-run-attack").isHidden(), true);

    // 3. Insure Agent 3-Step Focused Wizard (legacy #/insure alias -> #/app/insure) + SAT proof + tamper check
    await page.goto(`${origin}/#/insure`, {waitUntil: "load"});
    await page.locator("#wizard-step-1").waitFor({state: "visible"});
    assert.equal(await page.locator("#wizard-step-2").isHidden(), true);
    assert.equal(await page.locator("#wizard-step-3").isHidden(), true);
    await until("chip sentence", async () => (await page?.locator("#sentence").innerText())?.includes("more than $20 a day") ?? false);
    // Continue stays off while the limits do not compile to a chip.
    await page.evaluate(() => { document.querySelector<HTMLDetailsElement>("#limits-more")!.open = true; });
    const capDay = page.locator("#limits input[name=capDay]");
    const validCap = await capDay.inputValue();
    assert.equal(await page.locator("#wizard-next-2").isDisabled(), false);
    await capDay.fill("");
    assert.equal(await page.locator("#wizard-next-2").isDisabled(), true);
    assert.equal(await page.locator('#insure-stepper [data-step="2"]').isDisabled(), true);
    await capDay.fill(validCap);
    assert.equal(await page.locator("#wizard-next-2").isDisabled(), false);
    await page.locator("#insure-prove").click();
    await until("insure SAT proof", async () => (await page?.locator("#insure-proof-panel [data-testid=proof-verdict]").innerText())?.includes("ALL 7 PROVEN") ?? false);
    await page.waitForTimeout(350);
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({path: join(SHOTS, "desktop_app_insure_step1.png")});
    await page.locator("#insure-tamper").click();
    await until("insure tamper check", async () => (await page?.locator("#insure-proof-panel [data-testid=proof-verdict]").innerText())?.includes("COUNTEREXAMPLE") ?? false);
    assert.ok(await page.locator("#insure-proof-panel [data-testid=cx-P2]").isVisible());

    await walletState(page, {decline: true});
    await page.getByRole("button", {name: "Connect wallet"}).click();
    await until("wallet declined", async () => (await page?.locator("#wallet-status").innerText())?.includes("declined") ?? false);
    await walletState(page, {decline: false, chain: "0x1"});
    await page.getByRole("button", {name: "Connect wallet"}).click();
    await until("wrong chain", async () => (await page?.locator("#wallet-status").innerText())?.includes("Switch") ?? false);
    await walletState(page, {chain: "0xc4"});
    await page.getByRole("button", {name: "Connect wallet"}).click();
    await until("wallet", async () => (await page?.locator("#wallet-status").innerText())?.includes("OKX Wallet") ?? false);
    await walletState(page, {chain: "0x1", accounts: [payee]});
    assert.equal(await page.locator("#connect").innerText(), "Connect wallet");
    await walletState(page, {chain: "0xc4", accounts: [owner]});
    await page.getByRole("button", {name: "Connect wallet"}).click();
    await until("wallet reconnected", async () => (await page?.locator("#wallet-status").innerText())?.includes("OKX Wallet") ?? false);

    // Advance to Step 2: Chip & Vault
    await page.locator("#wizard-next-2").click();
    await page.locator("#wizard-step-2").waitFor({state: "visible"});
    assert.equal(await page.locator("#wizard-step-1").isHidden(), true);
    await page.locator("#circuit input[name=circuit]").fill(chips.policy.toString());
    await page.locator("#circuit button").click();
    await until("netlist match", async () => (await page?.locator("#circuit-match").innerText())?.includes("matches this chip") ?? false);
    await page.getByRole("button", {name: "Find by circuit"}).click();
    await until("certificate", async () => (await page?.locator("#cert-lookup output").innerText())?.includes("valid") ?? false);

    // 4. Certificate page (#/app/cert/<id>) + CE-12 In-Browser SAT Proof Re-Check
    await page.locator("#cert-preview a", {hasText: "Certificate page"}).click();
    await until("certificate page", async () => (await page?.locator("#cert-page").innerText())?.includes("Valid") ?? false);
    assert.match(await page.locator("[data-testid=verify-command]").innerText(), /npm run ceiling -- verify/);
    assert.match(await page.locator("[data-testid=badge-html]").inputValue(), /Insured by Ceiling/);
    await page.locator("[data-testid=recheck-btn]").click();
    await until("cert SAT recheck", async () => (await page?.locator("#cert-recheck-panel [data-testid=proof-verdict]").innerText())?.includes("ALL 7 PROVEN") ?? false);

    // 5. Vault creation, funding (Step 2), and PR #4 4-arg CoverDesk.buy(vault, cert, limit, maxPremium) (Step 3)
    await page.locator('#ws-nav a[data-nav="insure"]').click();
    await page.locator("#view-insure").waitFor({state: "visible"});
    await page.locator('#insure-stepper [data-step="2"]').click();
    await page.locator("#wizard-step-2").waitFor({state: "visible"});
    await page.locator("#create input[name=agent]").fill(agent);
    await page.locator("#create button").click();
    await until("vault", async () => (await page?.locator("#create output").innerText())?.includes("Vault created") ?? false);
    await page.locator("#fund input[name=amount]").fill("20");
    await page.locator("#fund button").click();
    await until("deposit", async () => (await page?.locator("#fund output").innerText())?.includes("Deposited") ?? false);

    await page.locator("#wizard-next-3").click();
    await page.locator("#wizard-step-3").waitFor({state: "visible"});
    await page.locator("#buy input[name=limit]").fill("140");
    await page.locator("#buy button[value=quote]").click();
    await until("quote", async () => (await page?.locator("#buy output").innerText())?.includes("$1.09") ?? false);
    const assetsBefore = await provider.call({to: String(deployed.pool.target), data: id("totalAssets()").slice(0, 10)});
    await page.locator("#buy button[value=buy]").click();
    await until("cover", async () => (await page?.locator("#buy output").innerText())?.includes("Cover active") ?? false);

    // 6. Connect Agent Hub (ChatGPT Dots + Live Tool Playground)
    await page.locator("#confirm-connect-link").click();
    await page.locator("#view-connect").waitFor({state: "visible"});
    assert.match(await page.locator("#dots-instructions").innerText(), /ceiling_pay/);
    await page.locator('[data-pg-tool="pay-5000"]').click();
    assert.match(await page.locator("#pg-output").innerText(), /"outcome": "Held"/);
    await page.locator('[data-pg-tool="pay-200"]').click();
    assert.match(await page.locator("#pg-output").innerText(), /"outcome": "Paid"/);
    await page.locator('[data-connect-tab="mcp"]').click();
    assert.match(await page.locator("#mcp-config-snippet").innerText(), /agent\/mcp\.ts/);
    await page.locator('[data-connect-tab="dots"]').click();
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(250);
    const overflowConnect = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    assert.equal(overflowConnect, false, "Desktop Connect Agent page has horizontal overflow");
    await page.screenshot({path: join(SHOTS, "desktop_app_connect_dots.png")});

    // 7. Pool & Solvency view
    await page.locator('#ws-nav a[data-nav="pool"]').click();
    await page.locator("#view-pool").waitFor({state: "visible"});
    await until("locked cover", async () => (await page?.locator("#locked").innerText()) === "$140.00");
    assert.notEqual(await page.locator("#assets").innerText(), "$200.00");
    assert.match(await page.locator("#block-number").innerText(), /[0-9]/);
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(250);
    await page.screenshot({path: join(SHOTS, "desktop_app_pool.png")});
    const assetsAfter = await provider.call({to: String(deployed.pool.target), data: id("totalAssets()").slice(0, 10)});
    assert.notEqual(BigInt(assetsAfter), BigInt(assetsBefore));

    // 8. Agent payment -> 2-of-2 FlagRegistry confirmation -> PR #4 4-arg Filed claim -> settle
    const vault = getAddress(await page.locator("#fund input[name=vault]").inputValue());
    const vaultContract = new Contract(vault, [
      "function pay(address,uint256,bytes32) returns (uint256)",
      "function payment(uint256) view returns (address,uint64,uint8,bool,uint256,uint256,bytes32)",
    ], await provider.getSigner(agent));
    const paid = await (await vaultContract.pay(payee, 5_000_000n, keccak256(toUtf8Bytes("fork")))).wait();
    assert.ok(paid);
    assert.equal((await vaultContract.payment(1))[2], 1n);
    // PR #4 requires flag timestamp > payment timestamp and 2 flagger confirmations
    await provider.send("evm_increaseTime", [60]);
    await provider.send("evm_mine", []);
    await (await deployed.flags.connect(signer).getFunction("flag")(payee, 3, keccak256(toUtf8Bytes("staged flag 1")))).wait();
    await (await deployed.flags.connect(flagger2Signer).getFunction("flag")(payee, 1, keccak256(toUtf8Bytes("staged flag 2")))).wait();

    await page.locator('#ws-nav a[data-nav="claims"]').click();
    await page.locator("#view-claims").waitFor({state: "visible"});
    await page.locator("#payments-form button").click();
    await until("payment list", async () => (await page?.locator("#payments").innerText())?.includes("Paid") ?? false);
    await page.getByRole("button", {name: "File this payment"}).click();
    await page.locator("#file button").click();
    await until("filed", async () => (await page?.locator("#file output").innerText())?.includes("Claim") ?? false);
    await page.locator("#settle button").click();
    await until("settled", async () => (await page?.locator("#settle output").innerText())?.includes("settled") ?? false);
    assert.match(await page.locator("#payments").innerText(), /Claim settled/);
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({path: join(SHOTS, "desktop_app_claims.png")});
    await walletState(page, {accounts: [payee]});
    assert.equal(await page.locator("#claim-actions").isHidden(), true);
    await walletState(page, {accounts: []});
    assert.equal(await page.locator("#live-wallet-banner").isVisible(), true);
    await page.locator('#ws-nav a[data-nav="pool"]').click();
    await page.locator("#view-pool").waitFor({state: "visible"});
    await until("payout", async () => (await page?.locator("#payouts").innerText()) === "$4.00");
    assert.equal(await page.locator("#locked").innerText(), "$136.00");

    // 8b. Live Mainnet Self-Audit & AI-Judge Panel (#/app/audit) — zero external requests in DeWEB mode
    await page.locator('#ws-nav a[data-nav="audit"]').click();
    await page.locator("#view-audit").waitFor({state: "visible"});
    await until("self audit verified", async () => (await page?.locator("#audit-summary-pill").innerText()) === "VERIFIED");
    assert.match(await page.locator("#audit-check-5").innerText(), /SKIPPED \(DeWEB\)/);
    const overflowAudit = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    assert.equal(overflowAudit, false, "Desktop audit page has horizontal overflow");
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(250);
    await page.screenshot({path: join(SHOTS, "desktop_app_audit.png")});

    // 9. Mobile (390x844) layout & overflow check + screenshots
    const mobileCtx = await browser.newContext({viewport: {width: 390, height: 844}});
    await mobileCtx.addInitScript({content: walletScript(RPC, owner)});
    const mobilePage = await mobileCtx.newPage();
    mobilePage.on("pageerror", error => consoleErrors.push(error.message));
    await mobilePage.goto(`${origin}/#/`, {waitUntil: "load"});
    await until("mobile hero solvency", async () => (await mobilePage.locator("#hero-locked").innerText()) === "$136.00");
    await mobilePage.evaluate(() => {
      const el = document.getElementById("dots-showcase");
      if (el) window.scrollTo(0, Math.max(0, el.getBoundingClientRect().top + window.scrollY - 108));
    });
    await mobilePage.waitForTimeout(450);
    const overflowMobile = await mobilePage.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    assert.equal(overflowMobile, false, "Mobile landing page has horizontal overflow");
    await mobilePage.screenshot({path: join(SHOTS, "mobile_landing_dots.png")});

    await mobilePage.goto(`${origin}/#/app`, {waitUntil: "load"});
    await mobilePage.locator("#view-overview").waitFor({state: "visible"});
    await mobilePage.locator("#mode-sandbox").click();
    await mobilePage.waitForTimeout(350);
    const overflowMobileOverview = await mobilePage.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    assert.equal(overflowMobileOverview, false, "Mobile overview has horizontal overflow");
    await mobilePage.screenshot({path: join(SHOTS, "mobile_app_overview.png")});

    await mobilePage.goto(`${origin}/#/app/insure`, {waitUntil: "load"});
    await until("mobile insure", async () => (await mobilePage.locator("#sentence").innerText())?.includes("more than $20 a day") ?? false);
    await mobilePage.locator("#insure-prove").click();
    await until("mobile insure SAT", async () => (await mobilePage.locator("#insure-proof-panel [data-testid=proof-verdict]").innerText())?.includes("ALL 7 PROVEN") ?? false);
    await mobilePage.waitForTimeout(350);
    await mobilePage.evaluate(() => window.scrollTo(0, 0));
    const overflowMobileInsure = await mobilePage.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    assert.equal(overflowMobileInsure, false, "Mobile insure page has horizontal overflow");
    await mobilePage.screenshot({path: join(SHOTS, "mobile_app_insure.png")});

    await mobilePage.goto(`${origin}/#/cert/${certId}`, {waitUntil: "load"});
    await until("mobile cert", async () => (await mobilePage.locator("#cert-page").innerText())?.includes("Valid") ?? false);
    await mobilePage.locator("[data-testid=recheck-btn]").click();
    await until("mobile cert SAT", async () => (await mobilePage.locator("#cert-recheck-panel [data-testid=proof-verdict]").innerText())?.includes("ALL 7 PROVEN") ?? false);
    const overflowMobileCert = await mobilePage.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    assert.equal(overflowMobileCert, false, "Mobile certificate page has horizontal overflow");
    await mobileCtx.close();

    assert.deepEqual(consoleErrors, []);
    assert.deepEqual(extraRequests, []);
  } catch (error) {
    if (page) {
      const outputs = await page.locator("output").allTextContents().catch(() => []);
      console.error("FORM STATUS", outputs);
    }
    console.error("CONSOLE", consoleErrors);
    console.error("REQUESTS", extraRequests);
    throw error;
  } finally {
    provider?.destroy();
    server?.close();
    await browser?.close().catch(() => undefined);
    anvil.kill("SIGTERM");
  }
});

function startAnvil(): ChildProcess {
  return spawn(findAnvil(), [
    "--fork-url", "https://rpc.xlayer.tech", "--fork-block-number", String(FORK_BLOCK),
    "--chain-id", "196", "--host", "127.0.0.1", "--port", String(PORT), "--silent",
  ], {stdio: ["ignore", "pipe", "pipe"]});
}

async function waitForRpc(anvil: ChildProcess) {
  let log = "";
  anvil.stdout?.on("data", chunk => { log += chunk; });
  anvil.stderr?.on("data", chunk => { log += chunk; });
  for (let attempt = 0; attempt < 60; attempt++) {
    if (anvil.exitCode != null) break;
    try {
      const response = await fetch(RPC, {
        method: "POST", headers: {"content-type": "application/json"},
        body: JSON.stringify({jsonrpc: "2.0", id: 1, method: "eth_chainId", params: []}),
      });
      const body = await response.json() as {result?: string};
      if (body.result === "0xc4") return;
    } catch { /* fork is still opening the upstream RPC */ }
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  throw new Error(`Anvil fork did not start\n${log}`);
}

async function fundToken(provider: JsonRpcProvider, token: string, account: string, amount: bigint) {
  const data = id("balanceOf(address)").slice(0, 10) + account.slice(2).padStart(64, "0");
  const trace = await provider.send("debug_traceCall", [{to: token, data}, "latest", {tracer: "prestateTracer"}]) as
    Record<string, {storage?: Record<string, string>}>;
  const storage = Object.entries(trace).find(([addr]) => addr.toLowerCase() === token.toLowerCase())?.[1].storage ?? {};
  const current = BigInt(await provider.call({to: token, data}));
  for (const [slot, value] of Object.entries(storage)) {
    if (BigInt(value) !== current) continue;
    const next = "0x" + amount.toString(16).padStart(64, "0");
    await provider.send("anvil_setStorageAt", [token, slot, next]);
    if (BigInt(await provider.call({to: token, data})) === amount) return;
    await provider.send("anvil_setStorageAt", [token, slot, value]);
  }
  throw new Error(`Unable to locate the fork balance slot for ${token}`);
}

async function tapeOut(signer: Awaited<ReturnType<JsonRpcProvider["getSigner"]>>, chips: Chip[]) {
  const cpu = new Contract(LATCH, [
    "function tapeout(bytes,uint32,uint32) payable returns (uint256)",
    "function netlist(uint256) view returns (bytes)",
    "function TAPEOUT_FEE() view returns (uint256)",
    "function transistors() view returns (address)",
    "event TapedOut(uint256 indexed circuitId,address indexed author,uint32 gateCount,uint32 nState)",
  ], signer);
  const transistors = new Contract(await cpu.transistors(), [
    "function protocolFee() view returns (uint256)",
    "function mint(uint256,uint256) payable",
  ], signer);
  const bem = new Contract(BEM, ["function approve(address,uint256) returns (bool)"], signer);
  const gates = chips.reduce((sum, chip) => sum + BigInt(chip.netlist.length / 7), 0n);
  await (await bem.approve(transistors.target, await transistors.protocolFee())).wait();
  await (await transistors.mint(0, gates)).wait();
  const fee = await cpu.TAPEOUT_FEE();
  const ids: bigint[] = [];
  for (const chip of chips) {
    const tx = await cpu.tapeout(chip.netlist, chip.nIn, chip.nOut, {value: fee});
    const receipt = await tx.wait();
    if (!receipt) throw new Error("Tape-out receipt missing");
    const circuitId = eventValue(cpu, receipt, "TapedOut", "circuitId") as bigint;
    assert.equal(keccak256(await cpu.netlist(circuitId)), keccak256(chip.netlist));
    ids.push(circuitId);
  }
  return {policy: ids[0], pricing: ids[1], claims: ids[2]};
}

function artifact(name: string) {
  return JSON.parse(readFileSync(join(ROOT, "contracts/out", `${name}.sol`, `${name}.json`), "utf8")) as
    {abi: InterfaceAbi; bytecode: {object: string}};
}

function eventValue(contract: BaseContract, receipt: ContractTransactionReceipt, name: string, arg: string) {
  for (const log of receipt.logs) {
    try {
      const parsed = contract.interface.parseLog(log as Log);
      if (parsed?.name === name) return parsed.args[arg] as string | bigint;
    } catch { /* a log from another contract */ }
  }
  throw new Error(`${name} event missing`);
}

async function deployCeiling(
  signer: Awaited<ReturnType<JsonRpcProvider["getSigner"]>>,
  pricing: bigint,
  claims: bigint,
  roles: {treasury: string; guardian: string; admin: string; flaggers: string[]; reviewers: [string, string, string]},
) {
  async function deploy(name: string, args: unknown[]) {
    const {abi, bytecode} = artifact(name);
    const factory = new ContractFactory(abi, bytecode.object, signer);
    const contract = await factory.deploy(...args);
    await contract.waitForDeployment();
    return contract;
  }
  const pool = await deploy("CoverPool", [USDT0, roles.guardian]);
  const factory = await deploy("VaultFactory", [pool.target]);
  const registry = await deploy("CertificateRegistry", [LATCH, signer.address, 0]);
  const cover = await deploy("CoverDesk", [registry.target, factory.target, pool.target, roles.treasury, roles.admin, pricing]);
  const flags = await deploy("FlagRegistry", [roles.admin, roles.flaggers]);
  const claimsDesk = await deploy("ClaimsDesk", [cover.target, flags.target, claims, ...roles.reviewers]);
  await (await pool.getFunction("configure")(cover.target, claimsDesk.target)).wait();
  return {pool, factory, registry, cover, flags, claims: claimsDesk};
}

async function register(registry: BaseContract, factory: BaseContract, circuitId: bigint, chip: Chip,
  params: {capTx: number; capTxNew: number; capDay: number; capDayNew: number; holdAbove: number; hourStart: number; hourEnd: number}) {
  const cert = {
    circuitId, netlistHash: keccak256(chip.netlist),
    vaultCodehash: await factory.getFunction("vaultCodehash")(),
    jsonHash: keccak256(toUtf8Bytes("ceiling fork certificate")),
    limits: params,
  };
  const tx = await registry.getFunction("register")(cert, "0x");
  const receipt = await tx.wait();
  if (!receipt) throw new Error("Registration receipt missing");
  return eventValue(registry, receipt, "Registered", "certId") as string;
}

function walletScript(rpc: string, account: string) {
  return `let accounts = [${JSON.stringify(account)}], chain = "0xc4", decline = false;
  const listeners = {};
  window.addEventListener("ceiling-test-wallet", ({detail}) => {
    if ("decline" in detail) decline = detail.decline;
    if ("chain" in detail) { chain = detail.chain; listeners.chainChanged?.(chain); }
    if ("accounts" in detail) { accounts = detail.accounts; listeners.accountsChanged?.(accounts); }
  });
  window.okxwallet = {on(event, listener) { listeners[event] = listener; }, async request({method, params}) {
    if (method === "eth_chainId") return chain;
    if (method === "eth_requestAccounts" && decline) throw Object.assign(new Error("Rejected"), {code: 4001});
    if (method === "eth_requestAccounts" || method === "eth_accounts") return accounts;
    if (method === "wallet_switchEthereumChain" || method === "wallet_addEthereumChain") return null;
    const response = await fetch(${JSON.stringify(rpc)}, {method: "POST", headers: {"content-type": "application/json"},
      body: JSON.stringify({jsonrpc: "2.0", id: 1, method, params: params ?? []})});
    const body = await response.json();
    if (body.error) { const error = new Error(body.error.message || "rpc"); error.code = body.error.code; throw error; }
    return body.result;
  }};`;
}

async function walletState(page: Page, state: {decline?: boolean; chain?: string; accounts?: string[]}) {
  await page.evaluate(detail => window.dispatchEvent(new CustomEvent("ceiling-test-wallet", {detail})), state);
}

async function run(command: string, args: string[]) {
  const code = await new Promise<number>((resolve, reject) => {
    const child = spawn(command, args, {cwd: ROOT, stdio: "inherit"});
    child.on("error", reject);
    child.on("exit", status => resolve(status ?? 1));
  });
  if (code !== 0) throw new Error(`${command} exited ${code}`);
}

async function until(label: string, predicate: () => Promise<boolean>) {
  const start = Date.now();
  while (Date.now() - start < 40_000) {
    if (await predicate()) return;
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  throw new Error(`Timed out waiting for ${label}`);
}
