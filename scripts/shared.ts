import { Interface, JsonRpcProvider, getAddress, keccak256, toUtf8Bytes } from "ethers";

// Public X Layer constants. BEM's on-chain decimals() is 8, so 0.1 BEM (the
// createCPU fee) is 10_000_000 base units and 0.2 BEM is 20_000_000.
export const USDT0 = "0x779Ded0c9e1022225f8E0630b35a9b54bE713736";
export const BEM = "0x60e62Efa9405d6873C5deaBD4E6CC91c25363952";
export const FACTORY = "0x1f09DAeFA827f02CBb40967cc91b259763760761";
export const DEFAULT_RPC = "https://rpc.xlayer.tech";
export const CHAIN_ID = 196;
export const CENT = 10_000n;
export const OKB_DECIMALS = 18;
export const USDT_DECIMALS = 6;
export const MIN_DEPLOYER_OKB = decimalToBase("0.15", OKB_DECIMALS);
export const MIN_OWNER_USDT = decimalToBase("250", USDT_DECIMALS);
export const MIN_BEM_HUMAN = "0.2";
export const DEMO_LIMIT_CENTS = 14_000n;
export const DEMO_FUND_USDT = 20n;
export const POOL_SEED_USDT = 200n;

export const BUDGETS = {
  standard: {
    deployerOkb: "0.15",
    deployerBem: "0.2",
    ownerUsdt: "250",
    poolSeedUsdt: "200",
    limitCents: 14_000n,
    fundUsdt: "20",
  },
  micro: {
    deployerOkb: "0.1",
    deployerBem: "0.15",
    ownerUsdt: "10",
    poolSeedUsdt: "7",
    limitCents: 600n,
    fundUsdt: "2.5",
  },
} as const;
export type BudgetMode = keyof typeof BUDGETS;

export function parseBudget(value: string | undefined): BudgetMode {
  const mode = value ?? "standard";
  if (mode === "standard" || mode === "micro") return mode;
  throw new Error(`Unknown budget ${mode}. Use standard or micro`);
}
export const MAX_BLOCK_LAG_SECONDS = 180n;
export const MAX_CLOCK_SKEW_SECONDS = 30n;
export const OUTCOMES = ["refused", "paid", "held", "released"] as const;

export const ROLE_NAMES = ["deployer", "owner", "agent", "prover", "flagger", "flagger2",
  "reviewerA", "reviewerB", "reviewerC", "treasury"] as const;
export type RoleName = (typeof ROLE_NAMES)[number];
export type Roles = Record<RoleName, string>;

export const ROLE_ENV: Record<RoleName, string> = {
  deployer: "CEILING_DEPLOYER",
  owner: "CEILING_OWNER",
  agent: "CEILING_AGENT",
  prover: "CEILING_PROVER",
  flagger: "CEILING_FLAGGER",
  flagger2: "CEILING_FLAGGER_2",
  reviewerA: "CEILING_REVIEWER_A",
  reviewerB: "CEILING_REVIEWER_B",
  reviewerC: "CEILING_REVIEWER_C",
  treasury: "CEILING_TREASURY",
};

export const CHIP_NAMES = ["pricing", "claims", "policy"] as const;
export type ChipName = (typeof CHIP_NAMES)[number];
export const CHIP_SHAPE: Record<ChipName, { nIn: number; nOut: number }> = {
  pricing: { nIn: 22, nOut: 16 },
  claims: { nIn: 44, nOut: 16 },
  policy: { nIn: 54, nOut: 2 },
};

export const STAGES = ["all", "roles", "fund", "chips", "deploy", "pool", "insure"] as const;
export type StageName = (typeof STAGES)[number];

const certificateGet = {
  type: "function",
  name: "get",
  stateMutability: "view",
  inputs: [{ name: "certId", type: "bytes32" }],
  outputs: [{
    name: "",
    type: "tuple",
    components: [
      { name: "circuitId", type: "uint256" },
      { name: "netlistHash", type: "bytes32" },
      { name: "vaultCodehash", type: "bytes32" },
      { name: "jsonHash", type: "bytes32" },
      {
        name: "limits",
        type: "tuple",
        components: [
          { name: "capTx", type: "uint16" },
          { name: "capTxNew", type: "uint16" },
          { name: "capDay", type: "uint16" },
          { name: "capDayNew", type: "uint16" },
          { name: "holdAbove", type: "uint16" },
          { name: "hourStart", type: "uint8" },
          { name: "hourEnd", type: "uint8" },
        ],
      },
    ],
  }],
} as const;

const policyView = {
  type: "function",
  name: "policy",
  stateMutability: "view",
  inputs: [{ name: "policyId", type: "uint256" }],
  outputs: [{
    name: "",
    type: "tuple",
    components: [
      { name: "vault", type: "address" },
      { name: "certId", type: "bytes32" },
      { name: "start", type: "uint64" },
      { name: "end", type: "uint64" },
      { name: "limit", type: "uint32" },
      { name: "remaining", type: "uint32" },
      { name: "firstPayId", type: "uint256" },
    ],
  }],
} as const;

const paymentView = {
  type: "function",
  name: "payment",
  stateMutability: "view",
  inputs: [{ name: "payId", type: "uint256" }],
  outputs: [{
    name: "",
    type: "tuple",
    components: [
      { name: "payee", type: "address" },
      { name: "timestamp", type: "uint64" },
      { name: "outcome", type: "uint8" },
      { name: "approved", type: "bool" },
      { name: "amount", type: "uint256" },
      { name: "refunded", type: "uint256" },
      { name: "memo", type: "bytes32" },
    ],
  }],
} as const;

