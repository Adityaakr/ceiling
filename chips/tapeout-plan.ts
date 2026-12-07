import { relative, resolve, sep } from "node:path";
import { Wallet, getAddress, keccak256, toUtf8Bytes, formatUnits } from "ethers";
import { policyParams, type Policy } from "./index.js";
import { factoryAddress } from "../prover/chain.js";

export const pinnedFactory = factoryAddress;
export const deployFeeCapBem = "0.15";

export interface PlanChip {
  name: string;
  gates: number;
  hash: string;
  tapedOut: boolean;
}

export interface StepSimulation {
  gas: bigint;
  gasSource: "estimate" | "fallback";
  staticCall: "ok" | "reverted";
}

export interface PlanStep {
  action: "approve" | "createCPU" | "mint" | "tapeout";
  target: string;
  gas: string;
  gasSource: "estimate" | "fallback";
  valueWei: string;
  staticCall: "ok" | "reverted";
}

export interface TapeoutPlan {
  format: "ceiling-tapeout-plan/1";
  account: string;
  processorName: string;
  deployFeeBemUnits: string;
  bemBalance: string;
  okbWei: string;
  chips: PlanChip[];
  chainId: number;
  factory: string;
  mode: "mainnet" | "fork";
  forkBlock?: number;
  bemDecimals: number;
  deployFeeBem: string;
  deployFeeCapBem: typeof deployFeeCapBem;
  deployFeeExceedsCap: boolean;
  nandGates: string;
  nandHeld: string;
  nandToMint: string;
  mintProtocolFee: string;
  mintProtocolFeeBem: string;
  mintPrice: string;
  tapeoutFee: string;
  tapeoutCount: number;
  tapeoutFeesTotal: string;
  estimatedGas: string;
  estimatedGasOkbWei: string;
  requiredBem: string;
  requiredBemHuman: string;
  requiredOkbWei: string;
  requiredOkb: string;
  bemShort: boolean;
  okbShort: boolean;
  balancesShort: boolean;
  processor: string | null;
  evalPending: boolean;
  steps: PlanStep[];
}

export interface PlanInput {
  account: string;
  processorName: string;
  chainId: number;
  factory: string;
  mode: "mainnet" | "fork";
  forkBlock?: number;
  bemDecimals: number;
  deployFee: bigint;
  bemBalance: bigint;
  okbWei: bigint;
  gasPrice: bigint;
  protocolFee: bigint;
  mintPrice: bigint;
  tapeoutFee: bigint;
  nandHeld: bigint;
  processor: string | null;
  factoryAllowance: bigint;
  transistorAllowance: bigint;
  chips: PlanChip[];
  verified: boolean;
  simulations?: Partial<Record<string, StepSimulation>>;
}

export interface SendContext {
  fork: boolean;
  sendFlag: boolean;
  confirm?: string;
  planHash: string;
  mainnetSend?: string;
  forkSend?: string;
  rpc: string;
  chainId: bigint;
  factory: string;
  mintPrice: bigint;
  deployFee: bigint;
  bemDecimals: number;
  bemBalance: bigint;
  requiredBem: bigint;
  okbWei: bigint;
  requiredOkbWei: bigint;
}

export function maxDeployFeeUnits(decimals: number): bigint {
  if (!Number.isInteger(decimals) || decimals < 2 || decimals > 18) {
    throw new Error("Unexpected BEM decimals");
  }
  // 0.15 BEM = 15 × 10^(decimals − 2). BEM on X Layer uses 8 decimals.
  return 15n * 10n ** BigInt(decimals - 2);
}

export function fallbackGas(action: PlanStep["action"], netlistBytes = 0): bigint {
  if (action === "approve") return 60_000n;
  if (action === "createCPU") return 900_000n;
  if (action === "mint") return 200_000n;
  const words = BigInt(Math.ceil(netlistBytes / 32));
  return 300_000n + words * 30_000n;
}

