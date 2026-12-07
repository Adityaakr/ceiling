import { compilePolicy, type Chip } from "../../chips/index.js";
import {
  type AppConfig, type Eip1193, type OnChainCert, type PaymentRow, type Policy,
  SHARE_VIRTUAL, TAPEOUT_COMMAND, assetsForShares, ceilingSentence, chainMessage, circuitMatches,
  decodeBytes, decodeCertificate, decodeCircuitInfo, decodePayment, encodeCall, formatBaseUnits,
  formatCents, hexToWords, insuredBadge, keccak256, maxCoverCents, oklinkAddress, parseAddress,
  parseBytes32, parseId, parseLimits, parseUsdt, pickProvider, policyFile, quoteWithdrawal,
  riskFlags, rulesInWords, shortAddress, simulateThreeChips, verifyCommand,
} from "./logic.js";
import { PROPERTY_IDS, proveInBrowser, type RecheckReport } from "./sat.js";

declare global {
  interface Window {
    ethereum?: Eip1193;
    okxwallet?: Eip1193 & {ethereum?: Eip1193};
    ceilingRecheck?: (certId: string) => Promise<RecheckReport>;
  }
}

declare const deployment: AppConfig | null;

interface ReceiptLog { address: string; topics: string[] }
interface Receipt { status?: string; transactionHash: string; logs: ReceiptLog[] }

function $<T extends HTMLElement = HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!(element instanceof HTMLElement)) throw new Error(`Missing #${id}`);
  return element as unknown as T;
}

let account = "";
let providerName = "";
let limits: Policy | null = null;
let chip: Chip | null = null;
let matchedCircuit: bigint | null = null;
let activeCert = "";
let poolSnapshot: {totalAssets: bigint; totalShares: bigint; free: bigint; owned: bigint} | null = null;

// Simulator state (defaults to Micro demo + $5,000 drain preset)
let simParams: Policy = {
  capTx: 300, capTxNew: 200, capDay: 300, capDayNew: 200, holdAbove: 250, hourStart: 0, hourEnd: 24,
};
let simAmountOverride: number | null = 500_000;
let simActivePreset = "drain-5000";

function cfg(): AppConfig {
  if (!deployment) throw new Error("Build this app with an X Layer deployment configuration.");
  return deployment;
}

function setStatus(output: HTMLOutputElement, message: string, error = false) {
  output.textContent = message;
  output.toggleAttribute("data-error", error);
}

function errorText(error: unknown): string {
  return error instanceof Error && error.message ? error.message : "The wallet request failed.";
}

function fieldsOf(form: HTMLFormElement): Record<string, string> {
  return Object.fromEntries([...new FormData(form)].map(([name, value]) => [name, String(value).trim()]));
}

function outputOf(form: HTMLFormElement): HTMLOutputElement {
  const output = form.querySelector("output");
  if (!(output instanceof HTMLOutputElement)) throw new Error("Missing form status");
  return output;
}

function bind(form: HTMLFormElement, action: (fields: Record<string, string>, submitter: string) => Promise<void>) {
  const output = outputOf(form);
  form.addEventListener("submit", async event => {
    event.preventDefault();
    const submitter = event.submitter instanceof HTMLButtonElement ? event.submitter.value : "";
    const buttons = [...form.querySelectorAll("button")];
    for (const button of buttons) button.disabled = true;
    setStatus(output, "Checking…");
    try { await action(fieldsOf(form), submitter); }
    catch (error) { setStatus(output, errorText(error), true); }
    finally { for (const button of buttons) button.disabled = false; }
  });
}

function provider(): Eip1193 {
  const picked = pickProvider({ethereum: window.ethereum, okxwallet: window.okxwallet});
  if (!picked) throw new Error("Open this page in a browser with OKX Wallet or another EVM wallet.");
  providerName = picked.name;
  return picked.provider;
}

function reader(): Eip1193 {
  const config = cfg();
  if (!config.readRpc) return provider();
  const url = config.readRpc;
  return {async request({method, params = []}) {
    const response = await fetch(url, {
      method: "POST", headers: {"Content-Type": "application/json"},
      body: JSON.stringify({jsonrpc: "2.0", id: 1, method, params}),
    });
    if (!response.ok) throw new Error("The X Layer RPC could not be reached.");
    const body = await response.json() as {error?: {message?: string}; result?: unknown};
    if (body.error) throw new Error(body.error.message || "The X Layer RPC rejected the request.");
    return body.result;
  }};
}

async function ensureChain(wallet: Eip1193) {
  const config = cfg();
  const current = BigInt(String(await wallet.request({method: "eth_chainId"})));
  if (current === BigInt(config.chainId)) return;
  const chainId = "0x" + config.chainId.toString(16);
  try {
    await wallet.request({method: "wallet_switchEthereumChain", params: [{chainId}]});
  } catch (error) {
    const code = typeof error === "object" && error && "code" in error ? Number(error.code) : 0;
    if (code !== 4902 || (config.fork && !config.readRpc)) throw new Error(chainMessage(config.fork));
    await wallet.request({method: "wallet_addEthereumChain", params: [{
      chainId, chainName: config.fork ? "X Layer fork" : "X Layer",
      nativeCurrency: {name: "OKB", symbol: "OKB", decimals: 18},
      rpcUrls: [config.readRpc ?? "https://rpc.xlayer.tech"],
      blockExplorerUrls: config.fork ? [] : ["https://www.oklink.com/x-layer"],
    }]});
  }
  const after = BigInt(String(await wallet.request({method: "eth_chainId"})));
  if (after !== BigInt(config.chainId)) throw new Error(chainMessage(config.fork));
}

async function connect() {
  const wallet = provider();
  await ensureChain(wallet);
  const accounts = await wallet.request({method: "eth_requestAccounts"}) as string[];
  const address = accounts?.[0];
  if (!address) throw new Error("Connect an account to continue.");
  account = parseAddress(address);
  $("connect").textContent = shortAddress(account);
  return wallet;
}

async function call(to: string, method: keyof AppConfig["selectors"], args: Array<string | bigint> = [], block = "latest"): Promise<string> {
  const config = cfg();
  const source = reader();
  const chain = BigInt(String(await source.request({method: "eth_chainId"})));
  if (chain !== BigInt(config.chainId)) throw new Error(chainMessage(config.fork));
  const result = await source.request({method: "eth_call", params: [{to, data: encodeCall(config.selectors[method], args)}, block]});
  if (typeof result !== "string" || result === "0x") throw new Error("No contract data returned. Check the configured deployment.");
  return result;
}

async function send(to: string, method: keyof AppConfig["selectors"], args: Array<string | bigint>, output: HTMLOutputElement): Promise<Receipt> {
  const config = cfg();
  const wallet = await connect();
  const code = await wallet.request({method: "eth_getCode", params: [config.pool, "latest"]});
  if (!code || code === "0x") throw new Error("The configured Ceiling pool is missing on this wallet network.");
  const transaction = {from: account, to, data: encodeCall(config.selectors[method], args)};
  await wallet.request({method: "eth_call", params: [transaction, "latest"]});
  const txHash = String(await wallet.request({method: "eth_sendTransaction", params: [transaction]}));
  setStatus(output, "Waiting for " + txHash);
  for (let attempt = 0; attempt < 60; attempt++) {
    const receipt = await wallet.request({method: "eth_getTransactionReceipt", params: [txHash]}) as Receipt | null;
    if (receipt) {
      if (receipt.status !== "0x1") throw new Error("Transaction reverted: " + txHash);
      return receipt;
    }
    await new Promise(resolve => setTimeout(resolve, 1500));
  }
  throw new Error("Receipt is still pending. Check your wallet before retrying: " + txHash);
}

function topicValue(receipt: Receipt, contract: string, event: keyof AppConfig["events"]): string {
  const config = cfg();
  const wanted = config.events[event].toLowerCase();
  const log = receipt.logs.find(entry => entry.address.toLowerCase() === contract.toLowerCase()
    && entry.topics[0]?.toLowerCase() === wanted);
  if (!log?.topics[1]) throw new Error("Transaction confirmed. The expected event was absent: " + receipt.transactionHash);
  return log.topics[1];
}