export const abi = {
  erc20: [
    "function balanceOf(address) view returns (uint256)",
    "function decimals() view returns (uint8)",
    "function allowance(address,address) view returns (uint256)",
    "function approve(address,uint256) returns (bool)",
    "function transfer(address,uint256) returns (bool)",
  ],
  factory: ["function isCPU(address) view returns (bool)"],
  processor: ["function circuitInfo(uint256) view returns (uint32,uint32,uint32,uint32)"],
  registry: [
    "function isValid(bytes32) view returns (bool)",
    "function processor() view returns (address)",
    "function prover() view returns (address)",
    certificateGet,
  ],
  cover: [
    "function quote(bytes32,uint32) view returns (uint256)",
    "function buy(address,bytes32,uint32) returns (uint256)",
    "function buy(address,bytes32,uint32,uint256) returns (uint256)",
    "function policyCount() view returns (uint256)",
    "function factory() view returns (address)",
    "function pool() view returns (address)",
    "function registry() view returns (address)",
    "function treasury() view returns (address)",
    "function admin() view returns (address)",
    "function pricingChip() view returns (uint256)",
    "event Bought(uint256 indexed policyId, address indexed vault, bytes32 indexed certId, uint32 limit, uint256 premium)",
    policyView,
  ],
  pool: [
    "function totalAssets() view returns (uint256)",
    "function locked() view returns (uint256)",
    "function premiumsEarned() view returns (uint256)",
    "function claimsPaid() view returns (uint256)",
    "function token() view returns (address)",
    "function guardian() view returns (address)",
    "function coverDesk() view returns (address)",
    "function claimsDesk() view returns (address)",
    "function deposit(uint256) returns (uint256)",
    "function totalShares() view returns (uint256)",
  ],
  vaultFactory: [
    "function create(address,address,address,uint256) returns (address)",
    "function vaultCodehash() view returns (bytes32)",
    "function isVault(address) view returns (bool)",
    "function implementation() view returns (address)",
    "event VaultCreated(address indexed vault, address indexed owner, address indexed processor, uint256 circuitId)",
  ],
  vault: [
    "function owner() view returns (address)",
    "function agent() view returns (address)",
    "function processor() view returns (address)",
    "function circuitId() view returns (uint256)",
    "function day() view returns (uint256)",
    "function spent() view returns (uint256)",
    "function spentNew() view returns (uint256)",
    "function paymentCount() view returns (uint256)",
    "function pool() view returns (address)",
    paymentView,
  ],
  claims: [
    "function cover() view returns (address)",
    "function flags() view returns (address)",
    "function claimsChip() view returns (uint256)",
  ],
  flags: [
    "function owner() view returns (address)",
    "function flaggers(address) view returns (bool)",
  ],
};

export const coverInterface = new Interface(abi.cover);
export const vaultFactoryInterface = new Interface(abi.vaultFactory);

export function decimalToBase(amount: string, decimals: number): bigint {
  const match = /^(\d+)(?:\.(\d+))?$/.exec(amount);
  if (!match) throw new Error("Amount must be a decimal number");
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 36) throw new Error("Invalid decimals");
  const fraction = match[2] ?? "";
  if (fraction.length > decimals) throw new Error("Too many decimal places");
  const scale = 10n ** BigInt(decimals);
  const frac = fraction.length === 0 ? 0n : BigInt(fraction.padEnd(decimals, "0"));
  return BigInt(match[1]) * scale + frac;
}

export function formatUnits(amount: bigint, decimals: number): string {
  const sign = amount < 0n ? "-" : "";
  const value = amount < 0n ? -amount : amount;
  const scale = 10n ** BigInt(decimals);
  const whole = value / scale;
  const fraction = (value % scale).toString().padStart(decimals, "0").replace(/0+$/, "");
  return fraction.length === 0 ? `${sign}${whole}` : `${sign}${whole}.${fraction}`;
}

export function formatCents(cents: bigint): string {
  const sign = cents < 0n ? "-" : "";
  const value = cents < 0n ? -cents : cents;
  const fraction = (value % 100n).toString().padStart(2, "0");
  return `${sign}$${value / 100n}.${fraction}`;
}

export function minBem(decimals: number): bigint {
  return decimalToBase(MIN_BEM_HUMAN, decimals);
}

export function centsToBase(cents: bigint): bigint {
  return cents * CENT;
}

// Weekly premium in cents. Matches CoverDesk's pricing-chip packing.
export function premiumCents(limit: bigint, limits: {
  capDay: bigint; capDayNew: bigint; capTx: bigint; holdAbove: bigint;
}): bigint {
  if (limit <= 0n || limit > 7n * limits.capDay) {
    throw new Error("Cover limit must be from 1 cent through 7 times the daily ceiling");
  }
  const riskA = 4n * limits.capDayNew > limits.capDay ? 1n : 0n;
  const riskB = limits.holdAbove >= limits.capTx ? 1n : 0n;
  const raw = (limit >> 7n) + (riskA + riskB) * (limit >> 8n);
  return raw > 50n ? raw : 50n;
}

export function premiumSplit(cents: bigint): { base: bigint; treasury: bigint; pool: bigint } {
  const base = centsToBase(cents);
  const treasury = base * 15n / 100n;
  return { base, treasury, pool: base - treasury };
}

export function redact(text: string): string {
  let out = text;
  for (const [name, value] of Object.entries(process.env)) {
    if (!value || value.length < 16) continue;
    if (!/(KEY|MNEMONIC|SECRET|PASSWORD)/i.test(name)) continue;
    out = out.split(value).join("[redacted]");
    const bare = value.startsWith("0x") || value.startsWith("0X") ? value.slice(2) : value;
    if (bare.length >= 16) out = out.split(bare).join("[redacted]");
  }
  return out.replace(/([?&](?:key|apikey|api_key|token)=)[^&\s]+/gi, "$1[redacted]");
}

export function errorText(error: unknown): string {
  if (error instanceof Error) {
    const short = (error as { shortMessage?: string }).shortMessage;
    return redact(short ?? error.message);
  }
  return redact(String(error));
}

export function assertPublicAddress(value: string, label: string): string {
  const trimmed = value.trim();
  if (/^(0x)?[0-9a-fA-F]{64}$/.test(trimmed)) {
    throw new Error(`${label} must be a public address, not a private key`);
  }
  if (trimmed.split(/\s+/).length >= 12) {
    throw new Error(`${label} must be a public address, not a mnemonic`);
  }
  if (!/^0x[0-9a-fA-F]{40}$/.test(trimmed)) throw new Error(`${label} must be a 20-byte hex address`);
  try {
    return getAddress(trimmed);
  } catch {
    throw new Error(`${label} is not a valid address`);
  }
}

export function assertBytes32(value: string, label: string): string {
  if (!/^0x[0-9a-fA-F]{64}$/.test(value.trim())) throw new Error(`${label} must be a 32-byte hex value`);
  return `0x${value.trim().slice(2).toLowerCase()}`;
}

export function circuitId(value: unknown, label: string): string {
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value) || value < 0) throw new Error(`${label} is not a circuit id`);
    return String(value);
  }
  if (typeof value === "string" && /^[0-9]+$/.test(value) && value.length <= 20) {
    return BigInt(value).toString();
  }
  throw new Error(`${label} must be a decimal circuit id`);
}

export function rolesFromEnv(env: NodeJS.ProcessEnv): Partial<Roles> {
  const roles: Partial<Roles> = {};
  for (const role of ROLE_NAMES) {
    const value = env[ROLE_ENV[role]];
    if (value) roles[role] = value;
  }
  return roles;
}

export function resolveRoles(parts: Partial<Roles>): { roles?: Roles; error?: string } {
  const present = ROLE_NAMES.filter(role => parts[role]);
  if (present.length === 0) return {};
  const missing = ROLE_NAMES.filter(role => !parts[role]);
  if (missing.length > 0) return { error: `Missing public addresses: ${missing.join(", ")}` };
  try {
    const roles = {} as Roles;
    for (const role of ROLE_NAMES) roles[role] = assertPublicAddress(parts[role] ?? "", role);
    return { roles };
  } catch (error) {
    return { error: errorText(error) };
  }
}