export function canonicalJson(value: unknown): string {
  if (value === undefined) throw new Error("Canonical plan JSON cannot contain undefined");
  if (typeof value === "bigint") throw new Error("Canonical plan JSON cannot contain bigint");
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

export function planHash(plan: TapeoutPlan): string {
  return keccak256(toUtf8Bytes(canonicalJson(plan)));
}

export function chipKey(name: string): string {
  const key = name.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  if (!/^[a-z0-9-]{1,48}$/.test(key) || key === "pricing" || key === "claims" || key === "policy") {
    throw new Error("Chip name must be new and use letters, numbers, or spaces");
  }
  return key;
}

export function loadPolicyParams(value: unknown, templateId?: string): Policy {
  const record = value && typeof value === "object" ? value as Record<string, unknown> : {};
  if (Array.isArray(record.templates) && templateId) {
    const found = (record.templates as Array<Record<string, unknown>>).find(item => item && item.id === templateId);
    if (!found) throw new Error(`Unknown policy template "${templateId}"`);
    return loadPolicyParams(found);
  }
  const params = record.params && typeof record.params === "object" ? record.params : value;
  return policyParams(params as Policy);
}

export function accountFromEnv(env: NodeJS.ProcessEnv): string {
  const key = env.CEILING_DEPLOYER_KEY;
  if (key) {
    try {
      return new Wallet(key).address;
    } catch {
      throw new Error("Invalid CEILING_DEPLOYER_KEY");
    }
  }
  if (!env.CEILING_DEPLOYER) throw new Error("Set CEILING_DEPLOYER to a public address or CEILING_DEPLOYER_KEY");
  return getAddress(env.CEILING_DEPLOYER);
}

export function redact(text: string, secret?: string): string {
  if (!secret) return text;
  return text.split(secret).join("[redacted]");
}

export function assertDistinctPaths(statePath: string, deploymentPath: string) {
  if (resolve(statePath) === resolve(deploymentPath)) {
    throw new Error("CEILING_TAPEOUT_STATE and the deployments file must be different paths");
  }
}

export function assertOutsideWorktree(statePath: string, root: string): string {
  const abs = resolve(statePath);
  const rel = relative(resolve(root), abs);
  const outside = rel === ".." || rel.startsWith(`..${sep}`);
  if (!outside) throw new Error("Set CEILING_TAPEOUT_STATE to a path outside the worktree");
  return abs;
}

export function parseArgs(argv: string[]) {
  const args = {
    send: false,
    fork: false,
    confirm: undefined as string | undefined,
    policy: undefined as string | undefined,
    name: undefined as string | undefined,
    evalCases: undefined as number | undefined,
  };
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === "--") continue;
    if (token === "--send") args.send = true;
    else if (token === "--fork") args.fork = true;
    else if (token === "--confirm") args.confirm = requiredValue(argv, ++i, token);
    else if (token === "--policy") args.policy = requiredValue(argv, ++i, token);
    else if (token === "--name") args.name = requiredValue(argv, ++i, token);
    else if (token === "--eval-cases") args.evalCases = Number(requiredValue(argv, ++i, token));
    else throw new Error(`Unknown argument ${token}`);
  }
  if (args.policy && !args.name) {
    if (/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(args.policy)) {
      args.name = args.policy;
    } else {
      throw new Error("--policy requires --name");
    }
  }
  if (args.name && !args.policy) throw new Error("--name requires --policy");
  return args;
}

function requiredValue(argv: string[], index: number, flag: string) {
  const value = argv[index];
  if (!value || value.startsWith("--")) throw new Error(`${flag} needs a value`);
  return value;
}

export function parseEvalCases(value: string | number | undefined, fallback = 10_000): number {
  const count = Number(value ?? fallback);
  if (!Number.isInteger(count) || count < 1 || count > 10_000) throw new Error("Invalid eval sample count");
  return count;
}

