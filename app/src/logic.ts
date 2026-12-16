import {
  compileClaims, compilePolicy, compilePricing, pack, packPolicy, policyParams, simulator, unpack,
  type Chip, type Policy,
} from "../../chips/index.js";

export type { Policy };

export interface Template {
  id: string;
  name: string;
  summary: string;
  params: Policy;
}

export interface AppConfig {
  chainId: 196;
  token: string;
  processor: string;
  factory: string;
  registry: string;
  cover: string;
  claims: string;
  pool: string;
  flags?: string;
  readRpc?: string;
  gatewayUrl?: string;
  enableGatewayHealth?: boolean;
  defaultCertId?: string;
  defaultVault?: string;
  defaultPolicyId?: number;
  pricingChip?: number;
  claimsChip?: number;
  policyChip?: number;
  /** Template id the live policy chip was compiled from (deployment certificate.template). */
  policyTemplate?: string;
  processorIndex?: string;
  dewebName?: string;
  dewebUrl?: string;
  dewebSha256?: string;
  dewebContainer?: string;
  fork: boolean;
  fromBlock?: string;
  templates: Template[];
  selectors: Record<string, string>;
  events: Record<string, string>;
}

export const DEFAULT_GATEWAY_URL = "https://gateway-production-26d85310.up.railway.app";

export const PARAM_KEYS = ["capTx", "capTxNew", "capDay", "capDayNew", "holdAbove", "hourStart", "hourEnd"] as const;
export const CENT_BASE_UNITS = 10_000n;
export const SHARE_VIRTUAL = 1_000_000_000_000n;
export const TAPEOUT_COMMAND = "npm run tapeout:mainnet -- --policy <file>";
export const OUTCOMES = ["Refused", "Paid", "Held", "Released"] as const;

export const CALLS = {
  create: "create(address,address,address,uint256)",
  isValid: "isValid(bytes32)",
  get: "get(bytes32)",
  quote: "quote(bytes32,uint32)",
  approve: "approve(address,uint256)",
  allowance: "allowance(address,address)",
  transfer: "transfer(address,uint256)",
  buy: "buy(address,bytes32,uint32,uint256)",
  deposit: "deposit(uint256)",
  withdraw: "withdraw(uint256)",
  sharesOf: "sharesOf(address)",
  totalShares: "totalShares()",
  file: "file(uint256,uint256,uint8)",
  settle: "settle(uint256)",
  totalAssets: "totalAssets()",
  locked: "locked()",
  freeAssets: "freeAssets()",
  premiumsEarned: "premiumsEarned()",
  claimsPaid: "claimsPaid()",
  circuitInfo: "circuitInfo(uint256)",
  netlist: "netlist(uint256)",
  paymentCount: "paymentCount()",
  payments: "payments(uint256)",
  owner: "owner()",
  flaggedAt: "flaggedAt(address)",
  paid: "paid(address,uint256)",
  policy: "policy(uint256)",
  claimRecord: "claims(uint256)",
  balanceOf: "balanceOf(address)",
  vaultCodehash: "vaultCodehash()",
  setAllowed: "setAllowed(address,bool)",
  setAgent: "setAgent(address)",
  release: "release(uint256)",
} as const;

export const EVENTS = {
  vault: "VaultCreated(address,address,address,uint256)",
  policy: "Bought(uint256,address,bytes32,uint32,uint256)",
  claim: "Filed(uint256,uint256,uint256,bytes32)",
  registered: "Registered(bytes32,uint256,bytes32)",
} as const;

const ADDRESS_KEYS = ["token", "processor", "factory", "registry", "cover", "claims", "pool"] as const;

export interface Eip1193 {
  request: (args: {method: string; params?: unknown[]}) => Promise<unknown>;
  on?: (event: string, listener: (value: unknown) => void) => void;
}

function template(id: string, name: string, summary: string, params: Policy): Template {
  return {id, name, summary, params: policyParams(params)};
}

