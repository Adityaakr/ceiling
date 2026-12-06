import { compilePolicy, type Chip } from "../../chips/index.js";
import {
  type AppConfig, type Eip1193, type OnChainCert, type PaymentRow, type Policy, TAPEOUT_COMMAND,
  ceilingSentence, chainMessage, circuitMatches, decodeBytes, decodeCertificate, decodeCircuitInfo,
  decodePayment, encodeCall, formatBaseUnits, formatCents, hexToWords, insuredBadge, keccak256,
  maxCoverCents, oklinkAddress, parseAddress, parseBytes32, parseId, parseLimits, parseUsdt,
  pickProvider, policyFile, quoteWithdrawal, riskFlags, rulesInWords, shortAddress, verifyCommand,
} from "./logic.js";

declare global {
  interface Window {
    ethereum?: Eip1193;
    okxwallet?: Eip1193 & {ethereum?: Eip1193};
    ceilingRecheck?: (certId: string) => void | Promise<unknown>;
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

function show(name: "insure" | "pool" | "claims" | "cert") {
  for (const view of ["insure", "pool", "claims", "cert"]) $(`view-${view}`).hidden = view !== name;
  for (const link of document.querySelectorAll<HTMLAnchorElement>("nav a")) {
    const href = link.getAttribute("href") ?? "";
    const current = href === `#/${name}` || (name === "cert" && href.startsWith("#/cert"));
    if (current) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
  if (name === "pool") void refreshPool();
}

function route() {
  const hash = location.hash || "#/insure";
  const cert = /^#\/cert\/(0x[0-9a-fA-F]{64})$/.exec(hash);
  if (cert) {
    show("cert");
    const input = $<HTMLFormElement>("cert-open").elements.namedItem("certificate");
    if (input instanceof HTMLInputElement) input.value = cert[1];
    void openCertificate(parseBytes32(cert[1]), outputOf($("cert-open")));
    return;
  }
  if (hash === "#/pool" || hash === "#capital") show("pool");
  else if (hash === "#/claims" || hash === "#claim") show("claims");
  else if (hash === "#/cert" || hash === "#proof") show("cert");
  else show("insure");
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
  try {
    const params = currentLimits();
    chip = compilePolicy(params);
    matchedCircuit = null;
    $("circuit-match").hidden = true;
    sentence.textContent = ceilingSentence(params);
    gates.textContent = String(chip.netlist.length / 7);
    hash.textContent = keccak256(chip.netlist);
    const flags = riskFlags(params);
    risks.textContent = `Risk flag A ${flags.A ? "applies" : "does not apply"}. Risk flag B ${flags.B ? "applies" : "does not apply"}.`;
    max.textContent = `Cover can be at most ${formatCents(maxCoverCents(params))} for seven days, seven times the daily ceiling.`;
    setStatus(outputOf($("limits")), "Limits accepted.");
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

function selectTemplate(id: string) {
  const template = cfg().templates.find(item => item.id === id) ?? cfg().templates[0];
  const form = $<HTMLFormElement>("limits");
  for (const [key, value] of Object.entries(template.params)) {
    const input = form.elements.namedItem(key);
    if (input instanceof HTMLInputElement) input.value = String(value);
  }
  for (const button of $<HTMLElement>("template-list").querySelectorAll("button")) {
    button.setAttribute("aria-pressed", button.dataset.template === template.id ? "true" : "false");
  }
  renderChip();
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

function renderCertificate(host: HTMLElement, certId: string, cert: OnChainCert, status: string, block: bigint, badge: boolean) {
  const config = cfg();
  host.replaceChildren();
  const heading = document.createElement("h2");
  heading.textContent = status === "Valid" ? "Insured certificate" : "Certificate";
  const rules = document.createElement("ul");
  rules.className = "rules";
  for (const rule of rulesInWords(cert.limits)) {
    const item = document.createElement("li");
    item.textContent = rule;
    rules.append(item);
  }
  const flags = riskFlags(cert.limits);
  host.append(heading, definition([
    ["Status", status],
    ["Processor", link(oklinkAddress(config.processor), config.processor)],
    ["Registry", link(oklinkAddress(config.registry), config.registry)],
    ["Circuit ID", cert.circuitId.toString()],
    ["Netlist hash", cert.netlistHash],
    ["Vault code hash", cert.vaultCodehash],
    ["Proof JSON hash", cert.jsonHash],
    ["Daily ceiling", formatCents(cert.limits.capDay)],
    ["Weekly ceiling", formatCents(7 * cert.limits.capDay)],
    ["Risk flag A", flags.A ? "Yes" : "No"],
    ["Risk flag B", flags.B ? "Yes" : "No"],
    ["Read at block", block.toString()],
  ]));
  const ruleTitle = document.createElement("h3");
  ruleTitle.textContent = "Rules";
  host.append(ruleTitle, rules);
  const page = document.createElement("p");
  const pageLink = document.createElement("a");
  pageLink.href = `#/cert/${certId}`;
  pageLink.textContent = "Certificate page";
  page.append(pageLink);
  host.append(page);
  if (badge) appendBadge(host, insuredBadge(`${location.origin}${location.pathname}`, certId), cert.vaultCodehash);
}

function appendBadge(host: HTMLElement, badge: {html: string; markdown: string}, vaultCodehash: string) {
  const title = document.createElement("h3");
  title.textContent = "Insured badge";
  const html = document.createElement("textarea");
  html.readOnly = true;
  html.dataset.testid = "badge-html";
  html.value = badge.html;
  const markdown = document.createElement("textarea");
  markdown.readOnly = true;
  markdown.dataset.testid = "badge-md";
  markdown.value = badge.markdown;
  const buttons = document.createElement("div");
  buttons.className = "buttons";
  buttons.append(copyButton("Copy HTML", badge.html), copyButton("Copy Markdown", badge.markdown));
  const recheck = document.createElement("div");
  recheck.dataset.testid = "recheck";
  if (typeof window.ceilingRecheck === "function") {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = "Re-check";
    button.addEventListener("click", () => { void window.ceilingRecheck?.(activeCert); });
    recheck.append(button);
  } else {
    const command = document.createElement("pre");
    command.dataset.testid = "verify-command";
    command.textContent = verifyCommand(vaultCodehash);
    recheck.append(command);
  }
  host.append(title, html, markdown, buttons, recheck);
}

function copyButton(label: string, text: string): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "secondary";
  button.textContent = label;
  button.addEventListener("click", async () => {
    try { await navigator.clipboard.writeText(text); button.textContent = "Copied"; }
    catch { button.textContent = "Select the snippet to copy"; }
  });
  return button;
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

function paymentTable(rows: Array<{id: bigint; payment: PaymentRow}>) {
  const host = $("payments");
  host.replaceChildren();
  if (!rows.length) {
    const empty = document.createElement("p");
    empty.className = "lede";
    empty.textContent = "No payments recorded.";
    host.append(empty);
    return;
  }
  const table = document.createElement("table");
  const head = document.createElement("tr");
  for (const label of ["ID", "Payee", "Amount", "Outcome", "Approved", ""]) {
    const cell = document.createElement("th");
    cell.textContent = label;
    head.append(cell);
  }
  table.append(head);
  for (const row of rows) {
    const line = document.createElement("tr");
    const values = [row.id.toString(), row.payment.payee, formatBaseUnits(row.payment.amount), row.payment.outcome,
      row.payment.approved ? "Yes" : "No"];
    for (const value of values) {
      const cell = document.createElement("td");
      cell.textContent = value;
      line.append(cell);
    }
    const action = document.createElement("td");
    if (row.payment.outcome === "Paid") {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "secondary";
      button.textContent = "File this payment";
      button.addEventListener("click", () => {
        const input = $<HTMLFormElement>("file").elements.namedItem("payment");
        if (input instanceof HTMLInputElement) input.value = row.id.toString();
      });
      action.append(button);
    }
    line.append(action);
    table.append(line);
  }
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

async function refreshPool() {
  const output = $<HTMLOutputElement>("pool-status");
  try {
    const config = cfg();
    const blockHex = String(await reader().request({method: "eth_blockNumber"}));
    const block = BigInt(blockHex);
    const names = ["totalAssets", "locked", "freeAssets", "premiumsEarned", "claimsPaid"] as const;
    const values = await Promise.all(names.map(async name => hexToWords(await call(config.pool, name, [], blockHex))[0]));
    const [assets, locked, free, premiums, payouts] = values;
    $("assets").textContent = formatBaseUnits(assets);
    $("locked").textContent = formatBaseUnits(locked);
    $("free").textContent = formatBaseUnits(free);
    $("premiums").textContent = formatBaseUnits(premiums);
    $("payouts").textContent = formatBaseUnits(payouts);
    $("block-number").textContent = block.toLocaleString("en-US");
    if (account) {
      const shares = hexToWords(await call(config.pool, "sharesOf", [account], blockHex))[0];
      $("shares").textContent = shares.toString();
    }
    setStatus(output, (config.fork ? "X Layer fork block " : "X Layer block ") + block.toLocaleString("en-US"));
  } catch (error) { setStatus(output, errorText(error), true); }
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

function boot() {
  const config = cfg();
  if (config.fork) $("network").textContent = "TapeOut · X Layer fork";
  $("tapeout-command").textContent = TAPEOUT_COMMAND;
  renderTemplates();
  selectTemplate(config.templates[0].id);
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
    match.textContent = `✓ Circuit ${id} matches this chip.`;
    setStatus(outputOf($("circuit")), `Netlist matches. ${info.gates} NAND gates, nIn ${info.nIn}, nOut ${info.nOut}, nState ${info.nState}.`);
  });

  bind($("cert-lookup"), async fields => {
    await openCertificate(parseBytes32(fields.certificate), outputOf($("cert-lookup")));
  });
  bind($("cert-open"), async fields => {
    const id = parseBytes32(fields.certificate);
    history.replaceState(null, "", `#/cert/${id}`);
    await openCertificate(id, outputOf($("cert-open")));
  });

  bind($("create"), async (fields, _submitter) => {
    if (matchedCircuit == null) throw new Error("Check the taped-out circuit first. The netlist has to match.");
    const output = outputOf($("create"));
    const owner = account || await connect().then(() => account);
    const agent = parseAddress(fields.agent);
    const receipt = await send(config.factory, "create", [owner, agent, config.processor, matchedCircuit], output);
    const vault = parseAddress("0x" + topicValue(receipt, config.factory, "vault").slice(-40));
    setVault(vault);
    setStatus(output, "Vault created: " + vault);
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
    const receipt = await send(config.cover, "buy", [vault, cert, cents], output);
    const policy = BigInt(topicValue(receipt, config.cover, "policy"));
    const policyInput = $<HTMLFormElement>("file").elements.namedItem("policy");
    if (policyInput instanceof HTMLInputElement) policyInput.value = policy.toString();
    setStatus(output, `Cover active. Policy ${policy}. Premium ${formatBaseUnits(premium)}.`);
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
  if (location.hash === "#/pool" || location.hash === "#capital") void refreshPool();
  else void refreshPool().catch(() => undefined);
}

try { boot(); }
catch (error) {
  const output = document.getElementById("wallet-status");
  if (output) output.textContent = errorText(error);
}