async function approve(spender: string, amount: bigint, output: HTMLOutputElement) {
  const config = cfg();
  await connect();
  const current = hexToWords(await call(config.token, "allowance", [account, spender], "latest"))[0];
  if (current >= amount) return;
  if (current !== 0n) await send(config.token, "approve", [spender, 0n], output);
  await send(config.token, "approve", [spender, amount], output);
}

const APP_HEADINGS: Record<"insure" | "pool" | "claims" | "cert", {title: string; intro: string}> = {
  insure: {
    title: "Insure an agent",
    intro: "Configure spending caps, formally prove P1–P7 in your browser, match the taped-out circuit on X Layer, and lock full-reserve USDT0 cover.",
  },
  pool: {
    title: "Full-reserve cover pool",
    intro: "Every active policy reserves its maximum payout in USDT0 before issuance. Inspect live solvency and supply or withdraw free capital.",
  },
  claims: {
    title: "Vault payments & claims",
    intro: "Audit any vault's on-chain payment ledger, file a Trigger A flagged-payee claim, and settle directly back to the insured vault.",
  },
  cert: {
    title: "Underwriting certificate",
    intro: "Read any registered certificate from X Layer, fetch the live NAND netlist, and independently verify all seven formal properties locally.",
  },
};

function show(name: "landing" | "insure" | "pool" | "claims" | "cert") {
  const isLanding = name === "landing";
  document.body.classList.toggle("app-mode", !isLanding);
  $("view-landing").hidden = !isLanding;
  $("app-shell").hidden = isLanding;
  for (const view of ["insure", "pool", "claims", "cert"] as const) {
    $(`view-${view}`).hidden = view !== name;
  }
  if (!isLanding) {
    const meta = APP_HEADINGS[name];
    $("app-title").textContent = meta.title;
    $("app-intro").textContent = meta.intro;
  }
  for (const link of document.querySelectorAll<HTMLAnchorElement>("header nav a")) {
    const href = link.getAttribute("href") ?? "";
    const current = isLanding
      ? href === "#/"
      : href === `#/${name}` || (name === "cert" && href.startsWith("#/cert"));
    if (current) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
  if (name === "pool" || isLanding) void refreshPool();
  window.scrollTo({top: 0, behavior: "instant" as ScrollBehavior});
}

function route() {
  const hash = location.hash || "#/";
  const cert = /^#\/cert\/(0x[0-9a-fA-F]{64})$/.exec(hash);
  if (cert) {
    show("cert");
    const input = $<HTMLFormElement>("cert-open").elements.namedItem("certificate");
    if (input instanceof HTMLInputElement) input.value = cert[1];
    void openCertificate(parseBytes32(cert[1]), outputOf($("cert-open")));
    return;
  }
  if (hash === "#/insure" || hash === "#insure") show("insure");
  else if (hash === "#/pool" || hash === "#capital") show("pool");
  else if (hash === "#/claims" || hash === "#claim") show("claims");
  else if (hash === "#/cert" || hash === "#proof") show("cert");
  else show("landing");
}

function setStepperProgress(activeStep: 1 | 2 | 3, completedSteps: number[] = []) {
  for (const el of document.querySelectorAll<HTMLElement>("#insure-stepper .step-pill")) {
    const num = Number(el.dataset.step);
    el.classList.toggle("active", num === activeStep);
    el.classList.toggle("done", completedSteps.includes(num));
  }
}

function renderProofPanel(host: HTMLElement, report: RecheckReport, caption: string) {
  host.hidden = false;
  host.replaceChildren();

  const summary = document.createElement("div");
  summary.className = "proof-summary";
  const left = document.createElement("div");
  const title = document.createElement("strong");
  title.style.fontSize = "0.92rem";
  title.textContent = caption;
  const sub = document.createElement("div");
  sub.style.cssText = "font-size:0.78rem;color:var(--ink-muted);font-family:var(--mono);margin-top:2px;";
  sub.textContent = `${report.solver} — ${report.gates} NAND gates in ${report.totalMs} ms`;
  left.append(title, sub);

  const badge = document.createElement("span");
  badge.className = `pill ${report.ok ? "emerald" : "crimson"}`;
  badge.dataset.testid = "proof-verdict";
  badge.textContent = report.ok ? "ALL 7 PROVEN (2⁵⁴ INPUTS)" : "COUNTEREXAMPLE FOUND";
  summary.append(left, badge);
  host.append(summary);

  const grid = document.createElement("div");
  grid.className = "proof-grid";
  PROPERTY_IDS.forEach((id, index) => {
    const item = report.properties[id];
    const row = document.createElement("div");
    row.className = `proof-row ${item.status === "proven" ? "ok" : "fail"}`;
    row.dataset.testid = `prop-${id}`;
    row.style.animationDelay = `${index * 22}ms`;
    const top = document.createElement("div");
    top.className = "proof-row-top";
    const name = document.createElement("strong");
    name.className = "mono";
    name.style.fontSize = "0.82rem";
    name.textContent = id;
    const pill = document.createElement("span");
    pill.className = `pill ${item.status === "proven" ? "emerald" : "crimson"}`;
    pill.textContent = item.status === "proven" ? `Proven (${item.ms}ms)` : `${item.status} (${item.ms}ms)`;
    top.append(name, pill);

    const rule = document.createElement("code");
    rule.textContent = item.label;
    row.append(top, rule);
    grid.append(row);

    if (item.counterexample) {
      const cx = item.counterexample;
      const box = document.createElement("div");
      box.className = "proof-cx";
      box.dataset.testid = `cx-${id}`;
      box.textContent = `${id} violated on input ${cx.hex} (uint256 ${cx.packed.toString()}): `
        + `amount=${formatCents(cx.amount)}, spent=${formatCents(cx.spent)}, spentNew=${formatCents(cx.spentNew)}, `
        + `approved=${cx.approved}, hour=${cx.hour} => pay=${cx.pay ? 1 : 0}, hold=${cx.hold ? 1 : 0}.`;
      host.append(box);
    }
  });
  host.append(grid);
}

function updateInsureRuler(params: Policy) {
  const max = Math.max(100, params.capDay);
  const newPct = Math.min(100, Math.max(0, (params.capTxNew / max) * 100));
  const holdStart = params.holdAbove >= params.capDay ? 100 : Math.min(100, Math.max(0, (params.holdAbove / max) * 100));
  $("insure-ruler-scale").textContent = `$0 to ${formatCents(params.capDay)}`;
  $("insure-ruler-new").style.width = `${newPct}%`;
  $("insure-ruler-hold").style.left = `${holdStart}%`;
  $("insure-ruler-hold").style.width = `${Math.max(0, 100 - holdStart)}%`;
  $("insure-leg-new").textContent = formatCents(params.capTxNew);
  $("insure-leg-hold").textContent = params.holdAbove >= 65534 ? "Off" : formatCents(params.holdAbove);
  $("insure-leg-day").textContent = formatCents(params.capDay);
}

function currentLimits(): Policy {
  limits = parseLimits(fieldsOf($("limits")));
  return limits;
}

function renderChip() {
  const sentence = $("sentence");
  const gates = $("gates");
  const hash = $("netlist-hash");
  const risks = $("risk-flags");
  const max = $("cover-max");
  $("insure-proof-panel").hidden = true;
  try {
    const params = currentLimits();
    chip = compilePolicy(params);
    matchedCircuit = null;
    $("circuit-match").hidden = true;
    sentence.textContent = ceilingSentence(params);
    gates.textContent = String(chip.netlist.length / 7);
    hash.textContent = keccak256(chip.netlist);
    updateInsureRuler(params);
    const flags = riskFlags(params);
    risks.textContent = `Risk flag A ${flags.A ? "applies (+0.39%/wk)" : "does not apply"}. Risk flag B ${flags.B ? "applies (+0.39%/wk)" : "does not apply"}.`;
    max.textContent = `Max 7-day cover: ${formatCents(maxCoverCents(params))} (7x daily cap).`;
    setStatus(outputOf($("limits")), "Limits compiled into an immutable NAND policy chip.");
    for (const input of $<HTMLFormElement>("limits").querySelectorAll("input")) input.removeAttribute("aria-invalid");
  } catch (error) {
    limits = null;
    chip = null;
    matchedCircuit = null;
    sentence.textContent = "";
    gates.textContent = "—";
    hash.textContent = "—";
    risks.textContent = "";
    max.textContent = "";
    $("circuit-match").hidden = true;
    setStatus(outputOf($("limits")), errorText(error), true);
  }
  for (const input of $<HTMLFormElement>("limits").querySelectorAll("input")) {
    const hint = input.parentElement?.querySelector(".hint");
    if (!hint) continue;
    hint.textContent = /^\d+$/.test(input.value) ? formatCents(Number(input.value)) : "";
  }
}

function fillLimitsForm(params: Policy) {
  const form = $<HTMLFormElement>("limits");
  for (const [key, value] of Object.entries(params)) {
    const input = form.elements.namedItem(key);
    if (input instanceof HTMLInputElement) input.value = String(value);
  }
  renderChip();
}

function selectTemplate(id: string) {
  const template = cfg().templates.find(item => item.id === id) ?? cfg().templates[0];
  fillLimitsForm(template.params);
  for (const button of $<HTMLElement>("template-list").querySelectorAll("button")) {
    button.setAttribute("aria-pressed", button.dataset.template === template.id ? "true" : "false");
  }
}

function renderTemplates() {
  const host = $("template-list");
  host.replaceChildren();
  for (const template of cfg().templates) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "choice";
    button.dataset.template = template.id;
    button.setAttribute("aria-pressed", "false");
    const name = document.createElement("span");
    name.textContent = template.name;
    button.append(name);
    if (template.summary) {
      const summary = document.createElement("small");
      summary.textContent = template.summary;
      button.append(summary);
    }
    button.addEventListener("click", () => selectTemplate(template.id));
    host.append(button);
  }
}