/** Spec walkthrough templates, used when deployments/templates.json is not in the tree yet. */
export const builtinTemplates: Template[] = [
  template("api-buyer", "API buyer", "$5 a day to new APIs, holds payments over $10",
    {capTx: 2000, capTxNew: 500, capDay: 2000, capDayNew: 500, holdAbove: 1000, hourStart: 0, hourEnd: 24}),
  template("social-tipper", "Social tipper", "$10 a day to anyone, holds tips over $5",
    {capTx: 1000, capTxNew: 1000, capDay: 1000, capDayNew: 1000, holdAbove: 500, hourStart: 0, hourEnd: 24}),
  template("shopper", "Shopper", "$50 a day to new stores, no hold",
    {capTx: 10000, capTxNew: 5000, capDay: 10000, capDayNew: 5000, holdAbove: 65534, hourStart: 0, hourEnd: 24}),
  template("micro-cap", "Micro-cap demo", "$3/day, $2 new-payee, $2.50 hold · $6 cover / $0.50 wk",
    {capTx: 300, capTxNew: 200, capDay: 300, capDayNew: 200, holdAbove: 250, hourStart: 0, hourEnd: 24}),
];

let cachedPricing: {chip: Chip; evalChip: (input: Uint8Array) => Uint8Array} | null = null;
let cachedClaims: {chip: Chip; evalChip: (input: Uint8Array) => Uint8Array} | null = null;

function pricingRunner() {
  if (!cachedPricing) {
    const chip = compilePricing();
    cachedPricing = {chip, evalChip: simulator(chip)};
  }
  return cachedPricing;
}

function claimsRunner() {
  if (!cachedClaims) {
    const chip = compileClaims();
    cachedClaims = {chip, evalChip: simulator(chip)};
  }
  return cachedClaims;
}

export interface SimInput {
  amountCents: number;
  spentCents: number;
  spentNewCents: number;
  approved: boolean;
  hour: number;
  coverLimitCents: number;
  flagged: boolean;
}

export interface SimOutput {
  policyChip: Chip;
  policyGates: number;
  pricingGates: number;
  claimsGates: number;
  netlistHash: string;
  saturatedAmountCents: number;
  pay: boolean;
  hold: boolean;
  outcome: "Paid" | "Held" | "Refused";
  flags: {A: boolean; B: boolean};
  maxCover: number;
  coverLimitCents: number;
  weeklyPremiumCents: number;
  claimEligible: boolean;
  claimPayoutCents: number;
}

/** Asks the pricing chip for seven days of cover: its input and output words, and the premium in cents. */
export function quoteCover(params: Policy, coverCents: number) {
  const {chip, evalChip} = pricingRunner();
  const flags = riskFlags(params);
  const input = pack(BigInt(coverCents) | (flags.A ? 1n << 20n : 0n) | (flags.B ? 1n << 21n : 0n), 22);
  const output = evalChip(input);
  return {chip, input, output, cents: Number(unpack(output))};
}

export function simulateThreeChips(params: Policy, input: SimInput): SimOutput {
  const limits = policyParams(params);
  const policyChip = compilePolicy(limits);
  const evalPolicy = simulator(policyChip);
  const saturatedAmountCents = Math.min(Math.max(0, Math.round(input.amountCents)), 65535);
  const packedPolicy = packPolicy(
    saturatedAmountCents,
    Math.max(0, Math.round(input.spentCents)),
    Math.max(0, Math.round(input.spentNewCents)),
    input.approved,
    Math.min(23, Math.max(0, Math.round(input.hour))),
  );
  const policyBits = evalPolicy(packedPolicy)[0];
  const pay = (policyBits & 1) !== 0;
  const hold = (policyBits & 2) !== 0;
  const outcome: "Paid" | "Held" | "Refused" = pay ? "Paid" : hold ? "Held" : "Refused";

  const flags = riskFlags(limits);
  const maxCover = maxCoverCents(limits);
  const coverLimitCents = Math.min(Math.max(100, Math.round(input.coverLimitCents)), Math.max(100, maxCover));
  const pricing = quoteCover(limits, coverLimitCents);

  const claims = claimsRunner();
  const claimEligible = pay && !input.approved && input.flagged;
  const loss = pay ? saturatedAmountCents : 0;
  const facts = (pay ? 1 : 0) | 2 | (claimEligible ? 4 : 0);
  const claimsBits = BigInt(loss) | (BigInt(coverLimitCents) << 17n) | (BigInt(facts) << 37n);
  const claimPayoutCents = Number(unpack(claims.evalChip(pack(claimsBits, 44))));

  return {
    policyChip,
    policyGates: policyChip.netlist.length / 7,
    pricingGates: pricing.chip.netlist.length / 7,
    claimsGates: claims.chip.netlist.length / 7,
    netlistHash: keccak256(policyChip.netlist),
    saturatedAmountCents,
    pay,
    hold,
    outcome,
    flags,
    maxCover,
    coverLimitCents,
    weeklyPremiumCents: pricing.cents,
    claimEligible,
    claimPayoutCents,
  };
}