export function checkDistinctRoles(roles: Roles): string | undefined {
  const separate: RoleName[] = ["deployer", "owner", "agent", "prover", "treasury"];
  if (roles.deployer === roles.owner) return "Deployer must not be a vault owner";
  for (let i = 0; i < separate.length; i++) {
    for (let j = i + 1; j < separate.length; j++) {
      const left = separate[i];
      const right = separate[j];
      if (roles[left] === roles[right]) return `${left} and ${right} are the same address`;
    }
  }
  if (roles.flagger !== roles.prover && separate.some(role => roles[role] === roles.flagger)) {
    return "Flagger must be its own address or the same as prover";
  }
  if (roles.flagger2 === roles.flagger) return "The two flaggers must be different addresses";
  const reviewers = [roles.reviewerA, roles.reviewerB, roles.reviewerC];
  if (new Set(reviewers).size !== 3) return "Reviewers A, B, and C must be three different addresses";
  if (ROLE_NAMES.some(role => roles[role] === getAddress("0x0000000000000000000000000000000000000000"))) {
    return "A role is the zero address";
  }
  return undefined;
}

export interface DeploymentFile {
  chainId: number;
  fork?: boolean;
  readRpc?: string;
  token: string;
  processor: string;
  factory: string;
  registry: string;
  cover: string;
  claims: string;
  pool: string;
  flags?: string;
  treasury?: string;
  prover?: string;
  flagger?: string;
  flagger2?: string;
  guardian?: string;
  flagOwner?: string;
  pricingAdmin?: string;
  reviewerA?: string;
  reviewerB?: string;
  reviewerC?: string;
  pricingChip?: string;
  claimsChip?: string;
  policyChip?: string;
  circuits?: Partial<Record<ChipName, string>>;
  vaultCodehash?: string;
  extra: string[];
}

const ADDRESS_FIELDS = ["token", "processor", "factory", "registry", "cover", "claims", "pool",
  "flags", "treasury", "prover", "flagger", "flagger2", "guardian", "flagOwner", "pricingAdmin",
  "reviewerA", "reviewerB", "reviewerC"] as const;
const REQUIRED_ADDRESSES = ["token", "processor", "factory", "registry", "cover", "claims", "pool"] as const;
const CHIP_FIELDS: Record<"pricingChip" | "claimsChip" | "policyChip", ChipName> = {
  pricingChip: "pricing",
  claimsChip: "claims",
  policyChip: "policy",
};

function plainObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Expected a JSON object");
  return value as Record<string, unknown>;
}

function rejectSecrets(value: unknown, path: string): void {
  if (typeof value === "string") {
    if (value.trim().split(/\s+/).length >= 12 && value.trim().split(/\s+/).every(word => /^[a-z]+$/.test(word))) {
      throw new Error(`Refusing ${path}: it looks like a mnemonic`);
    }
    const allowed = path === "vaultCodehash" || path.startsWith("netlistHashes.") || path.startsWith("txs.")
      || path.startsWith("transactions.");
    if (!allowed && /^(0x)?[0-9a-fA-F]{64}$/.test(value.trim())) {
      throw new Error(`Refusing ${path}: a 32-byte hex value is not allowed in this field`);
    }
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) => rejectSecrets(item, `${path}[${index}]`));
    return;
  }
  if (value && typeof value === "object") {
    for (const [key, child] of Object.entries(value)) {
      if (/(private|mnemonic|secret|password)/i.test(key) || /key$/i.test(key)) {
        throw new Error(`Refusing field ${key}`);
      }
      rejectSecrets(child, path ? `${path}.${key}` : key);
    }
  }
}

function optionalAddress(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw new Error(`${key} must be an address`);
  return assertPublicAddress(value, key);
}

export function parseDeployment(value: unknown): DeploymentFile {
  rejectSecrets(value, "");
  const record = plainObject(value);
  const chainRaw = record.chainId;
  const chainId = typeof chainRaw === "number" ? chainRaw : typeof chainRaw === "string" && /^[0-9]+$/.test(chainRaw)
    ? Number(chainRaw) : NaN;
  if (chainId !== CHAIN_ID) throw new Error("Deployment chainId must be 196");
  const file: DeploymentFile = {
    chainId,
    token: "",
    processor: "",
    factory: "",
    registry: "",
    cover: "",
    claims: "",
    pool: "",
    extra: [],
  };
  for (const key of REQUIRED_ADDRESSES) {
    const address = optionalAddress(record, key);
    if (!address) throw new Error(`Deployment is missing ${key}`);
    file[key] = address;
  }
  const nestedRoles = record.roles && typeof record.roles === "object" && !Array.isArray(record.roles)
    ? record.roles as Record<string, unknown> : undefined;
  for (const key of ADDRESS_FIELDS) {
    if ((REQUIRED_ADDRESSES as readonly string[]).includes(key)) continue;
    const address = optionalAddress(record, key)
      ?? (nestedRoles && typeof nestedRoles[key] === "string" ? assertPublicAddress(nestedRoles[key] as string, key) : undefined);
    if (address) file[key] = address;
  }
  if (record.fork !== undefined) {
    if (typeof record.fork !== "boolean") throw new Error("fork must be a boolean");
    file.fork = record.fork;
  }
  if (record.readRpc !== undefined) {
    if (typeof record.readRpc !== "string") throw new Error("readRpc must be a string");
    validateRpc(record.readRpc);
    file.readRpc = record.readRpc;
  }
  for (const key of Object.keys(CHIP_FIELDS) as (keyof typeof CHIP_FIELDS)[]) {
    if (record[key] !== undefined) file[key] = circuitId(record[key], key);
  }
  if (record.vaultCodehash !== undefined) {
    if (typeof record.vaultCodehash !== "string") throw new Error("vaultCodehash must be hex");
    file.vaultCodehash = assertBytes32(record.vaultCodehash, "vaultCodehash");
  }
  file.circuits = circuitMap(record.circuits);
  const known = new Set<string>(["$schema", "format", "chainId", "fork", "readRpc", "vaultCodehash",
    "vaultImplementation", "deployBlock", "block", "circuits", "netlistHashes", "txs", "transactions",
    "roles", "certBond", ...ADDRESS_FIELDS, ...Object.keys(CHIP_FIELDS)]);
  file.extra = Object.keys(record).filter(key => !known.has(key)).sort();
  return file;
}