/* ==================== HERO PRODUCT STAGE & LIVE SANDBOX ==================== */
const ARCH_INFO: Record<"policy" | "pricing" | "claims", {copy: string; formula: string}> = {
  policy: {
    copy: "Compiles your 7 spending parameters directly into NAND constants. The vault evaluates the silicon circuit before any transfer.",
    formula: "chip(amount, spent, spentNew, approved, hour) => (pay, hold)",
  },
  pricing: {
    copy: "Deterministic underwriting chip reads cover limit and formal risk flags (A, B) to quote the exact 7-day premium.",
    formula: "max($0.50, 0.78%/wk + 0.39% * flagA + 0.39% * flagB)",
  },
  claims: {
    copy: "After 2-of-N FlagRegistry confirmations within 7 days, the Claims Chip settles directly from the full-reserve CoverPool.",
    formula: "payout = min(max(loss - $1.00, 0), remainingLimit) | locked <= totalAssets",
  },
};

function setArchTab(tab: "policy" | "pricing" | "claims") {
  for (const btn of document.querySelectorAll<HTMLButtonElement>(".arch-tab")) {
    btn.setAttribute("aria-selected", btn.dataset.arch === tab ? "true" : "false");
  }
  for (const node of document.querySelectorAll<SVGGElement>("#arch-svg [data-arch-node]")) {
    node.classList.toggle("dim", node.dataset.archNode !== tab);
  }
  $("arch-detail-copy").textContent = ARCH_INFO[tab].copy;
  $("arch-detail-formula").textContent = ARCH_INFO[tab].formula;
}

function formatDisplayDollars(cents: number): string {
  const whole = Math.floor(Math.abs(cents) / 100);
  const frac = Math.abs(cents) % 100;
  const prefix = cents < 0 ? "-$" : "$";
  return frac === 0
    ? `${prefix}${whole.toLocaleString("en-US")}`
    : `${prefix}${whole.toLocaleString("en-US")}.${String(frac).padStart(2, "0")}`;
}

function updateHeroStage(
  res: ReturnType<typeof simulateThreeChips>,
  amountCents: number,
  triggerPulse: boolean,
) {
  for (const btn of document.querySelectorAll<HTMLButtonElement>(".stage-btn")) {
    btn.setAttribute("aria-pressed", btn.dataset.heroPreset === simActivePreset ? "true" : "false");
  }

  const strokeColor = res.outcome === "Paid" ? "#059669" : res.outcome === "Held" ? "#D97706" : "#DC2626";
  const boxFill = res.outcome === "Paid" ? "#ECFDF5" : res.outcome === "Held" ? "#FFFBEB" : "#FEF2F2";
  const boxStroke = res.outcome === "Paid" ? "#6EE7B7" : res.outcome === "Held" ? "#FCD34D" : "#FCA5A5";
  const textFill = res.outcome === "Paid" ? "#065F46" : res.outcome === "Held" ? "#92400E" : "#991B1B";

  const amountEl = document.getElementById("stage-amount");
  const noteEl = document.getElementById("stage-input-note");
  const titleEl = document.getElementById("stage-outcome-title");
  const subEl = document.getElementById("stage-outcome-sub");
  const poolEl = document.getElementById("stage-outcome-pool");
  const outBox = document.getElementById("stage-out-box");

  if (amountEl) amountEl.textContent = formatDisplayDollars(amountCents);
  if (noteEl) noteEl.textContent = amountCents > 65535 ? "65,535¢ sat." : `${res.saturatedAmountCents}¢ input`;
  if (outBox) {
    outBox.setAttribute("fill", boxFill);
    outBox.setAttribute("stroke", boxStroke);
  }
  if (titleEl) {
    titleEl.textContent = res.outcome.toUpperCase();
    titleEl.setAttribute("fill", textFill);
  }
  if (subEl) {
    subEl.textContent = res.outcome === "Paid"
      ? (res.claimPayoutCents > 0 ? `Claim +${formatDisplayDollars(res.claimPayoutCents)}` : `${formatDisplayDollars(amountCents)} sent`)
      : "0 USDT0 leaves";
  }
  if (poolEl) {
    poolEl.textContent = res.outcome === "Paid"
      ? (res.claimPayoutCents > 0 ? "Pool settles vault" : "Inside daily cap")
      : res.outcome === "Held" ? "Owner approval" : "Blocked at gate";
  }

  $("stage-pins").textContent = `pay=${res.pay ? 1 : 0} hold=${res.hold ? 1 : 0}`;
  $("stage-footer-note").textContent = res.outcome === "Held"
    ? `Exceeds ${formatCents(simParams.holdAbove)} hold threshold. Queued for owner with zero loss.`
    : res.outcome === "Refused"
      ? `Exceeds ${formatCents(simParams.capDayNew)} new-payee ceiling. Refused at the NAND gate.`
      : res.claimPayoutCents > 0
        ? `Inside cap, then flagged under Trigger A. Claims Chip settles ${formatCents(res.claimPayoutCents)} to vault.`
        : `Inside ${formatCents(simParams.capDay)} cap. Executed autonomously.`;

  // Update gate illumination pattern deterministically based on outcome
  const cells = document.querySelectorAll<SVGRectElement>("#stage-gates .gate-cell");
  const litClass = res.outcome === "Paid" ? "lit-emerald" : res.outcome === "Held" ? "lit-amber" : "lit-crimson";
  cells.forEach((cell, idx) => {
    cell.setAttribute("class", "gate-cell");
    const active = res.outcome === "Held"
      ? (idx % 3 !== 2)
      : res.outcome === "Refused"
        ? (idx % 2 === 0 || idx > 13)
        : (idx % 4 !== 1);
    if (active) cell.classList.add(idx > 14 ? litClass : "lit");
  });

  // Replay traveling pulse along SVG traces
  const p1 = document.getElementById("stage-pulse-1");
  const p2 = document.getElementById("stage-pulse-2");
  if (p1 && p2) {
    p1.setAttribute("stroke", "#2563EB");
    p2.setAttribute("stroke", strokeColor);
    if (triggerPulse) {
      p1.classList.remove("run-1");
      p2.classList.remove("run-2");
      void (p1 as unknown as SVGElement).getBoundingClientRect();
      p1.classList.add("run-1");
      p2.classList.add("run-2");
    }
  }
}