export function parseLimits(fields: Record<string, string>): Policy {
  const params = {} as Record<(typeof PARAM_KEYS)[number], number>;
  for (const key of PARAM_KEYS) {
    const raw = fields[key]?.trim() ?? "";
    if (!/^\d+$/.test(raw)) throw new RangeError(key.startsWith("hour") ? "Invalid hours" : "Invalid policy cap");
    params[key] = Number(raw);
  }
  return policyParams(params);
}

export function parseTemplates(value: unknown): Template[] {
  const rows = Array.isArray(value) ? value
    : value && typeof value === "object" && Array.isArray((value as {templates?: unknown}).templates)
      ? (value as {templates: unknown[]}).templates
      : null;
  if (!rows?.length) throw new Error("Expected a templates array");
  return rows.map((row, index) => {
    if (!row || typeof row !== "object") throw new Error(`Invalid template ${index}`);
    const item = row as Record<string, unknown>;
    const name = typeof item.name === "string" ? item.name : typeof item.title === "string" ? item.title : "";
    if (!name.trim()) throw new Error(`Template ${index} needs a name`);
    const id = typeof item.id === "string" && item.id.trim() ? item.id.trim()
      : name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
    const summary = typeof item.summary === "string" ? item.summary
      : typeof item.blurb === "string" ? item.blurb
      : typeof item.description === "string" ? item.description : "";
    const source = item.params && typeof item.params === "object" ? item.params as Record<string, unknown>
      : item.limits && typeof item.limits === "object" ? item.limits as Record<string, unknown>
      : item;
    const params = {} as Record<(typeof PARAM_KEYS)[number], number>;
    for (const key of PARAM_KEYS) {
      const number = source[key];
      if (typeof number !== "number" || !Number.isInteger(number)) {
        throw new Error(`Template ${name} has an invalid ${key}`);
      }
      params[key] = number;
    }
    return {id, name: name.trim(), summary: summary.trim(), params: policyParams(params)};
  });
}

export function formatCents(cents: number | bigint): string {
  const value = BigInt(cents);
  const negative = value < 0n;
  const abs = negative ? -value : value;
  const whole = abs / 100n;
  const frac = abs % 100n;
  const body = frac === 0n ? whole.toString() : `${whole}.${frac.toString().padStart(2, "0")}`;
  return `${negative ? "-" : ""}$${body}`;
}

export function formatBaseUnits(baseUnits: bigint): string {
  const negative = baseUnits < 0n;
  const abs = negative ? -baseUnits : baseUnits;
  const whole = abs / 1_000_000n;
  const fraction = (abs % 1_000_000n).toString().padStart(6, "0").replace(/0+$/, "").padEnd(2, "0");
  return `${negative ? "-" : ""}$${whole.toLocaleString("en-US")}.${fraction}`;
}

/** Pool shares carry 18 decimals (6 USDT0 decimals × SHARE_VIRTUAL); show whole shares with up to 4 decimals. */
export function formatShares(shares: bigint): string {
  const unit = 1_000_000n * SHARE_VIRTUAL;
  const whole = shares / unit;
  const fraction = ((shares % unit) * 10_000n / unit).toString().padStart(4, "0").replace(/0+$/, "");
  if (whole === 0n && !fraction && shares > 0n) return "<0.0001";
  return `${whole.toLocaleString("en-US")}${fraction ? `.${fraction}` : ""}`;
}

export function ceilingSentence(params: Policy): string {
  const limits = policyParams(params);
  return `This agent can never pay out more than ${formatCents(limits.capDay)} a day, or more than ${formatCents(limits.capDayNew)} a day to payees you haven't approved`;
}

export function riskFlags(params: Policy): {A: boolean; B: boolean} {
  const limits = policyParams(params);
  return {A: 4 * limits.capDayNew > limits.capDay, B: limits.holdAbove >= limits.capTx};
}

export function maxCoverCents(params: Policy): number {
  return 7 * policyParams(params).capDay;
}

/** Mirrors CoverDesk._buy: the reserve for a new policy must fit in the pool's free capital. */
export function assertCoverFits(limitCents: bigint, freeBase: bigint): void {
  const reserve = limitCents * CENT_BASE_UNITS;
  if (reserve > freeBase) {
    throw new Error(
      `Insufficient capital: cover of ${formatBaseUnits(reserve)} exceeds the pool's free ${formatBaseUnits(freeBase)}; you can buy up to ${formatBaseUnits(freeBase - freeBase % CENT_BASE_UNITS)}.`,
    );
  }
}