function circuitMap(value: unknown): Partial<Record<ChipName, string>> | undefined {
  if (value === undefined) return undefined;
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("circuits must be an object");
  const chips: Partial<Record<ChipName, string>> = {};
  for (const [key, raw] of Object.entries(value)) {
    const id = circuitId(raw, key);
    if ((CHIP_NAMES as readonly string[]).includes(key)) {
      chips[key as ChipName] = id;
    }
  }
  return chips;
}

export interface LoadedRecord {
  deployment?: DeploymentFile;
  processor?: string;
  chips: Partial<Record<ChipName, string>>;
  tapeoutOnly: boolean;
}

export function loadRecord(value: unknown): LoadedRecord {
  rejectSecrets(value, "");
  const record = plainObject(value);
  const chips = circuitMap(record.circuits) ?? {};
  const zeroAddress = "0x0000000000000000000000000000000000000000";
  const rawProcessor = typeof record.processor === "string"
    ? assertPublicAddress(record.processor, "processor") : undefined;
  const processor = rawProcessor && rawProcessor !== zeroAddress ? rawProcessor : undefined;
  const hasContracts = REQUIRED_ADDRESSES.every(key => typeof record[key] === "string" && record[key] !== ""
    && record[key] !== zeroAddress);
  if (!hasContracts) {
    if (!processor && Object.keys(chips).length === 0) {
      if (record.chainId !== undefined && record.chainId !== CHAIN_ID && record.chainId !== String(CHAIN_ID)) {
        throw new Error("Deployment chainId must be 196");
      }
      if (record.format === "ceiling-deployment/1") return { chips: {}, tapeoutOnly: true };
      parseDeployment(value);
    }
    if (record.chainId !== undefined && record.chainId !== CHAIN_ID && record.chainId !== String(CHAIN_ID)) {
      throw new Error("Deployment chainId must be 196");
    }
    return { processor, chips, tapeoutOnly: true };
  }
  const deployment = parseDeployment(value);
  return { deployment, processor: deployment.processor, chips: { ...chips, ...chipFields(deployment) }, tapeoutOnly: false };
}

function chipFields(file: DeploymentFile): Partial<Record<ChipName, string>> {
  return {
    ...(file.pricingChip ? { pricing: file.pricingChip } : {}),
    ...(file.claimsChip ? { claims: file.claimsChip } : {}),
    ...(file.policyChip ? { policy: file.policyChip } : {}),
  };
}

export function parseRolesFile(value: unknown): Partial<Roles> {
  rejectSecrets(value, "");
  const record = plainObject(value);
  const roles: Partial<Roles> = {};
  for (const [key, raw] of Object.entries(record)) {
    if (!(ROLE_NAMES as readonly string[]).includes(key)) throw new Error(`Unknown roles field ${key}`);
    if (typeof raw !== "string") throw new Error(`${key} must be an address`);
    roles[key as RoleName] = raw;
  }
  return roles;
}

export function parseTapeoutState(value: unknown): { processor?: string; chips: Partial<Record<ChipName, string>> } {
  rejectSecrets(value, "");
  const record = plainObject(value);
  const processor = typeof record.processor === "string"
    ? assertPublicAddress(record.processor, "processor") : undefined;
  const ids = record.ids && typeof record.ids === "object" && !Array.isArray(record.ids)
    ? record.ids as Record<string, unknown> : record;
  const chips: Partial<Record<ChipName, string>> = {};
  for (const name of CHIP_NAMES) {
    const raw = ids[name] ?? ids[`${name}Chip`] ?? record[`${name}Chip`];
    if (raw !== undefined) chips[name] = circuitId(raw, name);
  }
  return { processor, chips };
}

export function validateRpc(rpc: string): URL {
  let url: URL;
  try {
    url = new URL(rpc);
  } catch {
    throw new Error("RPC URL is invalid");
  }
  if (url.username || url.password) throw new Error("RPC URL must not contain credentials");
  if (url.search || url.hash) throw new Error("RPC URL must not contain a query or hash");
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("RPC URL must be http or https");
  return url;
}

export function isLoopbackRpc(rpc: string): boolean {
  const url = validateRpc(rpc);
  return url.protocol === "http:" && url.hostname === "127.0.0.1";
}

export function resolveRpc(options: { flag?: string; env?: string; file?: string; allowFile: boolean }): string {
  const selected = options.flag || options.env || (options.allowFile ? options.file : undefined) || DEFAULT_RPC;
  validateRpc(selected);
  return selected;
}

export type SendMode = "dry-run" | "fork" | "mainnet";

export function authorizeSend(input: {
  send: boolean;
  confirm?: string;
  rpc: string;
  chainId: bigint;
  mainnetSend: boolean;
  forkSend: boolean;
}): SendMode {
  if (!input.send) return "dry-run";
  if (input.chainId !== BigInt(CHAIN_ID)) throw new Error("Refusing to send: chain ID is not 196");
  if (!input.confirm || !/^0x[0-9a-fA-F]{64}$/.test(input.confirm)) {
    throw new Error("A send requires --confirm <hash printed by the dry run>");
  }
  const loopback = isLoopbackRpc(input.rpc);
  if (loopback) {
    if (!input.forkSend) throw new Error("Fork sends require CEILING_FORK_SEND=1, --send, and --confirm");
    if (input.mainnetSend) throw new Error("Unset CEILING_MAINNET_SEND when sending to a loopback fork");
    return "fork";
  }
  if (!input.mainnetSend) throw new Error("Mainnet sends require CEILING_MAINNET_SEND=1, --send, and --confirm");
  if (input.forkSend) throw new Error("Unset CEILING_FORK_SEND for a mainnet send");
  return "mainnet";
}

export function assertPinnedFork(info: unknown): void {
  const forkBlock = Number((info as { forkConfig?: { forkBlockNumber?: unknown } } | null)
    ?.forkConfig?.forkBlockNumber);
  if (!Number.isSafeInteger(forkBlock) || forkBlock <= 0) {
    throw new Error("Fork sends require a pinned Anvil fork");
  }
}

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(item => canonicalJson(item)).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>).sort(([left], [right]) =>
    left < right ? -1 : left > right ? 1 : 0);
  return `{${entries.map(([key, child]) => `${JSON.stringify(key)}:${canonicalJson(child)}`).join(",")}}`;
}

export interface Plan {
  action: "insure";
  chainId: number;
  token: string;
  processor: string;
  factory: string;
  registry: string;
  cover: string;
  pool: string;
  owner: string;
  agent: string;
  vault: string | null;
  certificate: string | null;
  circuitId: string | null;
  limitCents: string | null;
  premiumCents: string | null;
  fundBaseUnits: string;
  seedBaseUnits: string;
  steps: string[];
}