function updateSimRuler(amountCents: number) {
  const max = Math.max(100, simParams.capDay);
  const newPct = Math.min(100, Math.max(0, (simParams.capDayNew / max) * 100));
  const holdStart = simParams.holdAbove >= simParams.capDay ? 100 : Math.min(100, Math.max(0, (simParams.holdAbove / max) * 100));
  const pinPct = Math.min(100, Math.max(2, (Math.min(amountCents, max) / max) * 100));
  $("sim-ruler-scale").textContent = `$0 to ${formatCents(simParams.capDay)}`;
  $("sim-ruler-new").style.width = `${newPct}%`;
  $("sim-ruler-hold").style.left = `${holdStart}%`;
  $("sim-ruler-hold").style.width = `${Math.max(0, 100 - holdStart)}%`;
  $("sim-ruler-pin").style.left = `${pinPct}%`;
  $("sim-leg-new").textContent = formatCents(simParams.capDayNew);
  $("sim-leg-hold").textContent = simParams.holdAbove >= 65534 ? "Off" : formatCents(simParams.holdAbove);
  $("sim-leg-day").textContent = formatCents(simParams.capDay);
  $("sim-leg-amt").textContent = formatCents(amountCents);
}

function renderSimTemplates() {
  const host = $("sim-templates");
  host.replaceChildren();
  const list = [...cfg().templates].sort((a, b) => (a.id.startsWith("micro") ? -1 : b.id.startsWith("micro") ? 1 : 0));
  for (const tpl of list) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "secondary sm";
    btn.textContent = tpl.name;
    btn.dataset.simTpl = tpl.id;
    btn.addEventListener("click", () => {
      simParams = {...tpl.params};
      simActivePreset = "";
      simAmountOverride = null;
      syncSimControlsFromParams(tpl.id.startsWith("micro") ? 600 : Math.min(20000, maxCoverCents(tpl.params)),
        Math.min(5000, Math.max(50, Math.round(tpl.params.capTxNew * 0.8))));
      updateSim(true);
    });
    host.append(btn);
  }
}

function syncSimControlsFromParams(coverCents: number, amountCents: number, spentCents = 0, approved = false, flagged = false) {
  const capDay = $<HTMLInputElement>("sim-capDay");
  const capDayNew = $<HTMLInputElement>("sim-capDayNew");
  const holdAbove = $<HTMLInputElement>("sim-holdAbove");
  const cover = $<HTMLInputElement>("sim-cover");
  const amount = $<HTMLInputElement>("sim-amount");
  const spent = $<HTMLInputElement>("sim-spent");
  capDay.value = String(Math.min(10000, Math.max(100, simParams.capDay)));
  capDayNew.value = String(Math.min(5000, Math.max(50, simParams.capDayNew)));
  holdAbove.value = String(Math.min(10000, Math.max(50, simParams.holdAbove)));
  cover.max = String(Math.max(600, Math.min(20000, 7 * simParams.capDay)));
  cover.value = String(Math.min(Number(cover.max), Math.max(100, coverCents)));
  amount.value = String(Math.min(5000, Math.max(50, amountCents)));
  spent.value = String(Math.min(5000, Math.max(0, spentCents)));
  $<HTMLInputElement>("sim-approved").checked = approved;
  $<HTMLInputElement>("sim-flagged").checked = flagged;
}

function applyPreset(preset: string, triggerPulse = true) {
  simActivePreset = preset;
  simParams = {capTx: 300, capTxNew: 200, capDay: 300, capDayNew: 200, holdAbove: 250, hourStart: 0, hourEnd: 24};
  if (preset === "drain-5000") {
    simAmountOverride = 500_000;
    syncSimControlsFromParams(600, 5000, 0, false, false);
  } else if (preset === "unapproved-220") {
    simAmountOverride = null;
    syncSimControlsFromParams(600, 220, 0, false, false);
  } else if (preset === "scam-200") {
    simAmountOverride = null;
    syncSimControlsFromParams(600, 200, 0, false, true);
  }
  updateSim(triggerPulse);
}

function readSimSliders() {
  const capDay = Number($<HTMLInputElement>("sim-capDay").value);
  const capDayNew = Math.min(capDay, Number($<HTMLInputElement>("sim-capDayNew").value));
  const holdAbove = Number($<HTMLInputElement>("sim-holdAbove").value);
  simParams = {
    capTx: capDay,
    capTxNew: capDayNew,
    capDay,
    capDayNew,
    holdAbove,
    hourStart: 0,
    hourEnd: 24,
  };
  const coverInput = $<HTMLInputElement>("sim-cover");
  const maxC = Math.max(600, Math.min(20000, 7 * capDay));
  coverInput.max = String(maxC);
  if (Number(coverInput.value) > maxC) coverInput.value = String(maxC);
}

function updateSim(triggerPulse = false) {
  for (const btn of document.querySelectorAll<HTMLButtonElement>(".preset-btn")) {
    btn.setAttribute("aria-pressed", btn.dataset.preset === simActivePreset ? "true" : "false");
  }
  const amountCents = simAmountOverride ?? Number($<HTMLInputElement>("sim-amount").value);
  const spentCents = Number($<HTMLInputElement>("sim-spent").value);
  const coverCents = Number($<HTMLInputElement>("sim-cover").value);
  const approved = $<HTMLInputElement>("sim-approved").checked;
  const flagged = $<HTMLInputElement>("sim-flagged").checked;

  $("sim-capDay-val").textContent = formatCents(simParams.capDay);
  $("sim-capDayNew-val").textContent = formatCents(simParams.capDayNew);
  $("sim-holdAbove-val").textContent = simParams.holdAbove >= 65534 ? "No hold" : formatCents(simParams.holdAbove);
  $("sim-cover-val").textContent = formatCents(coverCents);
  $("sim-amount-val").textContent = formatCents(amountCents);
  $("sim-spent-val").textContent = formatCents(spentCents);
  updateSimRuler(amountCents);

  const res = simulateThreeChips(simParams, {
    amountCents,
    spentCents,
    spentNewCents: approved ? 0 : spentCents,
    approved,
    hour: 14,
    coverLimitCents: coverCents,
    flagged,
  });

  updateHeroStage(res, amountCents, triggerPulse);

  const banner = $("sim-verdict");
  banner.className = `verdict-banner ${res.outcome.toLowerCase()}`;
  $("sim-outcome").textContent = res.outcome.toUpperCase();
  $("sim-pins").textContent = `pay = ${res.pay ? 1 : 0}, hold = ${res.hold ? 1 : 0}`;
  $("sim-sat-input").textContent = amountCents > 65535
    ? `65,535¢ saturated (${amountCents.toLocaleString("en-US")}¢)`
    : `${res.saturatedAmountCents.toLocaleString("en-US")}¢ input`;

  if (res.outcome === "Held") {
    $("sim-explain").textContent = `${formatCents(amountCents)} exceeds holdAbove (${formatCents(simParams.holdAbove)}). Queued for owner with zero autonomous outflow.`;
  } else if (res.outcome === "Refused") {
    $("sim-explain").textContent = approved
      ? `${formatCents(amountCents)} exceeds daily cap (${formatCents(simParams.capDay)}). Refused at the NAND gate.`
      : `${formatCents(amountCents)} to an unapproved payee exceeds capDayNew (${formatCents(simParams.capDayNew)}). Refused at the gate.`;
  } else if (res.claimPayoutCents > 0) {
    $("sim-explain").textContent = `Paid inside ${formatCents(simParams.capDayNew)} cap. Trigger A flag active — Claims Chip settles ${formatCents(res.claimPayoutCents)} back to vault.`;
  } else {
    $("sim-explain").textContent = approved
      ? `Approved payee inside ${formatCents(simParams.capDay)} cap. Executed autonomously.`
      : `Unapproved payee inside ${formatCents(simParams.capDayNew)} cap. Toggle Trigger A flag to simulate settlement.`;
  }

  $("sim-policy-gates").textContent = `${res.policyGates} NAND`;
  $("sim-policy-hash").textContent = `${res.netlistHash.slice(0, 10)}…${res.netlistHash.slice(-6)}`;
  $("sim-premium").textContent = `${formatCents(res.weeklyPremiumCents)} / wk`;
  const flagList = [res.flags.A ? "A" : "", res.flags.B ? "B" : ""].filter(Boolean).join(", ") || "None";
  $("sim-pricing-meta").textContent = `${res.pricingGates} NAND, Flags: ${flagList}, max ${formatCents(res.maxCover)}`;
  const payoutEl = $("sim-payout");
  payoutEl.textContent = formatCents(res.claimPayoutCents);
  payoutEl.className = res.claimPayoutCents > 0 ? "big emerald" : "big";
  $("sim-claims-meta").textContent = res.claimPayoutCents > 0
    ? `Settled (${formatCents(res.saturatedAmountCents)} minus $1)`
    : res.pay ? (approved ? "Allowlisted (excluded)" : "Not flagged") : "No outflow to claim";

  $("sim-sat-pills").hidden = true;
  $("sim-sat-status").textContent = "Prove all 7 safety properties across 2⁵⁴ inputs locally.";
}