/** Share of pool assets locked behind live cover, in percent with one decimal (0 when the pool is empty). */
export function utilizationPct(locked: bigint, assets: bigint): number {
  return assets > 0n ? Number((locked * 1000n) / assets) / 10 : 0;
}

export interface ReserveState {
  /** locked / totalAssets in percent with one decimal; may exceed 100. */
  pct: number;
  /** The real ratio as text, e.g. "106.8%"; "n/a" when locked cover sits on an empty pool. */
  pctText: string;
  /** locked() > totalAssets(): the pool no longer backs every active cap. */
  underReserved: boolean;
  /** Short status: "Full reserve" or "Under-reserved". */
  status: string;
  /** Status with the real ratio, e.g. "Under-reserved · 106.8% locked". */
  label: string;
}

/** Reserve status of the pool from its own reads: under-reserved the moment locked exceeds totalAssets. */
export function reserveState(locked: bigint, assets: bigint): ReserveState {
  const underReserved = locked > assets;
  const pct = utilizationPct(locked, assets);
  const pctText = assets === 0n && locked > 0n ? "n/a" : `${pct.toFixed(1)}%`;
  const status = underReserved ? "Under-reserved" : "Full reserve";
  const label = underReserved ? `Under-reserved · ${pctText} locked` : `Full reserve · ${pctText} utilized`;
  return {pct, pctText, underReserved, status, label};
}

export interface ChipGates {
  /** Policy chip compiled from the certified template, or null when the template is unknown. */
  policy: number | null;
  pricing: number;
  claims: number;
  policyTemplate: string;
}

const DEFAULT_POLICY_TEMPLATE = "ultra-micro";

/** NAND counts of the three live chips, compiled here from the same sources TapeOut received. */
export function liveChipGates(config: {templates: Template[]; policyTemplate?: string}): ChipGates {
  const policyTemplate = config.policyTemplate ?? DEFAULT_POLICY_TEMPLATE;
  const tpl = config.templates.find(item => item.id === policyTemplate);
  return {
    policy: tpl ? compilePolicy(policyParams(tpl.params)).netlist.length / 7 : null,
    pricing: pricingRunner().chip.netlist.length / 7,
    claims: claimsRunner().chip.netlist.length / 7,
    policyTemplate,
  };
}

export function rulesInWords(params: Policy): string[] {
  const limits = policyParams(params);
  const hours = limits.hourStart === limits.hourEnd
    ? "The agent cannot pay at any hour."
    : `The agent can pay from ${limits.hourStart}:00 up to ${limits.hourEnd}:00 UTC.`;
  const hold = limits.holdAbove >= 65534
    ? "No payment waits for the owner."
    : `Payments above ${formatCents(limits.holdAbove)} wait for the owner and are outside cover.`;
  return [
    `Each payment is at most ${formatCents(limits.capTx)}.`,
    `Autonomous payouts are at most ${formatCents(limits.capDay)} per UTC day.`,
    `Payees you have not approved are limited to ${formatCents(limits.capTxNew)} per payment and ${formatCents(limits.capDayNew)} per UTC day.`,
    hours,
    hold,
    "A payment cannot both pay and wait.",
    "Owner withdrawals, owner-released payments, and allowlist changes are outside cover.",
  ];
}

export function policyFile(params: Policy): string {
  const limits = policyParams(params);
  return JSON.stringify(limits, null, 2) + "\n";
}

export function parseUsdt(value: string): {cents: bigint; base: bigint} {
  if (!/^\d+(\.\d{1,2})?$/.test(value)) throw new Error("Enter an amount with up to two decimal places.");
  const [whole, fractional = ""] = value.split(".");
  const cents = BigInt(whole) * 100n + BigInt(fractional.padEnd(2, "0"));
  if (cents === 0n || cents > 0xffffffffn) throw new Error("Enter a positive amount within the supported range.");
  return {cents, base: cents * CENT_BASE_UNITS};
}

export function parseAddress(value: string): string {
  if (!/^0x[0-9a-fA-F]{40}$/.test(value) || /^0x0{40}$/i.test(value)) {
    throw new Error("Enter a valid wallet or vault address.");
  }
  return "0x" + value.slice(2).toLowerCase();
}

export function parseBytes32(value: string): string {
  if (!/^0x[0-9a-fA-F]{64}$/.test(value)) throw new Error("Enter a 32-byte hex value.");
  return "0x" + value.slice(2).toLowerCase();
}