export function remainingUsdt(input: {
  seedBaseUnits: bigint; fundBaseUnits: bigint; premiumBaseUnits: bigint; completed: readonly string[];
}): bigint {
  const done = new Set(input.completed);
  let need = 0n;
  if (!done.has("deposit")) need += input.seedBaseUnits;
  if (!done.has("fundVault")) need += input.fundBaseUnits;
  if (!done.has("buy")) need += input.premiumBaseUnits;
  return need;
}

export function insureSteps(input: {
  seedBaseUnits: bigint; fundBaseUnits: bigint; vault?: string; certificate?: string;
}): string[] {
  const steps: string[] = [];
  if (input.seedBaseUnits > 0n) steps.push("deposit");
  if (input.certificate) {
    if (!input.vault) steps.push("createVault");
    if (input.fundBaseUnits > 0n) steps.push("fundVault");
    steps.push("buy");
  }
  if (steps.length === 0) throw new Error("Pass --seed-pool, --certificate, or both");
  return steps;
}

export function buildPlan(input: {
  deployment: DeploymentFile;
  owner: string;
  agent: string;
  vault?: string;
  certificate?: string;
  circuitId?: string;
  limitCents?: bigint;
  premiumCents?: bigint;
  fundBaseUnits: bigint;
  seedBaseUnits: bigint;
}): Plan {
  if (input.fundBaseUnits > 0n && !input.certificate) throw new Error("Funding a vault requires --certificate");
  const certificate = input.certificate ? assertBytes32(input.certificate, "certificate") : undefined;
  if (certificate && (input.circuitId === undefined || input.limitCents === undefined || input.premiumCents === undefined)) {
    throw new Error("A cover purchase needs a circuit, limit, and premium");
  }
  return {
    action: "insure",
    chainId: CHAIN_ID,
    token: input.deployment.token,
    processor: input.deployment.processor,
    factory: input.deployment.factory,
    registry: input.deployment.registry,
    cover: input.deployment.cover,
    pool: input.deployment.pool,
    owner: input.owner,
    agent: input.agent,
    vault: input.vault ?? null,
    certificate: certificate ?? null,
    circuitId: input.circuitId ?? null,
    limitCents: input.limitCents === undefined ? null : input.limitCents.toString(),
    premiumCents: input.premiumCents === undefined ? null : input.premiumCents.toString(),
    fundBaseUnits: input.fundBaseUnits.toString(),
    seedBaseUnits: input.seedBaseUnits.toString(),
    steps: insureSteps({
      seedBaseUnits: input.seedBaseUnits,
      fundBaseUnits: input.fundBaseUnits,
      vault: input.vault,
      certificate,
    }),
  };
}

export function planHash(plan: Plan): string {
  return keccak256(toUtf8Bytes(canonicalJson(plan)));
}

export function takeFlags(argv: string[], spec: { boolean: readonly string[]; value: readonly string[] }):
  Record<string, string | true> {
  const boolean = new Set(spec.boolean);
  const value = new Set(spec.value);
  const flags: Record<string, string | true> = {};
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index] ?? "";
    if (arg === "--") continue;
    if (!arg.startsWith("--") || arg.length < 3) throw new Error(`Unexpected argument ${arg}`);
    const body = arg.slice(2);
    const eq = body.indexOf("=");
    const key = eq === -1 ? body : body.slice(0, eq);
    if (flags[key] !== undefined) throw new Error(`Duplicate flag --${key}`);
    if (key === "help") {
      flags.help = true;
      continue;
    }
    if (boolean.has(key)) {
      if (eq !== -1) throw new Error(`--${key} does not take a value`);
      flags[key] = true;
      continue;
    }
    if (!value.has(key)) throw new Error(`Unknown flag --${key}`);
    const raw = eq === -1 ? argv[++index] : body.slice(eq + 1);
    if (raw === undefined || raw.startsWith("--") || raw.length === 0) throw new Error(`--${key} needs a value`);
    flags[key] = raw;
  }
  return flags;
}

export function flagString(flags: Record<string, string | true>, key: string): string | undefined {
  const value = flags[key];
  return typeof value === "string" ? value : undefined;
}

export function wholeFlag(flags: Record<string, string | true>, key: string): bigint | undefined {
  const value = flagString(flags, key);
  if (value === undefined) return undefined;
  if (!/^\d+$/.test(value)) throw new Error(`--${key} must be a whole number`);
  return BigInt(value);
}

export function decimalFlag(flags: Record<string, string | true>, key: string, decimals: number): bigint | undefined {
  const value = flagString(flags, key);
  if (value === undefined) return undefined;
  try {
    return decimalToBase(value, decimals);
  } catch (error) {
    throw new Error(`--${key}: ${errorText(error)}`);
  }
}

export function parseStage(value: string | undefined): StageName {
  const stage = value ?? "all";
  if ((STAGES as readonly string[]).includes(stage)) return stage as StageName;
  throw new Error(`Unknown stage ${stage}. Use ${STAGES.join(", ")}`);
}

export interface Check {
  stage: string;
  name: string;
  result: "GO" | "NO-GO" | "SKIP";
  detail: string;
  gating: boolean;
}

export interface ChipReading {
  name: ChipName;
  id: string;
  nIn?: number;
  nOut?: number;
  nState?: number;
  gates?: number;
  error?: string;
}

export interface Wiring {
  code: Partial<Record<"token" | "processor" | "factory" | "registry" | "cover" | "claims" | "pool" | "flags", boolean>>;
  coverFactory?: string;
  coverPool?: string;
  coverRegistry?: string;
  coverTreasury?: string;
  coverAdmin?: string;
  coverPricingChip?: bigint;
  poolToken?: string;
  poolGuardian?: string;
  poolCover?: string;
  poolClaims?: string;
  registryProcessor?: string;
  registryProver?: string;
  factoryCodehash?: string;
  claimsCover?: string;
  claimsFlags?: string;
  claimsChip?: bigint;
  flagsOwner?: string;
  implementationPool?: string;
  flaggerListed?: boolean;
  flagger2Listed?: boolean;
  reviewers?: { a: string; b: string; c: string };
  reviewersUnavailable?: boolean;
  error?: string;
}

export interface PreflightSnapshot {
  nowSeconds: bigint;
  chainId?: bigint;
  chainError?: string;
  blockNumber?: bigint;
  blockTimestamp?: bigint;
  syncing?: boolean;
  rpcError?: string;
  usdtDecimals?: number;
  bemDecimals?: number;
  tokenCode?: boolean;
  bemCode?: boolean;
  roles?: Roles;
  rolesError?: string;
  balances?: Record<RoleName, { okb: bigint; bem: bigint; usdt: bigint }>;
  balanceError?: string;
  processor?: string;
  processorIsCpu?: boolean;
  processorError?: string;
  chips?: ChipReading[];
  chipNote?: string;
  deployment?: DeploymentFile;
  deploymentError?: string;
  wiring?: Wiring;
  pool?: { totalAssets: bigint; locked: bigint; premiumsEarned: bigint; claimsPaid: bigint };
  poolError?: string;
  certificate?: {
    id: string; valid: boolean; capDay?: bigint; error?: string;
  };
  limitCents: bigint;
  budget?: BudgetMode;
  forkRpc: boolean;
  pinnedFork?: boolean;
  tapeoutOnly?: boolean;
}