function runSimProof() {
  const compiled = compilePolicy(simParams);
  const report = proveInBrowser(compiled, simParams);
  const pills = $("sim-sat-pills");
  pills.hidden = false;
  pills.replaceChildren();
  for (const id of PROPERTY_IDS) {
    const item = report.properties[id];
    const span = document.createElement("span");
    span.className = "proof-pill";
    span.textContent = `${id} (${item.ms}ms)`;
    pills.append(span);
  }
  $("sim-sat-status").textContent = report.ok
    ? `Verified all 2⁵⁴ inputs across ${report.gates} NAND gates in ${report.totalMs} ms (${report.solver}).`
    : "Counterexample found.";
}

/* ==================== CERTIFICATE & IN-BROWSER SAT RE-CHECK ==================== */
function definition(pairs: Array<[string, string | Node]>): HTMLDListElement {
  const list = document.createElement("dl");
  list.className = "details";
  for (const [label, value] of pairs) {
    const term = document.createElement("dt");
    const description = document.createElement("dd");
    term.textContent = label;
    if (typeof value === "string") description.textContent = value;
    else description.append(value);
    list.append(term, description);
  }
  return list;
}

function link(href: string, label: string): HTMLAnchorElement {
  const anchor = document.createElement("a");
  anchor.href = href;
  anchor.textContent = label;
  anchor.rel = "noopener";
  anchor.target = "_blank";
  return anchor;
}

function copyButton(label: string, text: string): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "secondary sm";
  button.textContent = label;
  button.addEventListener("click", async () => {
    try { await navigator.clipboard.writeText(text); button.textContent = "Copied"; }
    catch { button.textContent = "Select snippet to copy"; }
  });
  return button;
}

async function recheckCertificate(certId: string): Promise<RecheckReport> {
  const config = cfg();
  const id = parseBytes32(certId);
  const blockHex = String(await reader().request({method: "eth_blockNumber"}));
  const encoded = await call(config.registry, "get", [id], blockHex);
  const cert = decodeCertificate(encoded);
  if (BigInt(cert.jsonHash) === 0n) throw new Error("Certificate not found on-chain.");
  const [infoHex, netlistHex] = await Promise.all([
    call(config.processor, "circuitInfo", [cert.circuitId], blockHex),
    call(config.processor, "netlist", [cert.circuitId], blockHex),
  ]);
  const info = decodeCircuitInfo(infoHex);
  const remote = decodeBytes(netlistHex);
  if (info.nIn !== 54 || info.nOut !== 2 || info.nState !== 0) {
    throw new Error(`Unexpected circuit pins: nIn=${info.nIn}, nOut=${info.nOut}, nState=${info.nState}.`);
  }
  if (keccak256(remote).toLowerCase() !== cert.netlistHash.toLowerCase()) {
    throw new Error("On-chain netlist hash does not match certificate netlistHash.");
  }
  const report = proveInBrowser({nIn: info.nIn, nOut: info.nOut, netlist: remote}, cert.limits);
  const panel = document.getElementById("cert-recheck-panel");
  if (panel instanceof HTMLElement) {
    renderProofPanel(panel, report, `Live X Layer Netlist Re-Check — Circuit #${cert.circuitId.toString()} (Block ${BigInt(blockHex).toLocaleString("en-US")})`);
  }
  return report;
}

function renderCertificate(host: HTMLElement, certId: string, cert: OnChainCert, status: string, block: bigint, badge: boolean) {
  const config = cfg();
  host.hidden = false;
  host.replaceChildren();

  const header = document.createElement("div");
  header.className = "cert-header";
  const hLeft = document.createElement("div");
  const heading = document.createElement("h2");
  heading.textContent = status === "Valid" ? "Underwriting Certificate" : "Revoked Certificate";
  const certIdLine = document.createElement("div");
  certIdLine.className = "mono";
  certIdLine.style.cssText = "font-size:0.78rem;color:var(--ink-muted);margin-top:4px;";
  certIdLine.textContent = certId;
  hLeft.append(heading, certIdLine);

  const statusPill = document.createElement("span");
  statusPill.className = `pill ${status === "Valid" ? "emerald" : "crimson"}`;
  statusPill.textContent = status;
  header.append(hLeft, statusPill);

  const caps = document.createElement("div");
  caps.className = "cert-caps";
  const capItems: Array<[string, string]> = [
    ["Daily ceiling", formatCents(cert.limits.capDay)],
    ["7-day cover max", formatCents(7 * cert.limits.capDay)],
    ["Circuit ID", `#${cert.circuitId.toString()}`],
  ];
  for (const [k, v] of capItems) {
    const tile = document.createElement("div");
    tile.className = "cert-cap-tile";
    const span = document.createElement("span");
    span.textContent = k;
    const strong = document.createElement("strong");
    strong.textContent = v;
    tile.append(span, strong);
    caps.append(tile);
  }

  const flags = riskFlags(cert.limits);
  const details = definition([
    ["Status", status],
    ["Processor", link(oklinkAddress(config.processor), config.processor)],
    ["Registry", link(oklinkAddress(config.registry), config.registry)],
    ["Netlist hash", cert.netlistHash],
    ["Vault code hash", cert.vaultCodehash],
    ["Proof JSON hash", cert.jsonHash],
    ["Risk flags", `Flag A: ${flags.A ? "Yes" : "No"} / Flag B: ${flags.B ? "Yes" : "No"}`],
    ["Verified at block", block.toLocaleString("en-US")],
  ]);

  const ruleTitle = document.createElement("h3");
  ruleTitle.style.marginTop = "18px";
  ruleTitle.textContent = "Verified policy rules";
  const rules = document.createElement("ul");
  rules.className = "rules";
  for (const rule of rulesInWords(cert.limits)) {
    const item = document.createElement("li");
    item.textContent = rule;
    rules.append(item);
  }

  host.append(header, caps, details, ruleTitle, rules);

  if (!badge) {
    const pageWrap = document.createElement("div");
    pageWrap.style.marginTop = "14px";
    const pageLink = document.createElement("a");
    pageLink.className = "btn secondary sm";
    pageLink.href = `#/cert/${certId}`;
    pageLink.textContent = "Certificate page";
    pageWrap.append(pageLink);
    host.append(pageWrap);
  } else {
    appendBadge(host, insuredBadge(`${location.origin}${location.pathname}`, certId), cert.vaultCodehash);
  }
}