export function parseId(value: string): bigint {
  if (!/^\d+$/.test(value)) throw new Error("Enter a whole numeric ID.");
  const number = BigInt(value);
  if (number >= 1n << 256n) throw new Error("The ID is too large.");
  return number;
}

export function chainMessage(fork: boolean): string {
  return fork
    ? "Switch your wallet to the X Layer fork (chain 196)."
    : "Switch your wallet to X Layer (chain 196).";
}

export function pickProvider(sources: {
  ethereum?: {request?: Eip1193["request"]} | null;
  okxwallet?: {request?: Eip1193["request"]; ethereum?: {request?: Eip1193["request"]} | null} | null;
}): {name: string; provider: Eip1193} | null {
  const nested = sources.okxwallet?.ethereum;
  if (nested?.request) return {name: "OKX Wallet", provider: nested as Eip1193};
  if (sources.okxwallet?.request) return {name: "OKX Wallet", provider: sources.okxwallet as Eip1193};
  if (sources.ethereum?.request) return {name: "Browser wallet", provider: sources.ethereum as Eip1193};
  return null;
}

export function selectorMap(hash: (signature: string) => string): Record<string, string> {
  return mapTopics(CALLS, hash, topic => topic.slice(0, 10));
}

export function eventMap(hash: (signature: string) => string): Record<string, string> {
  return mapTopics(EVENTS, hash, topic => topic);
}

function mapTopics(signatures: Record<string, string>, hash: (signature: string) => string,
  format: (topic: string) => string): Record<string, string> {
  return Object.fromEntries(Object.entries(signatures).map(([key, signature]) => {
    const topic = hash(signature);
    if (!/^0x[0-9a-fA-F]{64}$/.test(topic)) throw new Error(`Invalid topic for ${signature}`);
    return [key, format(topic)];
  }));
}

export function encodeCall(selector: string, args: Array<string | bigint>): string {
  if (!/^0x[0-9a-fA-F]{8}$/.test(selector)) throw new Error("Invalid selector");
  const body = args.map(arg => {
    if (typeof arg === "bigint") {
      if (arg < 0n || arg >= 1n << 256n) throw new Error("Argument is out of range.");
      return arg.toString(16).padStart(64, "0");
    }
    const hex = arg.replace(/^0x/i, "");
    if (!/^[0-9a-fA-F]*$/.test(hex) || hex.length > 64) throw new Error("Argument is out of range.");
    return hex.padStart(64, "0");
  }).join("");
  return selector.toLowerCase() + body;
}