export function buildPlan(input: PlanInput): TapeoutPlan {
  const decimals = input.bemDecimals;
  const cap = maxDeployFeeUnits(decimals);
  const pending = input.chips.filter(chip => !chip.tapedOut);
  const pendingGates = pending.reduce((sum, chip) => sum + BigInt(chip.gates), 0n);
  const held = input.processor ? input.nandHeld : 0n;
  const nandToMint = held >= pendingGates ? 0n : pendingGates - held;
  const creating = input.processor === null;
  const mintCost = nandToMint === 0n ? 0n : input.protocolFee + input.mintPrice * nandToMint;
  const requiredBem = (creating ? input.deployFee : 0n) + mintCost;
  const steps: PlanStep[] = [];
  const push = (action: PlanStep["action"], target: string, value: bigint, bytes = 0) => {
    const key = `${action}:${target}`;
    const simulated = input.simulations?.[key];
    const gas = simulated?.gas ?? fallbackGas(action, bytes);
    steps.push({
      action, target,
      gas: gas.toString(),
      gasSource: simulated?.gasSource ?? "fallback",
      valueWei: value.toString(),
      staticCall: simulated?.staticCall ?? "reverted",
    });
  };
  if (creating && input.factoryAllowance < input.deployFee) push("approve", "factory", 0n);
  if (creating) push("createCPU", input.processorName, 0n);
  if (nandToMint > 0n && input.transistorAllowance < mintCost) push("approve", "transistors", 0n);
  if (nandToMint > 0n) push("mint", "NAND", 0n);
  for (const chip of pending) push("tapeout", chip.name, input.tapeoutFee, chip.gates * 7);

  const estimatedGas = steps.reduce((sum, step) => sum + BigInt(step.gas), 0n);
  const tapeoutFees = input.tapeoutFee * BigInt(pending.length);
  const gasCost = steps.reduce((sum, step) => sum + BigInt(step.gas) * input.gasPrice, 0n);
  const requiredOkbWei = tapeoutFees + gasCost;
  const bemShort = input.bemBalance < requiredBem;
  const okbShort = input.okbWei < requiredOkbWei;
  const plan: TapeoutPlan = {
    format: "ceiling-tapeout-plan/1",
    account: getAddress(input.account),
    processorName: input.processorName,
    deployFeeBemUnits: input.deployFee.toString(),
    bemBalance: input.bemBalance.toString(),
    okbWei: input.okbWei.toString(),
    chips: input.chips,
    chainId: input.chainId,
    factory: getAddress(input.factory),
    mode: input.mode,
    bemDecimals: decimals,
    deployFeeBem: formatUnits(input.deployFee, decimals),
    deployFeeCapBem,
    deployFeeExceedsCap: input.deployFee > cap,
    nandGates: input.chips.reduce((sum, chip) => sum + BigInt(chip.gates), 0n).toString(),
    nandHeld: held.toString(),
    nandToMint: nandToMint.toString(),
    mintProtocolFee: input.protocolFee.toString(),
    mintProtocolFeeBem: formatUnits(input.protocolFee, decimals),
    mintPrice: input.mintPrice.toString(),
    tapeoutFee: input.tapeoutFee.toString(),
    tapeoutCount: pending.length,
    tapeoutFeesTotal: tapeoutFees.toString(),
    estimatedGas: estimatedGas.toString(),
    estimatedGasOkbWei: gasCost.toString(),
    requiredBem: requiredBem.toString(),
    requiredBemHuman: formatUnits(requiredBem, decimals),
    requiredOkbWei: requiredOkbWei.toString(),
    requiredOkb: formatUnits(requiredOkbWei, 18),
    bemShort,
    okbShort,
    balancesShort: bemShort || okbShort,
    processor: input.processor ? getAddress(input.processor) : null,
    evalPending: !input.verified,
    steps,
  };
  if (input.forkBlock !== undefined) plan.forkBlock = input.forkBlock;
  return plan;
}