const REQUIRED_STAGE: Record<StageName, readonly string[]> = {
  all: [],
  roles: ["chain", "roles"],
  fund: ["chain", "roles", "fund"],
  chips: ["chain", "chips"],
  deploy: ["chain", "roles", "deploy"],
  pool: ["chain", "pool"],
  insure: ["chain", "roles", "deploy", "pool", "insure"],
};

function check(stage: string, name: string, pass: boolean, detail: string): Check {
  return { stage, name, result: pass ? "GO" : "NO-GO", detail, gating: true };
}

function gap(selected: StageName, stage: string, name: string, detail: string): Check {
  const required = REQUIRED_STAGE[selected].includes(stage);
  return { stage, name, result: required ? "NO-GO" : "SKIP", detail, gating: required };
}

function same(left: string | undefined, right: string | undefined): boolean {
  return left !== undefined && right !== undefined && getAddress(left) === getAddress(right);
}

export function evaluatePreflight(snapshot: PreflightSnapshot, selected: StageName): Check[] {
  const checks: Check[] = [];
  if (snapshot.chainError || snapshot.chainId === undefined) {
    checks.push(check("chain", "chain id", false, snapshot.chainError ?? "RPC did not return a chain id"));
  } else {
    checks.push(check("chain", "chain id", snapshot.chainId === BigInt(CHAIN_ID), String(snapshot.chainId)));
  }
  if (snapshot.rpcError || snapshot.blockNumber === undefined || snapshot.blockTimestamp === undefined
    || snapshot.syncing === undefined) {
    checks.push(check("chain", "rpc health", false, snapshot.rpcError ?? "Latest block was not readable"));
  } else if (snapshot.syncing) {
    checks.push(check("chain", "rpc health", false, `block ${snapshot.blockNumber} node is syncing`));
  } else {
    const lag = snapshot.nowSeconds - snapshot.blockTimestamp;
    if (snapshot.pinnedFork) {
      checks.push(check("chain", "rpc health", true, `pinned fork block ${snapshot.blockNumber}`));
    } else {
      const fresh = lag <= MAX_BLOCK_LAG_SECONDS && lag >= -MAX_CLOCK_SKEW_SECONDS;
      checks.push(check("chain", "rpc health", fresh, `block ${snapshot.blockNumber} lag ${lag}s`));
    }
  }
  checks.push(check("chain", "USDT0", snapshot.tokenCode === true && snapshot.usdtDecimals === USDT_DECIMALS,
    snapshot.usdtDecimals === undefined ? "decimals unreadable" : `${snapshot.usdtDecimals} decimals`));
  checks.push(check("chain", "BEM", snapshot.bemCode === true && snapshot.bemDecimals !== undefined,
    snapshot.bemDecimals === undefined ? "decimals unreadable" : `${snapshot.bemDecimals} decimals`));

  if (snapshot.rolesError) {
    checks.push(check("roles", "role addresses", false, snapshot.rolesError));
  } else if (!snapshot.roles) {
    checks.push(gap(selected, "roles", "role addresses",
      "Set deployments/roles.json or the public CEILING_* addresses"));
  } else {
    const distinct = checkDistinctRoles(snapshot.roles);
    const shared = snapshot.roles.prover === snapshot.roles.flagger ? "prover and flagger share one address" : "six addresses";
    checks.push(check("roles", "role addresses", distinct === undefined, distinct ?? shared));
  }

  if (snapshot.balanceError) {
    checks.push(check("fund", "balances", false, snapshot.balanceError));
  } else if (!snapshot.balances || !snapshot.roles || snapshot.bemDecimals === undefined) {
    checks.push(gap(selected, "fund", "balances", "Balances need roles, BEM decimals, and a live RPC"));
  } else {
    const budget = BUDGETS[snapshot.budget ?? "standard"];
    const balances = snapshot.balances;
    const okb = balances.deployer.okb;
    const bem = balances.deployer.bem;
    const usdt = balances.owner.usdt;
    const okbNeed = decimalToBase(budget.deployerOkb, OKB_DECIMALS);
    const bemNeed = decimalToBase(budget.deployerBem, snapshot.bemDecimals);
    const usdtNeed = decimalToBase(budget.ownerUsdt, USDT_DECIMALS);
    checks.push(check("fund", "deployer OKB", okb >= okbNeed,
      `${formatUnits(okb, OKB_DECIMALS)} of ${budget.deployerOkb}`));
    checks.push(check("fund", "deployer BEM", bem >= bemNeed,
      `${formatUnits(bem, snapshot.bemDecimals)} of ${budget.deployerBem}`));
    checks.push(check("fund", "owner USDT0", usdt >= usdtNeed,
      `${formatUnits(usdt, USDT_DECIMALS)} of ${budget.ownerUsdt}`));
  }

  if (snapshot.processorError) {
    checks.push(check("chips", "processor", false, snapshot.processorError));
  } else if (!snapshot.processor) {
    checks.push(gap(selected, "chips", "processor",
      "No processor yet. Tape-out state or the deployment record supplies it"));
  } else {
    checks.push(check("chips", "processor", snapshot.processorIsCpu === true,
      snapshot.processorIsCpu ? `${snapshot.processor} is a TapeOut CPU` : `${snapshot.processor} is not a TapeOut CPU`));
  }
  if (snapshot.chipNote) checks.push(check("chips", "chip ids", false, snapshot.chipNote));
  const chips = snapshot.chips ?? [];
  if (!snapshot.chipNote) {
    for (const name of CHIP_NAMES) {
      if (!chips.some(chip => chip.name === name)) {
        checks.push(gap(selected, "chips", `${name} shape`, `${name} circuit id is not set`));
      }
    }
  }
  for (const chip of chips) {
    const shape = CHIP_SHAPE[chip.name];
    if (chip.error || chip.nIn === undefined || chip.nOut === undefined || chip.nState === undefined
      || chip.gates === undefined) {
      checks.push(check("chips", `${chip.name} shape`, false, chip.error ?? "circuitInfo failed"));
      continue;
    }
    const pass = chip.nIn === shape.nIn && chip.nOut === shape.nOut && chip.nState === 0 && chip.gates > 0;
    checks.push(check("chips", `${chip.name} shape`, pass,
      `#${chip.id} ${chip.nIn} in, ${chip.nOut} out, state ${chip.nState}, ${chip.gates} gates`));
  }

  if (snapshot.deploymentError) {
    checks.push(check("deploy", "deployment file", false, snapshot.deploymentError));
  } else if (!snapshot.deployment) {
    checks.push(gap(selected, "deploy", "deployment file", snapshot.tapeoutOnly
      ? "tape-out record has the processor; contract addresses are not recorded yet"
      : "deployments/xlayer-mainnet.json is not written yet"));
  } else {
    const file = snapshot.deployment;
    checks.push(check("deploy", "deployment file", true,
      file.extra.length === 0 ? "schema fields present" : `extra fields: ${file.extra.join(", ")}`));
    if (file.fork === true && !snapshot.forkRpc) {
      checks.push(check("deploy", "fork flag", false, "Record is marked fork but the RPC is not loopback"));
    } else if (file.fork === true) {
      checks.push(check("deploy", "fork flag", true, "Anvil rehearsal record"));
    }
    if (snapshot.wiring?.error) {
      checks.push(check("deploy", "deployment wiring", false, snapshot.wiring.error));
    } else if (!snapshot.wiring) {
      checks.push(gap(selected, "deploy", "deployment wiring", "Wiring was not read"));
    } else {
      checks.push(...wiringChecks(file, snapshot.wiring));
      checks.push(...deskChecks(snapshot.roles, snapshot.wiring));
    }
  }

  if (snapshot.poolError) {
    checks.push(check("pool", "pool solvency", false, snapshot.poolError));
  } else if (!snapshot.pool) {
    checks.push(gap(selected, "pool", "pool free capital", "Pool address is not configured"));
  } else {
    const { totalAssets, locked } = snapshot.pool;
    const solvent = locked <= totalAssets;
    const free = solvent ? totalAssets - locked : 0n;
    checks.push(check("pool", "pool solvency", solvent, solvent
      ? `free ${formatUnits(free, USDT_DECIMALS)} USDT0, locked ${formatUnits(locked, USDT_DECIMALS)}`
      : "locked cover exceeds assets"));
    const budget = BUDGETS[snapshot.budget ?? "standard"];
    const seedNeed = decimalToBase(budget.poolSeedUsdt, USDT_DECIMALS);
    const seeded = totalAssets >= seedNeed;
    checks.push(selected === "pool"
      ? check("pool", "pool seed", seeded, `${formatUnits(totalAssets, USDT_DECIMALS)} of ${budget.poolSeedUsdt} USDT0`)
      : { stage: "pool", name: "pool seed", result: seeded ? "GO" : "SKIP",
        detail: `${formatUnits(totalAssets, USDT_DECIMALS)} USDT0 assets`, gating: false });
  }

  const reserve = centsToBase(snapshot.limitCents);
  if (snapshot.certificate?.error) {
    checks.push(check("insure", "certificate", false, snapshot.certificate.error));
  } else if (!snapshot.certificate) {
    checks.push(gap(selected, "insure", "certificate", "Pass --certificate to check a cover purchase"));
  } else if (snapshot.certificate.valid && snapshot.certificate.capDay !== undefined) {
    const within = snapshot.limitCents > 0n && snapshot.limitCents <= 7n * snapshot.certificate.capDay;
    checks.push(check("insure", "certificate", within,
      within ? `${snapshot.certificate.id} valid, ceiling ${snapshot.certificate.capDay} cents`
        : `limit exceeds 7 times the ${snapshot.certificate.capDay} cent ceiling`));
  } else {
    checks.push(check("insure", "certificate", false, "Certificate is not valid"));
  }
  if (snapshot.pool && snapshot.certificate?.valid) {
    const free = snapshot.pool.locked <= snapshot.pool.totalAssets
      ? snapshot.pool.totalAssets - snapshot.pool.locked : 0n;
    checks.push(check("insure", "free capital", free >= reserve,
      `need ${formatUnits(reserve, USDT_DECIMALS)} USDT0, free ${formatUnits(free, USDT_DECIMALS)}`));
  } else if (snapshot.certificate?.valid) {
    checks.push(gap(selected, "insure", "free capital", "Pool balances were not read"));
  }
  return checks.filter(item => selected === "all" || REQUIRED_STAGE[selected].includes(item.stage));
}