export function prepareConfig(raw: Record<string, unknown>, checksum: (address: string) => string,
  hash: (signature: string) => string, templates: Template[]): AppConfig {
  if (raw.chainId !== 196) throw new Error("Expected X Layer chain ID 196");
  const addresses = {} as Record<(typeof ADDRESS_KEYS)[number], string>;
  for (const key of ADDRESS_KEYS) {
    const value = raw[key];
    if (typeof value !== "string" || !value.trim()) throw new Error(`Missing ${key}`);
    const address = checksum(value);
    if (/^0x0+$/i.test(address)) throw new Error("Zero deployment address");
    addresses[key] = address;
  }
  let readRpc: string | undefined;
  if (raw.readRpc != null && raw.readRpc !== "") {
    if (typeof raw.readRpc !== "string") throw new Error("Invalid read RPC");
    const url = new URL(raw.readRpc);
    const local = url.protocol === "http:" && url.hostname === "127.0.0.1";
    if ((!local && url.protocol !== "https:") || url.username || url.password) {
      throw new Error("Expected a public HTTPS RPC or a loopback rehearsal RPC");
    }
    readRpc = url.href;
  }
  let gatewayUrl = DEFAULT_GATEWAY_URL;
  if (raw.gatewayUrl != null && raw.gatewayUrl !== "") {
    if (typeof raw.gatewayUrl !== "string") throw new Error("Invalid gateway URL");
    const url = new URL(raw.gatewayUrl);
    const local = url.protocol === "http:" && url.hostname === "127.0.0.1";
    if ((!local && url.protocol !== "https:") || url.username || url.password) {
      throw new Error("Expected a public HTTPS gateway URL or a loopback URL");
    }
    gatewayUrl = url.href.replace(/\/+$/, "");
  }
  let fromBlock: string | undefined;
  const rawFromBlock = raw.fromBlock ?? raw.deployBlock;
  if (rawFromBlock != null && rawFromBlock !== "") {
    if (typeof rawFromBlock !== "number" && typeof rawFromBlock !== "string") throw new Error("Invalid fromBlock");
    const block = BigInt(rawFromBlock);
    if (block < 0n) throw new Error("Invalid fromBlock");
    fromBlock = "0x" + block.toString(16);
  }
  let defaultCertId: string | undefined;
  if (raw.defaultCertId != null && raw.defaultCertId !== "") {
    if (typeof raw.defaultCertId !== "string") throw new Error("Invalid defaultCertId");
    defaultCertId = parseBytes32(raw.defaultCertId);
  }
  let defaultVault: string | undefined;
  if (raw.defaultVault != null && raw.defaultVault !== "") {
    if (typeof raw.defaultVault !== "string") throw new Error("Invalid defaultVault");
    defaultVault = checksum(raw.defaultVault);
    if (/^0x0+$/i.test(defaultVault)) throw new Error("Zero defaultVault");
  }
  let defaultPolicyId: number | undefined;
  if (raw.defaultPolicyId != null && raw.defaultPolicyId !== "") {
    const parsed = Number(raw.defaultPolicyId);
    if (!Number.isSafeInteger(parsed) || parsed < 1) throw new Error("Invalid defaultPolicyId");
    defaultPolicyId = parsed;
  }
  let flags: string | undefined;
  if (typeof raw.flags === "string" && raw.flags.trim()) {
    const address = checksum(raw.flags);
    if (!/^0x0+$/i.test(address)) flags = address;
  }
  const circuits = raw.circuits && typeof raw.circuits === "object" ? raw.circuits as Record<string, unknown> : null;
  const parseChipId = (val: unknown): number | undefined => {
    if (val == null || val === "") return undefined;
    const n = Number(val);
    return Number.isSafeInteger(n) && n >= 1 ? n : undefined;
  };
  const pricingChip = parseChipId(raw.pricingChip ?? circuits?.pricing);
  const claimsChip = parseChipId(raw.claimsChip ?? circuits?.claims);
  const policyChip = parseChipId(raw.policyChip ?? circuits?.policy);
  const dewebObj = raw.deweb && typeof raw.deweb === "object" ? raw.deweb as Record<string, unknown> : null;
  const processorIndex = typeof dewebObj?.processorIndex === "string" ? dewebObj.processorIndex : undefined;
  const dewebName = typeof dewebObj?.name === "string" ? dewebObj.name : undefined;
  const dewebUrl = typeof dewebObj?.gatewayUrl === "string" ? dewebObj.gatewayUrl : undefined;
  const dewebSha256 = typeof dewebObj?.sha256 === "string" ? dewebObj.sha256 : undefined;
  let dewebContainer: string | undefined;
  if (typeof dewebObj?.container === "string" && dewebObj.container.trim()) {
    const addr = checksum(dewebObj.container);
    if (!/^0x0+$/i.test(addr)) dewebContainer = addr;
  }
  if (!templates.length) throw new Error("Expected a templates array");
  const certObj = raw.certificate && typeof raw.certificate === "object" ? raw.certificate as Record<string, unknown> : null;
  const policyTemplate = typeof certObj?.template === "string" && certObj.template.trim() ? certObj.template.trim() : undefined;
  return {
    chainId: 196, ...addresses, flags, readRpc, gatewayUrl, enableGatewayHealth: false,
    defaultCertId, defaultVault, defaultPolicyId,
    pricingChip, claimsChip, policyChip, policyTemplate, processorIndex,
    dewebName, dewebUrl, dewebSha256, dewebContainer,
    fork: raw.fork === true, fromBlock, templates,
    selectors: selectorMap(hash), events: eventMap(hash),
  };
}

export function injectConfig(source: string, config: unknown): string {
  const marker = "/*__CEILING_CONFIG__*/ null";
  const json = JSON.stringify(config).replaceAll("<", "\\u003c").replaceAll(">", "\\u003e").replaceAll("&", "\\u0026");
  if (source.split(marker).length !== 2) throw new Error("Expected one deployment config marker");
  return source.replace(marker, () => json);
}

export function hexToWords(hex: string): bigint[] {
  const body = hex.replace(/^0x/i, "");
  if (body.length === 0 || body.length % 64 !== 0 || /[^0-9a-fA-F]/.test(body)) {
    throw new Error("No contract data returned.");
  }
  const words: bigint[] = [];
  for (let i = 0; i < body.length; i += 64) words.push(BigInt("0x" + body.slice(i, i + 64)));
  return words;
}

export function wordToAddress(word: bigint): string {
  return "0x" + (word & ((1n << 160n) - 1n)).toString(16).padStart(40, "0");
}