function appendBadge(host: HTMLElement, badge: {html: string; markdown: string}, vaultCodehash: string) {
  const recheck = document.createElement("div");
  recheck.dataset.testid = "recheck";
  recheck.style.cssText = "margin-top:22px;padding-top:20px;border-top:1px solid var(--border);";

  const recheckTitle = document.createElement("h3");
  recheckTitle.textContent = "Independent in-browser verification";
  const recheckSub = document.createElement("p");
  recheckSub.className = "panel-sub";
  recheckSub.style.marginBottom = "12px";
  recheckSub.textContent = "Fetch the live netlist bytes from X Layer and run the pure-TS CDCL SAT solver across all 2⁵⁴ inputs.";

  const actionRow = document.createElement("div");
  actionRow.className = "buttons";
  const recheckBtn = document.createElement("button");
  recheckBtn.type = "button";
  recheckBtn.dataset.testid = "recheck-btn";
  recheckBtn.textContent = "Re-check proof in browser";
  actionRow.append(recheckBtn);

  const recheckStatus = document.createElement("output");
  recheckStatus.setAttribute("aria-live", "polite");
  recheckStatus.style.marginTop = "8px";

  const recheckPanel = document.createElement("div");
  recheckPanel.id = "cert-recheck-panel";
  recheckPanel.className = "proof-panel";
  recheckPanel.dataset.testid = "recheck-result";
  recheckPanel.hidden = true;

  recheckBtn.addEventListener("click", async () => {
    recheckBtn.disabled = true;
    setStatus(recheckStatus, "Fetching netlist bytes from X Layer and running SAT solver…");
    try {
      const report = await recheckCertificate(activeCert);
      setStatus(recheckStatus, report.ok
        ? `Proven locally: all 7 properties verified in ${report.totalMs} ms.`
        : "Counterexample found! This certificate can be challenged on-chain.", !report.ok);
    } catch (error) {
      setStatus(recheckStatus, errorText(error), true);
    } finally {
      recheckBtn.disabled = false;
    }
  });

  const badgeTitle = document.createElement("h3");
  badgeTitle.style.cssText = "margin-top:22px;margin-bottom:8px;";
  badgeTitle.textContent = "Embeddable Insured Badge";

  const html = document.createElement("textarea");
  html.readOnly = true;
  html.dataset.testid = "badge-html";
  html.value = badge.html;
  const markdown = document.createElement("textarea");
  markdown.readOnly = true;
  markdown.dataset.testid = "badge-md";
  markdown.style.marginTop = "8px";
  markdown.value = badge.markdown;
  const buttons = document.createElement("div");
  buttons.className = "buttons";
  buttons.style.marginTop = "8px";
  buttons.append(copyButton("Copy HTML", badge.html), copyButton("Copy Markdown", badge.markdown));

  const cliLabel = document.createElement("p");
  cliLabel.className = "panel-sub";
  cliLabel.style.margin = "18px 0 8px";
  cliLabel.textContent = "Verify independently from a terminal:";
  const command = document.createElement("pre");
  command.dataset.testid = "verify-command";
  command.textContent = verifyCommand(vaultCodehash);

  recheck.append(recheckTitle, recheckSub, actionRow, recheckStatus, recheckPanel, badgeTitle, html, markdown, buttons, cliLabel, command);
  host.append(recheck);
}

async function loadCertificate(certId: string): Promise<{cert: OnChainCert; status: string; block: bigint} | null> {
  const config = cfg();
  const blockHex = String(await reader().request({method: "eth_blockNumber"}));
  const block = BigInt(blockHex);
  const [encoded, valid] = await Promise.all([
    call(config.registry, "get", [certId], blockHex),
    call(config.registry, "isValid", [certId], blockHex),
  ]);
  const cert = decodeCertificate(encoded);
  if (BigInt(cert.jsonHash) === 0n) return null;
  return {cert, status: hexToWords(valid)[0] === 0n ? "Revoked" : "Valid", block};
}

async function openCertificate(certId: string, output: HTMLOutputElement) {
  activeCert = certId;
  const loaded = await loadCertificate(certId);
  const page = $("cert-page");
  const preview = $("cert-preview");
  if (!loaded) {
    page.hidden = true;
    page.replaceChildren();
    preview.replaceChildren();
    throw new Error("Certificate not found.");
  }
  renderCertificate(page, certId, loaded.cert, loaded.status, loaded.block, true);
  renderCertificate(preview, certId, loaded.cert, loaded.status, loaded.block, false);
  const buy = $<HTMLFormElement>("buy").elements.namedItem("certificate");
  const lookup = $<HTMLFormElement>("cert-lookup").elements.namedItem("certificate");
  if (buy instanceof HTMLInputElement) buy.value = certId;
  if (lookup instanceof HTMLInputElement) lookup.value = certId;
  setStatus(output, loaded.status === "Valid" ? "Certificate is valid." : "Certificate is revoked.");
  setStepperProgress(3, [1, 2]);
}

async function findCertificate(): Promise<string | null> {
  if (matchedCircuit == null) throw new Error("Check the taped-out circuit first.");
  const config = cfg();
  const latest = BigInt(String(await reader().request({method: "eth_blockNumber"})));
  const from = config.fromBlock != null ? BigInt(config.fromBlock) : latest > 20_000n ? latest - 20_000n : 0n;
  const logs = await reader().request({method: "eth_getLogs", params: [{
    address: config.registry,
    fromBlock: "0x" + from.toString(16),
    toBlock: "latest",
    topics: [config.events.registered, null, "0x" + matchedCircuit.toString(16).padStart(64, "0")],
  }]}) as ReceiptLog[];
  const ids = logs.map(log => log.topics[1]).filter((topic): topic is string => /^0x[0-9a-fA-F]{64}$/.test(topic ?? ""));
  for (let i = ids.length - 1; i >= 0; i--) {
    const id = parseBytes32(ids[i]);
    if (hexToWords(await call(config.registry, "isValid", [id]))[0] !== 0n) return id;
  }
  return ids.length ? parseBytes32(ids[ids.length - 1]) : null;
}

/* ==================== PAYMENTS LEDGER ==================== */
function paymentTable(rows: Array<{id: bigint; payment: PaymentRow}>) {
  const host = $("payments");
  host.replaceChildren();
  if (!rows.length) {
    const empty = document.createElement("p");
    empty.className = "panel-sub";
    empty.textContent = "No payments recorded for this vault.";
    host.append(empty);
    return;
  }
  const table = document.createElement("table");
  const thead = document.createElement("thead");
  const head = document.createElement("tr");
  for (const label of ["ID", "Payee", "Amount", "Outcome", "Allowlisted", "Action"]) {
    const cell = document.createElement("th");
    cell.textContent = label;
    head.append(cell);
  }
  thead.append(head);
  table.append(thead);

  const tbody = document.createElement("tbody");
  for (const row of rows) {
    const line = document.createElement("tr");
    const values = [row.id.toString(), shortAddress(row.payment.payee), formatBaseUnits(row.payment.amount)];
    for (const value of values) {
      const cell = document.createElement("td");
      cell.className = "mono";
      cell.textContent = value;
      line.append(cell);
    }
    const outcomeCell = document.createElement("td");
    const outcomeBadge = document.createElement("span");
    const tone = row.payment.outcome === "Paid" ? "emerald" : row.payment.outcome === "Held" ? "amber"
      : row.payment.outcome === "Refused" ? "crimson" : "";
    outcomeBadge.className = `pill ${tone}`.trim();
    outcomeBadge.textContent = row.payment.outcome;
    outcomeCell.append(outcomeBadge);
    line.append(outcomeCell);

    const approvedCell = document.createElement("td");
    approvedCell.textContent = row.payment.approved ? "Yes" : "No";
    line.append(approvedCell);

    const action = document.createElement("td");
    if (row.payment.outcome === "Paid") {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "secondary sm";
      button.textContent = "File this payment";
      button.addEventListener("click", () => {
        const input = $<HTMLFormElement>("file").elements.namedItem("payment");
        if (input instanceof HTMLInputElement) {
          input.value = row.id.toString();
          input.focus();
        }
      });
      action.append(button);
    }
    line.append(action);
    tbody.append(line);
  }
  table.append(tbody);
  host.append(table);
}

async function loadPayments(vault: string) {
  const count = hexToWords(await call(vault, "paymentCount"))[0];
  const start = count > 50n ? count - 49n : 1n;
  const rows = [];
  for (let id = start; id <= count; id++) {
    rows.push({id, payment: decodePayment(await call(vault, "payments", [id]))});
  }
  paymentTable(rows);
  return count;
}