export function renderPlan(plan: TapeoutPlan, extras: {planHash: string, readBlock: number}): string {
  const legacy = {
    account: plan.account,
    processorName: plan.processorName,
    deployFeeBemUnits: plan.deployFeeBemUnits,
    bemBalance: plan.bemBalance,
    okbWei: plan.okbWei,
    chips: plan.chips.map(({name, gates, hash}) => ({name, gates, hash})),
  };
  return `${JSON.stringify(legacy)}\n${JSON.stringify({...extras, ...plan}, null, 2)}\n`;
}

export function renderReport(env: NodeJS.ProcessEnv, input: Omit<PlanInput, "account">): string {
  const plan = buildPlan({...input, account: accountFromEnv(env)});
  return renderPlan(plan, {planHash: planHash(plan), readBlock: 0});
}

export function assertCanSend(ctx: SendContext) {
  if (ctx.fork) {
    if (ctx.forkSend !== "1") throw new Error("Fork sends require CEILING_FORK_SEND=1");
    assertLoopback(ctx.rpc);
  } else {
    if (!ctx.sendFlag) throw new Error("Refusing to send without --send");
    if (ctx.mainnetSend !== "1") throw new Error("Refusing to send without CEILING_MAINNET_SEND=1");
    if (!ctx.confirm) throw new Error("Refusing to send without --confirm <planHash>");
    if (ctx.confirm.toLowerCase() !== ctx.planHash.toLowerCase()) {
      throw new Error("Refusing to send: --confirm does not match planHash");
    }
  }
  if (ctx.chainId !== 196n) throw new Error("Expected X Layer chain ID 196");
  if (getAddress(ctx.factory) !== getAddress(pinnedFactory)) {
    throw new Error("TapeOut factory address differs from the pinned constant");
  }
  if (ctx.mintPrice !== 0n) throw new Error("Expected zero NAND mint price");
  if (ctx.deployFee > maxDeployFeeUnits(ctx.bemDecimals)) {
    throw new Error("Refusing to send: deploy fee exceeds 0.15 BEM");
  }
  if (ctx.bemBalance < ctx.requiredBem) throw new Error("Refusing to send: BEM balance is short");
  if (ctx.okbWei < ctx.requiredOkbWei) throw new Error("Refusing to send: OKB balance is short");
}

export function decide(ctx: SendContext): "dry-run" | "send" {
  if (ctx.fork && ctx.sendFlag) throw new Error("Fork sends use CEILING_FORK_SEND=1 and --fork, not --send");
  const requested = ctx.fork ? ctx.forkSend === "1" : ctx.sendFlag;
  if (!requested) return "dry-run";
  assertCanSend(ctx);
  return "send";
}

export function assertLoopback(rpc: string) {
  let url: URL;
  try {
    url = new URL(rpc);
  } catch {
    throw new Error("Fork sends require an HTTP loopback Anvil RPC");
  }
  if (url.protocol !== "http:" || url.hostname !== "127.0.0.1") {
    throw new Error("Fork sends require an HTTP loopback Anvil RPC");
  }
}

export interface DeploymentFields {
  processor: string;
  circuits: Record<string, string>;
  netlistHashes: Record<string, string>;
  txs: Record<string, string>;
  block: number;
}

export function mergeDeployment(existing: unknown, next: DeploymentFields) {
  const prev = existing && typeof existing === "object" ? existing as Record<string, unknown> : {};
  return {
    ...prev,
    chainId: 196,
    processor: getAddress(next.processor),
    circuits: {...record(prev.circuits), ...next.circuits},
    netlistHashes: {...record(prev.netlistHashes), ...next.netlistHashes},
    txs: {...record(prev.txs), ...next.txs},
    block: next.block,
  };
}

function record(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
}

export function defaultDeploymentsPath(mode: "mainnet" | "fork", override?: string) {
  if (override) return override;
  return mode === "fork" ? "deployments/xlayer-fork.json" : "deployments/xlayer-mainnet.json";
}