export function wordToBytes32(word: bigint): string {
  return "0x" + (word & ((1n << 256n) - 1n)).toString(16).padStart(64, "0");
}

export interface OnChainCert {
  circuitId: bigint;
  netlistHash: string;
  vaultCodehash: string;
  jsonHash: string;
  limits: Policy;
}

export function decodeCertificate(hex: string): OnChainCert {
  const words = hexToWords(hex);
  if (words.length < 11) throw new Error("Certificate data is incomplete.");
  return {
    circuitId: words[0],
    netlistHash: wordToBytes32(words[1]),
    vaultCodehash: wordToBytes32(words[2]),
    jsonHash: wordToBytes32(words[3]),
    limits: policyParams({
      capTx: Number(words[4]), capTxNew: Number(words[5]), capDay: Number(words[6]),
      capDayNew: Number(words[7]), holdAbove: Number(words[8]),
      hourStart: Number(words[9]), hourEnd: Number(words[10]),
    }),
  };
}

export interface PaymentRow {
  payee: string;
  timestamp: bigint;
  outcome: (typeof OUTCOMES)[number] | "Unknown";
  approved: boolean;
  amount: bigint;
  refunded: bigint;
  memo: string;
}

export function decodePayment(hex: string): PaymentRow {
  const words = hexToWords(hex);
  if (words.length < 7) throw new Error("Payment data is incomplete.");
  const outcome = Number(words[2]);
  return {
    payee: wordToAddress(words[0]), timestamp: words[1],
    outcome: OUTCOMES[outcome] ?? "Unknown", approved: words[3] !== 0n,
    amount: words[4], refunded: words[5], memo: wordToBytes32(words[6]),
  };
}

export function decodeCircuitInfo(hex: string): {nIn: number; nOut: number; nState: number; gates: number} {
  const words = hexToWords(hex);
  if (words.length < 4) throw new Error("Circuit info is incomplete.");
  return {nIn: Number(words[0]), nOut: Number(words[1]), nState: Number(words[2]), gates: Number(words[3])};
}

export function decodeBytes(hex: string): Uint8Array {
  const body = hex.replace(/^0x/i, "");
  if (body.length < 128 || body.length % 2 !== 0 || /[^0-9a-fA-F]/.test(body)) throw new Error("Netlist data is incomplete.");
  const offset = Number(BigInt("0x" + body.slice(0, 64)));
  if (offset !== 32) throw new Error("Unexpected netlist encoding.");
  const length = Number(BigInt("0x" + body.slice(64, 128)));
  if (!Number.isSafeInteger(length) || length < 0 || body.length < 128 + length * 2) {
    throw new Error("Truncated netlist.");
  }
  const out = new Uint8Array(length);
  for (let i = 0; i < length; i++) out[i] = Number.parseInt(body.slice(128 + i * 2, 130 + i * 2), 16);
  return out;
}

export function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
  if (left.length !== right.length) return false;
  let diff = 0;
  for (let i = 0; i < left.length; i++) diff |= left[i] ^ right[i];
  return diff === 0;
}

export function circuitMatches(local: Uint8Array, remote: Uint8Array,
  info: {nIn: number; nOut: number; nState: number; gates: number}): boolean {
  return info.nIn === 54 && info.nOut === 2 && info.nState === 0
    && info.gates === local.length / 7 && sameBytes(local, remote);
}

export function assetsForShares(shares: bigint, totalAssets: bigint, totalShares: bigint): bigint {
  if (shares < 0n || totalAssets < 0n || totalShares < 0n) throw new Error("Invalid pool amounts");
  return shares * (totalAssets + 1n) / (totalShares + SHARE_VIRTUAL);
}

export function quoteWithdrawal(wantBase: bigint, totalAssets: bigint, totalShares: bigint, free: bigint, owned: bigint):
  {shares: bigint; assets: bigint} {
  if (wantBase <= 0n) throw new Error("Enter a positive amount.");
  if (totalShares === 0n || owned === 0n) throw new Error("You have no pool shares.");
  if (free <= 0n) throw new Error("That amount is not free to withdraw.");
  const cap = wantBase < free ? wantBase : free;
  let shares = cap * (totalShares + SHARE_VIRTUAL) / (totalAssets + 1n);
  if (shares > owned) shares = owned;
  const assets = assetsForShares(shares, totalAssets, totalShares);
  if (shares === 0n || assets === 0n || assets > free || assets > wantBase) {
    throw new Error("That amount is not free to withdraw.");
  }
  return {shares, assets};
}