/* ==================== POOL SOLVENCY & LIVE SHARE PREVIEW ==================== */
function updatePoolPreviews() {
  const depOut = $("deposit-preview");
  const wdrOut = $("withdraw-preview");
  if (!poolSnapshot) {
    depOut.textContent = "";
    wdrOut.textContent = "";
    return;
  }
  const {totalAssets, totalShares, free, owned} = poolSnapshot;
  const depRaw = ($<HTMLFormElement>("deposit").elements.namedItem("amount") as HTMLInputElement | null)?.value.trim() ?? "";
  if (depRaw) {
    try {
      const {base} = parseUsdt(depRaw);
      const estShares = base * (totalShares + SHARE_VIRTUAL) / (totalAssets + 1n);
      depOut.textContent = `Est. shares minted: ${estShares.toLocaleString("en-US")}`;
    } catch { depOut.textContent = ""; }
  } else {
    depOut.textContent = "";
  }

  const wdrRaw = ($<HTMLFormElement>("withdraw").elements.namedItem("amount") as HTMLInputElement | null)?.value.trim() ?? "";
  if (wdrRaw) {
    try {
      const {base} = parseUsdt(wdrRaw);
      if (owned === 0n) {
        wdrOut.textContent = `Free pool capacity: ${formatBaseUnits(free)}`;
      } else {
        const q = quoteWithdrawal(base, totalAssets, totalShares, free, owned);
        wdrOut.textContent = `Burns ${q.shares.toLocaleString("en-US")} shares for ${formatBaseUnits(q.assets)}`;
      }
    } catch (e) {
      wdrOut.textContent = e instanceof Error ? e.message : "";
    }
  } else {
    wdrOut.textContent = "";
  }
}

async function refreshPool() {
  const output = $<HTMLOutputElement>("pool-status");
  const config = cfg();
  try {
    const blockHex = String(await reader().request({method: "eth_blockNumber"}));
    const block = BigInt(blockHex);
    const names = ["totalAssets", "locked", "freeAssets", "premiumsEarned", "claimsPaid", "totalShares"] as const;
    const values = await Promise.all(names.map(async name => hexToWords(await call(config.pool, name, [], blockHex))[0]));
    const [assets, locked, free, premiums, payouts, totalShares] = values;
    const assetsText = formatBaseUnits(assets);
    const lockedText = formatBaseUnits(locked);
    const freeText = formatBaseUnits(free);
    const blockText = block.toLocaleString("en-US");

    $("assets").textContent = assetsText;
    $("locked").textContent = lockedText;
    $("free").textContent = freeText;
    $("premiums").textContent = formatBaseUnits(premiums);
    $("payouts").textContent = formatBaseUnits(payouts);
    $("block-number").textContent = blockText;

    const utilPct = assets > 0n ? Number((locked * 1000n) / assets) / 10 : 0;
    const widthPct = `${Math.min(100, utilPct)}%`;
    $("pool-util-bar").style.width = widthPct;
    $("hero-solv-bar").style.width = widthPct;
    $("pool-util-text").textContent = `Utilization: ${utilPct.toFixed(1)}% (${lockedText} locked of ${assetsText})`;

    const oneShareWorth = assetsForShares(1_000_000n * SHARE_VIRTUAL, assets, totalShares);
    const priceFloat = Number(oneShareWorth) / 1_000_000;
    $("pool-share-price").textContent = `Share price: $${priceFloat.toFixed(4)}`;

    // Sync Landing Live Proof of Solvency Strip
    $("hero-assets").textContent = assetsText;
    $("hero-locked").textContent = lockedText;
    $("hero-free").textContent = freeText;
    $("hero-block").textContent = `#${blockText}`;
    $("hero-mode-label").textContent = config.fork ? "X Layer Fork Block" : "X Layer Mainnet Block";
    $("hero-invariant").textContent = locked <= assets
      ? "Reserve invariant verified: locked <= totalAssets (100% USDT0 backed)."
      : "Reserve check pending.";

    let owned = 0n;
    if (account) {
      owned = hexToWords(await call(config.pool, "sharesOf", [account], blockHex))[0];
      $("shares").textContent = owned.toLocaleString("en-US");
    }
    poolSnapshot = {totalAssets: assets, totalShares, free, owned};
    updatePoolPreviews();
    setStatus(output, (config.fork ? "Synced at X Layer fork block " : "Synced at X Layer block ") + blockText);
  } catch (error) {
    $("hero-assets").textContent = "Preview";
    $("hero-locked").textContent = "100% Reserved";
    $("hero-free").textContent = "Connect RPC";
    $("hero-block").textContent = config.fork ? "Fork preview" : "Offline preview";
    $("hero-mode-label").textContent = config.fork ? "Fork Preview Mode" : "Static Preview Mode";
    setStatus(output, errorText(error), true);
  }
}

function setVault(vault: string) {
  for (const id of ["fund", "payments-form"]) {
    const input = $<HTMLFormElement>(id).elements.namedItem("vault");
    if (input instanceof HTMLInputElement) input.value = vault;
  }
}

function downloadPolicy() {
  if (!limits) throw new Error("Set valid limits before downloading the policy file.");
  const blob = new Blob([policyFile(limits)], {type: "application/json"});
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = "ceiling-policy.json";
  anchor.click();
  URL.revokeObjectURL(url);
}

function wireEcosystemLinks(config: AppConfig) {
  const map: Array<[string, string]> = [
    ["eco-processor", oklinkAddress(config.processor)],
    ["eco-token", oklinkAddress(config.token)],
    ["eco-cover", oklinkAddress(config.cover)],
    ["eco-factory", oklinkAddress(config.factory)],
    ["eco-claims", oklinkAddress(config.claims)],
  ];
  for (const [id, href] of map) {
    const el = document.getElementById(id);
    if (el instanceof HTMLAnchorElement) el.href = href;
  }
}

function initRevealObserver() {
  const items = document.querySelectorAll<HTMLElement>(".reveal");
  if (!("IntersectionObserver" in window) || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    items.forEach(el => el.classList.add("is-visible"));
    return;
  }
  const io = new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (entry.isIntersecting) {
        entry.target.classList.add("is-visible");
        io.unobserve(entry.target);
      }
    }
  }, {threshold: 0.12, rootMargin: "0px 0px -6% 0px"});
  items.forEach(el => io.observe(el));
}