function wiringChecks(file: DeploymentFile, wiring: Wiring): Check[] {
  const missing: string[] = ["token", "processor", "factory", "registry", "cover", "claims", "pool"]
    .filter(key => wiring.code[key as "token"] !== true);
  if (file.flags && wiring.code.flags !== true) missing.push("flags");
  const links: string[] = [];
  if (!same(wiring.coverFactory, file.factory)) links.push("cover.factory");
  if (!same(wiring.coverPool, file.pool)) links.push("cover.pool");
  if (!same(wiring.coverRegistry, file.registry)) links.push("cover.registry");
  if (!same(wiring.poolToken, file.token)) links.push("pool.token");
  if (!same(wiring.poolCover, file.cover)) links.push("pool.coverDesk");
  if (!same(wiring.poolClaims, file.claims)) links.push("pool.claimsDesk");
  if (!same(wiring.registryProcessor, file.processor)) links.push("registry.processor");
  if (!same(wiring.claimsCover, file.cover)) links.push("claims.cover");
  if (file.flags && !same(wiring.claimsFlags, file.flags)) links.push("claims.flags");
  if (file.treasury && !same(wiring.coverTreasury, file.treasury)) links.push("cover.treasury");
  if (file.pricingAdmin && wiring.coverAdmin && !same(wiring.coverAdmin, file.pricingAdmin)) links.push("cover.admin");
  if (file.guardian && wiring.poolGuardian && !same(wiring.poolGuardian, file.guardian)) links.push("pool.guardian");
  if (file.flagOwner && wiring.flagsOwner && !same(wiring.flagsOwner, file.flagOwner)) links.push("flags.owner");
  if (file.prover && !same(wiring.registryProver, file.prover)) links.push("registry.prover");
  if (file.pricingChip && wiring.coverPricingChip?.toString() !== file.pricingChip) links.push("pricingChip");
  if (file.claimsChip && wiring.claimsChip?.toString() !== file.claimsChip) links.push("claimsChip");
  if (wiring.implementationPool && !same(wiring.implementationPool, file.pool)) links.push("implementation.pool");
  if (file.flagger && wiring.flaggerListed === false) links.push("flagger");
  const detail = [
    missing.length ? `no code at ${missing.join(", ")}` : "",
    links.length ? `mismatch ${links.join(", ")}` : "",
  ].filter(Boolean).join("; ");
  const rows = [check("deploy", "deployment wiring", detail.length === 0, detail || "contracts match the record")];
  if (wiring.factoryCodehash) rows.push(vaultHashCheck(file, wiring.factoryCodehash));
  return rows;
}