export function oklinkAddress(address: string): string {
  return `https://www.oklink.com/x-layer/address/${parseAddress(address)}`;
}

export function oklinkTx(txHash: string): string {
  return `https://www.oklink.com/x-layer/tx/${parseBytes32(txHash)}`;
}

export function verifyCommand(vaultCodehash: string): string {
  const hash = parseBytes32(vaultCodehash);
  return `npm run ceiling -- verify CERT.json --vault-codehash ${hash}`;
}

export function insuredBadge(pageUrl: string, certId: string): {html: string; markdown: string} {
  const id = parseBytes32(certId);
  const base = pageUrl.split("#")[0];
  if (/[\s"'<>]/.test(base)) throw new Error("Invalid certificate page URL");
  const href = `${base}#/cert/${id}`;
  const html = `<a href="${href}">Insured by Ceiling</a>`;
  return {html, markdown: `[Insured by Ceiling](${href})`};
}

const MASK = (1n << 64n) - 1n;
const ROT = [
  [0, 36, 3, 41, 18],
  [1, 44, 10, 45, 2],
  [62, 6, 43, 15, 61],
  [28, 55, 25, 21, 56],
  [27, 20, 39, 8, 14],
];
const RC = [
  0x0000000000000001n, 0x0000000000008082n, 0x800000000000808an, 0x8000000080008000n,
  0x000000000000808bn, 0x0000000080000001n, 0x8000000080008081n, 0x8000000000008009n,
  0x000000000000008an, 0x0000000000000088n, 0x0000000080008009n, 0x000000008000000an,
  0x000000008000808bn, 0x800000000000008bn, 0x8000000000008089n, 0x8000000000008003n,
  0x8000000000008002n, 0x8000000000000080n, 0x000000000000800an, 0x800000008000000an,
  0x8000000080008081n, 0x8000000000008080n, 0x0000000080000001n, 0x8000000080008008n,
];

function rotl(value: bigint, bits: number): bigint {
  if (bits === 0) return value & MASK;
  return ((value << BigInt(bits)) | (value >> BigInt(64 - bits))) & MASK;
}

function keccakF(state: bigint[]) {
  for (let round = 0; round < 24; round++) {
    const c = [0n, 0n, 0n, 0n, 0n];
    for (let x = 0; x < 5; x++) c[x] = state[x] ^ state[x + 5] ^ state[x + 10] ^ state[x + 15] ^ state[x + 20];
    const d = c.map((_, x) => c[(x + 4) % 5] ^ rotl(c[(x + 1) % 5], 1));
    const b = new Array<bigint>(25);
    for (let x = 0; x < 5; x++) {
      for (let y = 0; y < 5; y++) b[y + 5 * ((2 * x + 3 * y) % 5)] = rotl(state[x + 5 * y] ^ d[x], ROT[x][y]);
    }
    for (let x = 0; x < 5; x++) {
      for (let y = 0; y < 5; y++) {
        const i = x + 5 * y;
        state[i] = (b[i] ^ ((~b[((x + 1) % 5) + 5 * y]) & b[((x + 2) % 5) + 5 * y])) & MASK;
      }
    }
    state[0] = (state[0] ^ RC[round]) & MASK;
  }
}

export function keccak256(data: Uint8Array): string {
  const rate = 136;
  const padded = new Uint8Array(data.length + rate - (data.length % rate));
  padded.set(data);
  padded[data.length] ^= 0x01;
  padded[padded.length - 1] ^= 0x80;
  const state = Array<bigint>(25).fill(0n);
  for (let offset = 0; offset < padded.length; offset += rate) {
    for (let lane = 0; lane < rate / 8; lane++) {
      let value = 0n;
      for (let byte = 0; byte < 8; byte++) value |= BigInt(padded[offset + lane * 8 + byte]) << BigInt(8 * byte);
      state[lane] ^= value;
    }
    keccakF(state);
  }
  const out = new Uint8Array(32);
  for (let lane = 0; lane < 4; lane++) {
    let value = state[lane];
    for (let byte = 0; byte < 8; byte++) {
      out[lane * 8 + byte] = Number(value & 0xffn);
      value >>= 8n;
    }
  }
  return "0x" + [...out].map(byte => byte.toString(16).padStart(2, "0")).join("");
}

export function shortAddress(address: string): string {
  const parsed = parseAddress(address);
  return parsed.slice(0, 6) + "…" + parsed.slice(-4);
}