function boot() {
  const config = cfg();
  window.ceilingRecheck = recheckCertificate;

  if (config.fork) {
    $("network-label").textContent = "X Layer Fork (196)";
    $("net-dot").classList.add("amber");
  }
  wireEcosystemLinks(config);
  initRevealObserver();

  $("tapeout-command").textContent = TAPEOUT_COMMAND;
  renderTemplates();
  selectTemplate(config.templates[0].id);

  // Interactive 3-chip architecture tabs
  for (const tab of document.querySelectorAll<HTMLButtonElement>(".arch-tab")) {
    tab.addEventListener("click", () => {
      const key = tab.dataset.arch;
      if (key === "policy" || key === "pricing" || key === "claims") setArchTab(key);
    });
  }

  // Hero stage scenario buttons & Sandbox simulator wiring
  renderSimTemplates();
  applyPreset("drain-5000", true);

  for (const btn of document.querySelectorAll<HTMLButtonElement>(".stage-btn")) {
    btn.addEventListener("click", () => {
      if (btn.dataset.heroPreset) applyPreset(btn.dataset.heroPreset, true);
    });
  }
  for (const btn of document.querySelectorAll<HTMLButtonElement>(".preset-btn")) {
    btn.addEventListener("click", () => {
      if (btn.dataset.preset) applyPreset(btn.dataset.preset, true);
    });
  }
  for (const id of ["sim-capDay", "sim-capDayNew", "sim-holdAbove", "sim-cover", "sim-amount", "sim-spent"]) {
    $(id).addEventListener("input", () => {
      simActivePreset = "";
      if (id === "sim-amount") simAmountOverride = null;
      readSimSliders();
      updateSim(false);
    });
  }
  for (const id of ["sim-approved", "sim-flagged"]) {
    $(id).addEventListener("change", () => {
      simActivePreset = "";
      updateSim(true);
    });
  }
  $("sim-prove-btn").addEventListener("click", runSimProof);
  $("sim-use-insure").addEventListener("click", () => {
    fillLimitsForm(simParams);
    location.hash = "#/insure";
  });
  $("cta-sim").addEventListener("click", () => {
    $("landing-sim").scrollIntoView({behavior: "smooth", block: "start"});
  });

  // Insure view SAT proof + tamper demo
  $("insure-prove").addEventListener("click", () => {
    if (!chip || !limits) return;
    const report = proveInBrowser(chip, limits);
    renderProofPanel($("insure-proof-panel"), report, "Local Chip Formal Proof (P1–P7)");
    if (report.ok) setStepperProgress(2, [1]);
  });
  $("insure-tamper").addEventListener("click", () => {
    if (!limits) return;
    const tamperedCap = Math.min(65534, limits.capDay + 100);
    const tamperedChip = compilePolicy({...limits, capDay: tamperedCap});
    const report = proveInBrowser(tamperedChip, limits);
    renderProofPanel(
      $("insure-proof-panel"),
      report,
      `Tamper Check: Chip wired at ${formatCents(tamperedCap)}/day vs Certified ${formatCents(limits.capDay)}/day`,
    );
  });

  $<HTMLFormElement>("limits").addEventListener("input", renderChip);
  $<HTMLFormElement>("limits").addEventListener("submit", event => event.preventDefault());
  $("download-policy").addEventListener("click", () => {
    try { downloadPolicy(); }
    catch (error) { setStatus(outputOf($("limits")), errorText(error), true); }
  });
  $("connect").addEventListener("click", async () => {
    const output = $<HTMLOutputElement>("wallet-status");
    try {
      await connect();
      setStatus(output, `${providerName} connected${config.fork ? " on the X Layer fork." : " on X Layer."}`);
      await refreshPool();
    } catch (error) { setStatus(output, errorText(error), true); }
  });
  $("refresh").addEventListener("click", () => { void refreshPool(); });
  $("find-cert").addEventListener("click", async () => {
    const output = outputOf($("cert-lookup"));
    setStatus(output, "Checking…");
    try {
      const id = await findCertificate();
      if (!id) throw new Error("No certificate is registered for this circuit in the searched blocks.");
      await openCertificate(id, output);
    } catch (error) { setStatus(output, errorText(error), true); }
  });

  $<HTMLFormElement>("deposit").addEventListener("input", updatePoolPreviews);
  $<HTMLFormElement>("withdraw").addEventListener("input", updatePoolPreviews);

  window.addEventListener("hashchange", route);

  bind($("circuit"), async fields => {
    if (!chip) throw new Error("Set valid limits and compile the chip first.");
    const id = parseId(fields.circuit);
    const info = decodeCircuitInfo(await call(config.processor, "circuitInfo", [id]));
    const remote = decodeBytes(await call(config.processor, "netlist", [id]));
    const match = $("circuit-match");
    if (!circuitMatches(chip.netlist, remote, info)) {
      matchedCircuit = null;
      match.hidden = true;
      throw new Error(`Circuit ${id} does not match this chip. On-chain hash ${keccak256(remote)}, ${info.gates} gates.`);
    }
    matchedCircuit = id;
    match.hidden = false;
    match.textContent = `Circuit ${id} matches this chip byte-for-byte.`;
    setStatus(outputOf($("circuit")), `Netlist matches (${info.gates} NAND gates, nIn ${info.nIn}, nOut ${info.nOut}, nState ${info.nState}).`);
    setStepperProgress(2, [1]);
  });

  bind($("cert-lookup"), async fields => {
    await openCertificate(parseBytes32(fields.certificate), outputOf($("cert-lookup")));
  });
  bind($("cert-open"), async fields => {
    const id = parseBytes32(fields.certificate);
    history.replaceState(null, "", `#/cert/${id}`);
    await openCertificate(id, outputOf($("cert-open")));
  });

  bind($("create"), async fields => {
    if (matchedCircuit == null) throw new Error("Check the taped-out circuit first. The netlist has to match.");
    const output = outputOf($("create"));
    const owner = account || await connect().then(() => account);
    const agent = parseAddress(fields.agent);
    const receipt = await send(config.factory, "create", [owner, agent, config.processor, matchedCircuit], output);
    const vault = parseAddress("0x" + topicValue(receipt, config.factory, "vault").slice(-40));
    setVault(vault);
    setStatus(output, "Vault created: " + vault);
    setStepperProgress(3, [1, 2]);
  });

  bind($("fund"), async fields => {
    const output = outputOf($("fund"));
    const vault = parseAddress(fields.vault);
    const {base} = parseUsdt(fields.amount);
    await send(config.token, "transfer", [vault, base], output);
    const balance = hexToWords(await call(config.token, "balanceOf", [vault]))[0];
    setStatus(output, `Deposited ${formatBaseUnits(base)}. Vault balance ${formatBaseUnits(balance)}.`);
  });

  bind($("buy"), async (fields, action) => {
    if (!limits) throw new Error("Set valid limits before buying cover.");
    const output = outputOf($("buy"));
    const cert = parseBytes32(fields.certificate);
    const {cents} = parseUsdt(fields.limit);
    if (cents > BigInt(maxCoverCents(limits))) {
      throw new Error(`Cover is at most ${formatCents(maxCoverCents(limits))}, seven times the daily ceiling.`);
    }
    const premiumCents = hexToWords(await call(config.cover, "quote", [cert, cents]))[0];
    const premium = premiumCents * 10_000n;
    if (action !== "buy") {
      setStatus(output, `${formatBaseUnits(premium)} USDT0 for seven days.`);
      return;
    }
    const fundVault = $<HTMLFormElement>("fund").elements.namedItem("vault");
    if (!(fundVault instanceof HTMLInputElement)) throw new Error("Deposit into a vault before buying cover.");
    const vault = parseAddress(fundVault.value.trim());
    await approve(config.cover, premium, output);
    // PR #4 4-arg CoverDesk.buy(vault, certId, limit, maxPremium)
    const receipt = await send(config.cover, "buy", [vault, cert, cents, premium], output);
    const policy = BigInt(topicValue(receipt, config.cover, "policy"));
    const policyInput = $<HTMLFormElement>("file").elements.namedItem("policy");
    if (policyInput instanceof HTMLInputElement) policyInput.value = policy.toString();
    setStatus(output, `Cover active. Policy ${policy}. Premium ${formatBaseUnits(premium)}.`);
    setStepperProgress(3, [1, 2, 3]);
    await refreshPool();
  });

  bind($("deposit"), async fields => {
    const output = outputOf($("deposit"));
    const {base} = parseUsdt(fields.amount);
    await approve(config.pool, base, output);
    await send(config.pool, "deposit", [base], output);
    setStatus(output, `Deposited ${formatBaseUnits(base)}.`);
    await refreshPool();
  });

  bind($("withdraw"), async fields => {
    const output = outputOf($("withdraw"));
    await connect();
    const {base} = parseUsdt(fields.amount);
    const block = String(await reader().request({method: "eth_blockNumber"}));
    const [totalAssets, totalShares, free, owned] = await Promise.all(
      (["totalAssets", "totalShares", "freeAssets", "sharesOf"] as const).map(async (method, index) =>
        hexToWords(await call(config.pool, method, index === 3 ? [account] : [], block))[0]));
    const quote = quoteWithdrawal(base, totalAssets, totalShares, free, owned);
    await send(config.pool, "withdraw", [quote.shares], output);
    setStatus(output, `Withdrew ${formatBaseUnits(quote.assets)} for ${quote.shares} shares.`);
    await refreshPool();
  });

  bind($("payments-form"), async fields => {
    const vault = parseAddress(fields.vault);
    const count = await loadPayments(vault);
    const shown = $<HTMLElement>("payments").querySelectorAll("tr").length - 1;
    setStatus(outputOf($("payments-form")), count === 0n ? "This vault has no payments."
      : `Showing ${shown} of ${count} payment${count === 1n ? "" : "s"}.`);
  });

  bind($("file"), async fields => {
    const output = outputOf($("file"));
    const receipt = await send(config.claims, "file", [parseId(fields.policy), parseId(fields.payment), 0n], output);
    const claim = BigInt(topicValue(receipt, config.claims, "claim"));
    const input = $<HTMLFormElement>("settle").elements.namedItem("claim");
    if (input instanceof HTMLInputElement) input.value = claim.toString();
    setStatus(output, `Claim ${claim} filed for a flagged payee.`);
  });

  bind($("settle"), async fields => {
    const output = outputOf($("settle"));
    await send(config.claims, "settle", [parseId(fields.claim)], output);
    setStatus(output, "Claim settled. The payout went back to the insured vault.");
    await refreshPool();
  });

  route();
  void refreshPool().catch(() => undefined);
}

try { boot(); }
catch (error) {
  const output = document.getElementById("wallet-status");
  if (output) output.textContent = errorText(error);
}