function deskChecks(roles: Roles | undefined, wiring: Wiring): Check[] {
  const rows: Check[] = [];
  if (wiring.flagger2Listed === true) {
    rows.push(check("deploy", "second flagger", true, "both flaggers are listed"));
  } else if (wiring.flagger2Listed === false) {
    rows.push(check("deploy", "second flagger", false, "FlagRegistry does not list flagger2"));
  }
  if (wiring.reviewers && roles) {
    const match = same(wiring.reviewers.a, roles.reviewerA) && same(wiring.reviewers.b, roles.reviewerB)
      && same(wiring.reviewers.c, roles.reviewerC);
    rows.push(check("deploy", "reviewers", match, match
      ? "A, B, and C match the public addresses"
      : "on-chain reviewers differ from the public addresses"));
  } else if (wiring.reviewersUnavailable) {
    rows.push({ stage: "deploy", name: "reviewers", result: "SKIP",
      detail: "reviewer getters are not on this deployment yet", gating: false });
  }
  return rows;
}

function vaultHashCheck(file: DeploymentFile, live: string): Check {
  const factoryHash = live.toLowerCase();
  if (!file.vaultCodehash) {
    return check("deploy", "vault codehash", false,
      `read VaultFactory.vaultCodehash() (${factoryHash}); a hash copied from main is stale`);
  }
  if (file.vaultCodehash !== factoryHash) {
    return check("deploy", "vault codehash", false, `record ${file.vaultCodehash}; factory ${factoryHash}`);
  }
  return check("deploy", "vault codehash", true, factoryHash);
}

export function preflightExit(checks: Check[]): number {
  return checks.some(item => item.gating && item.result === "NO-GO") ? 1 : 0;
}

export function formatTable(checks: Check[]): string {
  const header = ["stage", "check", "result", "detail"];
  const rows = checks.map(item => [item.stage, item.name, item.result, item.detail.replace(/\s+/g, " ")]);
  const widths = header.map((cell, index) => Math.max(cell.length, ...rows.map(row => row[index]?.length ?? 0)));
  const line = (cells: string[]) => cells.map((cell, index) => cell.padEnd(widths[index] ?? 0)).join("  ").trimEnd();
  return [line(header), line(widths.map(width => "-".repeat(width))), ...rows.map(line)].join("\n");
}

export function formatBalances(roles: Roles, balances: Record<RoleName, { okb: bigint; bem: bigint; usdt: bigint }>,
  bemDecimals: number): string {
  const lines = ["", "balances (public addresses only)"];
  for (const role of ROLE_NAMES) {
    const row = balances[role];
    lines.push(`${role.padEnd(10)} ${roles[role]}  ${formatUnits(row.okb, OKB_DECIMALS)} OKB, ${
      formatUnits(row.bem, bemDecimals)} BEM, ${formatUnits(row.usdt, USDT_DECIMALS)} USDT0`);
  }
  return lines.join("\n");
}

export interface StatusPayment {
  id: string;
  payee: string;
  timestamp: string;
  outcome: string;
  approved: boolean;
  amountBase: string;
  amountCents: string;
  refundedBase: string;
  memo: string;
  memoText: string | null;
}

export interface StatusReport {
  format: "ceiling-status/1";
  chainId: number;
  block: string;
  blockTimestamp: string;
  units: { usdtBase: string; cent: string; chips: string };
  pool: {
    address: string;
    solvent: boolean;
    totalAssetsBase: string;
    lockedBase: string;
    freeAssetsBase: string;
    premiumsEarnedBase: string;
    claimsPaidBase: string;
    totalAssetsUsdt: string;
    lockedUsdt: string;
    freeAssetsUsdt: string;
    premiumsEarnedUsdt: string;
    claimsPaidUsdt: string;
  };
  policiesTruncated: boolean;
  policies: Array<{
    id: string;
    vault: string;
    certificate: string;
    start: string;
    end: string;
    limitCents: string;
    remainingCents: string;
    firstPayId: string;
    vaultCounters: {
      day: string;
      spentCents: string;
      spentNewCents: string;
      paymentCount: string;
      tokenBalanceBase: string;
      tokenBalanceUsdt: string;
    };
    paymentsTruncated: boolean;
    payments: StatusPayment[];
  }>;
}

export function memoText(hex: string): string | null {
  const body = hex.startsWith("0x") ? hex.slice(2) : hex;
  if (body.length % 2 !== 0) return null;
  const bytes = Buffer.from(body, "hex");
  let end = bytes.length;
  while (end > 0 && bytes[end - 1] === 0) end--;
  if (end === 0) return null;
  for (let index = 0; index < end; index++) {
    const byte = bytes[index] ?? 0;
    if (byte < 0x20 || byte > 0x7e) return null;
  }
  return bytes.subarray(0, end).toString("ascii");
}

export function usdtFields(base: bigint): { base: string; usdt: string } {
  return { base: base.toString(), usdt: formatUnits(base, USDT_DECIMALS) };
}

export function buildStatus(input: {
  block: bigint;
  blockTimestamp: bigint;
  pool: string;
  totalAssets: bigint;
  locked: bigint;
  premiumsEarned: bigint;
  claimsPaid: bigint;
  policiesTruncated: boolean;
  policies: StatusReport["policies"];
}): StatusReport {
  const solvent = input.locked <= input.totalAssets;
  const free = solvent ? input.totalAssets - input.locked : 0n;
  const assets = usdtFields(input.totalAssets);
  const locked = usdtFields(input.locked);
  const freeFields = usdtFields(free);
  const premiums = usdtFields(input.premiumsEarned);
  const claims = usdtFields(input.claimsPaid);
  return {
    format: "ceiling-status/1",
    chainId: CHAIN_ID,
    block: input.block.toString(),
    blockTimestamp: input.blockTimestamp.toString(),
    units: {
      usdtBase: "6-decimal USDT0 base units",
      cent: "1 cent = 10000 base units",
      chips: "limits, remaining, spent, and spentNew are USDT cents",
    },
    pool: {
      address: input.pool,
      solvent,
      totalAssetsBase: assets.base,
      lockedBase: locked.base,
      freeAssetsBase: freeFields.base,
      premiumsEarnedBase: premiums.base,
      claimsPaidBase: claims.base,
      totalAssetsUsdt: assets.usdt,
      lockedUsdt: locked.usdt,
      freeAssetsUsdt: freeFields.usdt,
      premiumsEarnedUsdt: premiums.usdt,
      claimsPaidUsdt: claims.usdt,
    },
    policiesTruncated: input.policiesTruncated,
    policies: input.policies,
  };
}

export function makeProvider(rpc: string): JsonRpcProvider {
  validateRpc(rpc);
  return new JsonRpcProvider(rpc, undefined, { cacheTimeout: -1, batchMaxCount: 1 });
}

export function rpcHost(rpc: string): string {
  return validateRpc(rpc).host;
}
