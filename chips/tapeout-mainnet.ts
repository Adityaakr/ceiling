import { chmod, mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { AbiCoder, Contract, Interface, JsonRpcProvider, JsonRpcSigner, Wallet, getAddress,
  keccak256, toBeHex, zeroPadValue, type Signer } from "ethers";
import { compileClaims, compilePolicy, compilePricing, demoPolicy, type Chip } from "./index.js";
import { checkEval, bemAddress } from "./tapeout.js";
import { parseTapeoutChips, tapeoutChipRecord } from "../deployments/chips.js";
import { accountFromEnv, assertDistinctPaths, assertOutsideWorktree, buildPlan, canonicalJson, chipKey, decide,
  defaultDeploymentsPath, fallbackGas, loadPolicyParams, mergeDeployment, parseArgs, parseEvalCases,
  pinnedFactory, planHash, redact, renderPlan, type PlanInput, type PlanStep, type StepSimulation,
  type TapeoutPlan } from "./tapeout-plan.js";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const multicallAddress = "0xcA11bde05977b3631167028862bE2a173976CA11";
const coder = AbiCoder.defaultAbiCoder();
const cpuArgs = ["CLNG", "Ceiling agent cover", 10_000n, 0n] as const;

const factoryIface = new Interface([
  "function deployFee() view returns (uint256)",
  "function protocolFee() view returns (uint256)",
  "function cpuCount() view returns (uint256)",
  "function cpuAt(uint256) view returns (address)",
  "function isCPU(address) view returns (bool)",
  "function createCPU(string,string,string,uint256,uint256) payable returns (address,address)",
  "event CPUCreated(address indexed circuits,address indexed transistors,address indexed creator,string name,uint256 supply,uint256 mintPrice)",
]);
const bemIface = new Interface([
  "function decimals() view returns (uint8)",
  "function balanceOf(address) view returns (uint256)",
  "function allowance(address,address) view returns (uint256)",
  "function approve(address,uint256) returns (bool)",
]);
const cpuIface = new Interface([
  "function name() view returns (string)",
  "function transistors() view returns (address)",
  "function TAPEOUT_FEE() view returns (uint256)",
  "function nextId() view returns (uint256)",
  "function netlist(uint256) view returns (bytes)",
  "function circuitInfo(uint256) view returns (uint32,uint32,uint32,uint32)",
  "function tapeout(bytes,uint32,uint32) payable returns (uint256)",
  "function eval(uint256,bytes) view returns (bytes)",
]);
const transistorIface = new Interface([
  "function creator() view returns (address)",
  "function mintPrice() view returns (uint256)",
  "function protocolFee() view returns (uint256)",
  "function balanceOf(address,uint256) view returns (uint256)",
  "function supplyCap() view returns (uint256)",
  "function minted() view returns (uint256)",
  "function mint(uint256,uint256) payable",
]);

interface Design {
  name: string;
  chip: Chip;
  hash: string;
  gates: number;
}

interface Journal {
  mode: "mainnet" | "fork";
  forkHash: string | null;
  account: string;
  processorName: string;
  processor?: string;
  txs: Record<string, string>;
  ids: Record<string, string>;
  verifiedHashes: Record<string, string>;
  evalCases: number;
  block?: number;
}

function designsFrom(policy?: {name: string, chip: Chip}, primaryPolicy = demoPolicy): Design[] {
  const rows: [string, Chip][] = [
    ["pricing", compilePricing()],
    ["claims", compileClaims()],
    ["policy", compilePolicy(primaryPolicy)],
  ];
  if (policy) rows.push([policy.name, policy.chip]);
  return rows.map(([name, chip]) => ({
    name, chip, hash: keccak256(chip.netlist), gates: chip.netlist.length / 7,
  }));
}

function hex32(value: bigint) {
  return zeroPadValue(toBeHex(value), 32);
}

function mapSlot(address: string, slot: number) {
  return keccak256(coder.encode(["address", "uint256"], [address, slot]));
}

function allowanceSlot(owner: string, spender: string, slot: number) {
  return keccak256(coder.encode(["address", "uint256"], [spender, mapSlot(owner, slot)]));
}

function txLabel(step: PlanStep) {
  if (step.action === "approve" && step.target === "factory") return "approveFactory";
  if (step.action === "approve") return "approveTransistors";
  if (step.action === "createCPU") return "createCPU";
  if (step.action === "mint") return "mint";
  return step.target;
}

async function aggregate(provider: JsonRpcProvider, calls: {target: string, data: string}[]) {
  const mc = new Contract(multicallAddress, [
    "function aggregate3(tuple(address target, bool allowFailure, bytes callData)[] calls) payable returns (tuple(bool success, bytes returnData)[])",
  ], provider);
  const out: string[] = [];
  for (let i = 0; i < calls.length; i += 120) {
    const batch = calls.slice(i, i + 120).map(call => ({
      target: call.target, allowFailure: false, callData: call.data,
    }));
    const rows = await mc.aggregate3.staticCall(batch);
    for (const row of rows) {
      if (!row.success) throw new Error("Multicall failed");
      out.push(row.returnData);
    }
  }
  return out;
}

async function findSlot(provider: JsonRpcProvider, data: string, keyFor: (slot: number) => string) {
  const probe = bemAddress;
  for (let slot = 0; slot < 20; slot++) {
    const out = await provider.send("eth_call", [{to: probe, data}, "latest", {
      [probe]: {stateDiff: {[keyFor(slot)]: hex32(424242n)}},
    }]);
    if (BigInt(out) === 424242n) return slot;
  }
  throw new Error("Could not locate a BEM storage slot");
}

async function bemSlots(provider: JsonRpcProvider) {
  try {
    const probe = "0x0000000000000000000000000000000000000001";
    const spender = "0x0000000000000000000000000000000000000002";
    const balance = bemIface.encodeFunctionData("balanceOf", [probe]);
    const allowance = bemIface.encodeFunctionData("allowance", [probe, spender]);
    return {
      balance: await findSlot(provider, balance, slot => mapSlot(probe, slot)),
      allowance: await findSlot(provider, allowance, slot => allowanceSlot(probe, spender, slot)),
    };
  } catch {
    return null;
  }
}

function fundingOverride(account: string, spender: string, slots: {balance: number, allowance: number}) {
  return {
    [bemAddress]: {stateDiff: {
      [mapSlot(account, slots.balance)]: hex32(10n ** 18n),
      [allowanceSlot(account, spender, slots.allowance)]: hex32(10n ** 18n),
    }},
    [account]: {balance: hex32(10n ** 21n)},
  };
}

async function simulate(provider: JsonRpcProvider, from: string, to: string, data: string, value: bigint,
  fallback: bigint, overrides?: Record<string, unknown>): Promise<StepSimulation> {
  const request = {from, to, data, value};
  let staticCall: StepSimulation["staticCall"] = "reverted";
  try {
    await provider.call(request);
    staticCall = "ok";
  } catch { /* the live account cannot run this transaction yet */ }
  try {
    return {gas: await provider.estimateGas(request), gasSource: "estimate", staticCall};
  } catch { /* try a funded eth_call override, which does not send */ }
  if (overrides) {
    const raw = {from, to, data, value: value === 0n ? "0x0" : toBeHex(value)};
    try {
      return {
        gas: BigInt(await provider.send("eth_estimateGas", [raw, "latest", overrides])),
        gasSource: "estimate",
        staticCall,
      };
    } catch { /* fall through */ }
  }
  return {gas: fallback, gasSource: "fallback", staticCall};
}

async function findProcessor(provider: JsonRpcProvider, account: string, processorName: string, forkBlock?: number) {
  if (forkBlock !== undefined) return findForkProcessor(provider, account, processorName, forkBlock);
  const count = Number(await new Contract(pinnedFactory, factoryIface, provider).cpuCount());
  if (count === 0) return null;
  console.error(`Reading ${count} TapeOut processors`);
  const addresses = (await aggregate(provider, Array.from({length: count}, (_, index) => ({
    target: pinnedFactory, data: factoryIface.encodeFunctionData("cpuAt", [index]),
  })))).map(data => getAddress(factoryIface.decodeFunctionResult("cpuAt", data)[0] as string));
  const names = await aggregate(provider, addresses.map(target => ({
    target, data: cpuIface.encodeFunctionData("name"),
  })));
  const transistors = await aggregate(provider, addresses.map(target => ({
    target, data: cpuIface.encodeFunctionData("transistors"),
  })));
  const creators = await aggregate(provider, transistors.map(data => ({
    target: getAddress(cpuIface.decodeFunctionResult("transistors", data)[0] as string),
    data: transistorIface.encodeFunctionData("creator"),
  })));
  const matches: {address: string, transistors: string}[] = [];
  addresses.forEach((address, index) => {
    const creator = getAddress(transistorIface.decodeFunctionResult("creator", creators[index])[0] as string);
    const name = cpuIface.decodeFunctionResult("name", names[index])[0] as string;
    if (creator === account && name === processorName) {
      const transistor = getAddress(cpuIface.decodeFunctionResult("transistors", transistors[index])[0] as string);
      matches.push({address, transistors: transistor});
    }
  });
  if (matches.length > 1) throw new Error("Expected one matching processor");
  return matches[0] ?? null;
}

async function findForkProcessor(provider: JsonRpcProvider, account: string, processorName: string, forkBlock: number) {
  const head = await provider.getBlockNumber();
  if (head <= forkBlock) return null;
  const factory = new Contract(pinnedFactory, [
    "event CPUCreated(address indexed circuits,address indexed transistors,address indexed creator,string name,uint256 supply,uint256 mintPrice)",
  ], provider);
  const logs = await factory.queryFilter(factory.filters.CPUCreated(null, null, account), forkBlock + 1);
  const matching = logs.filter(log => "args" in log && log.args.name === processorName);
  if (matching.length > 1) throw new Error("Expected one matching processor");
  if (matching.length !== 1 || !("args" in matching[0])) return null;
  return {
    address: getAddress(matching[0].args.circuits as string),
    transistors: getAddress(matching[0].args.transistors as string),
  };
}

async function tapedOut(cpu: Contract) {
  const next = BigInt(await cpu.nextId());
  const known = new Map<string, bigint>();
  for (let id = 1n; id <= next; id++) known.set(keccak256(await cpu.netlist(id)), id);
  return known;
}

async function readJournal(path: string): Promise<Journal | null> {
  try {
    const info = await stat(path);
    if ((info.mode & 0o777) !== 0o600) throw new Error("State file must be mode 0600");
    const saved = JSON.parse(await readFile(path, "utf8")) as Partial<Journal>;
    return {
      mode: saved.mode ?? "mainnet",
      forkHash: saved.forkHash ?? null,
      account: saved.account ?? "",
      processorName: saved.processorName ?? "",
      processor: saved.processor,
      txs: saved.txs ?? {},
      ids: saved.ids ?? {},
      verifiedHashes: saved.verifiedHashes ?? {},
      evalCases: saved.evalCases ?? 0,
      block: saved.block,
    };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

export async function writeJournal(path: string, secret: string | undefined, journal: Journal) {
  const abs = assertOutsideWorktree(path, repoRoot);
  const text = JSON.stringify(journal, null, 2) + "\n";
  if (secret && text.includes(secret)) throw new Error("Refusing to write a state file that contains key material");
  await mkdir(dirname(abs), {recursive: true});
  const tmp = `${abs}.tmp`;
  await writeFile(tmp, text, {mode: 0o600});
  await chmod(tmp, 0o600);
  await rename(tmp, abs);
  await chmod(abs, 0o600);
  if (((await stat(abs)).mode & 0o777) !== 0o600) throw new Error("State file must be mode 0600");
}

async function writeDeployment(path: string, next: Parameters<typeof mergeDeployment>[1], fork: boolean) {
  let existing: unknown = null;
  try {
    existing = JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const merged = mergeDeployment(existing, next);
  const chips = tapeoutChipRecord({
    processor: merged.processor,
    circuits: merged.circuits,
    netlistHashes: merged.netlistHashes,
    txs: merged.txs,
    block: merged.block,
    fork,
  });
  const file = {...merged, ...chips};
  parseTapeoutChips(file);
  if (existing && canonicalJson(existing) === canonicalJson(file)) return;
  await mkdir(dirname(path), {recursive: true});
  const tmp = `${path}.tmp`;
  await writeFile(tmp, JSON.stringify(file, null, 2) + "\n");
  await rename(tmp, path);
}

async function forkPin(provider: JsonRpcProvider) {
  let info: {forkConfig?: {forkBlockNumber?: number | string}};
  try {
    info = await provider.send("anvil_nodeInfo", []);
  } catch {
    throw new Error("Expected a pinned X Layer Anvil fork");
  }
  const forkBlock = Number(info.forkConfig?.forkBlockNumber);
  if (!Number.isSafeInteger(forkBlock) || forkBlock <= 0) throw new Error("Expected a pinned X Layer Anvil fork");
  const forkHash = (await provider.getBlock(forkBlock))?.hash ?? null;
  if (!forkHash) throw new Error("Expected a pinned X Layer Anvil fork");
  return {forkBlock, forkHash};
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const env = process.env;
  const secret = env.CEILING_DEPLOYER_KEY;
  const account = accountFromEnv(env);
  if (env.CEILING_FACTORY && getAddress(env.CEILING_FACTORY) !== getAddress(pinnedFactory)) {
    throw new Error("TapeOut factory address differs from the pinned constant");
  }
  const rpc = env.XLAYER_RPC_URL ?? "https://rpc.xlayer.tech";
  const provider = new JsonRpcProvider(rpc, 196, {staticNetwork: true, cacheTimeout: -1});
  try {
    const mode = args.fork ? "fork" as const : "mainnet" as const;
    const chainId = BigInt(await provider.send("eth_chainId", []));
    if (chainId !== 196n) throw new Error("Expected X Layer chain ID 196");
    if (await provider.getCode(pinnedFactory) === "0x") throw new Error("TapeOut factory has no code");
    const pin = mode === "fork" ? await forkPin(provider) : null;
    const processorName = env.CEILING_CPU_NAME ?? "Ceiling";
    const primaryPolicy = env.CEILING_POLICY_PARAMS ? loadPrimaryPolicy(env.CEILING_POLICY_PARAMS) : demoPolicy;
    const extra = args.policy ? loadExtra(args.policy, args.name ?? "") : undefined;
    const designs = designsFrom(extra, primaryPolicy);
    if (designs.some(design => !Number.isInteger(design.gates))) throw new Error("Invalid netlist");
    const factory = new Contract(pinnedFactory, factoryIface, provider);
    const bem = new Contract(bemAddress, bemIface, provider);
    const [deployFee, factoryProtocolFee, decimals, bemBalance, okbWei, feeData, readBlock, found] =
      await Promise.all([
        factory.deployFee() as Promise<bigint>,
        factory.protocolFee() as Promise<bigint>,
        bem.decimals() as Promise<bigint>,
        bem.balanceOf(account) as Promise<bigint>,
        provider.getBalance(account),
        provider.getFeeData(),
        provider.getBlockNumber(),
        findProcessor(provider, account, processorName, pin?.forkBlock),
      ]);
    const gasPrice = feeData.gasPrice ?? feeData.maxFeePerGas;
    if (gasPrice == null) throw new Error("RPC did not return a gas price");
    const cpu = found ? new Contract(found.address, cpuIface, provider) : null;
    const transistor = found ? new Contract(found.transistors, transistorIface, provider) : null;
    const known = cpu ? await tapedOut(cpu) : new Map<string, bigint>();
    const [mintPrice, protocolFee, nandHeld, factoryAllowance, transistorAllowance, tapeoutFee] = await Promise.all([
      transistor ? transistor.mintPrice() as Promise<bigint> : Promise.resolve(0n),
      transistor ? transistor.protocolFee() as Promise<bigint> : Promise.resolve(factoryProtocolFee),
      transistor ? transistor.balanceOf(account, 0n) as Promise<bigint> : Promise.resolve(0n),
      bem.allowance(account, pinnedFactory) as Promise<bigint>,
      transistor ? bem.allowance(account, found!.transistors) as Promise<bigint> : Promise.resolve(0n),
      cpu ? cpu.TAPEOUT_FEE() as Promise<bigint> :
        new Contract(await factory.cpuAt(0), cpuIface, provider).TAPEOUT_FEE() as Promise<bigint>,
    ]);
    const statePath = env.CEILING_TAPEOUT_STATE;
    const journal = statePath ? await readJournal(assertOutsideWorktree(statePath, repoRoot)) : null;
    if (journal && (journal.mode !== mode || journal.forkHash !== (pin?.forkHash ?? null) ||
      journal.account !== account || journal.processorName !== processorName)) {
      throw new Error("Tape-out state file identity mismatch");
    }
    const evalCases = parseEvalCases(args.evalCases ?? env.CEILING_EVAL_CASES ?? env.CEILING_FORK_EVAL_CASES);
    const verified = !!journal && journal.evalCases >= evalCases && designs.every(design =>
      journal.verifiedHashes?.[design.name] === design.hash && known.get(design.hash) !== undefined);
    const draftInput: PlanInput = {
      account, processorName, chainId: Number(chainId), factory: pinnedFactory, mode,
      forkBlock: pin?.forkBlock, bemDecimals: Number(decimals), deployFee, bemBalance, okbWei, gasPrice,
      protocolFee, mintPrice, tapeoutFee, nandHeld, processor: found?.address ?? null,
      factoryAllowance, transistorAllowance,
      chips: designs.map(design => ({
        name: design.name, gates: design.gates, hash: design.hash, tapedOut: known.has(design.hash),
      })),
      verified,
    };
    const draft = buildPlan(draftInput);
    const slots = await bemSlots(provider);
    const simulations: NonNullable<PlanInput["simulations"]> = {};
    for (const step of draft.steps) {
      simulations[`${step.action}:${step.target}`] = await simulateStep(
        provider, account, step, designs, found, deployFee, protocolFee, mintPrice, tapeoutFee,
        BigInt(draft.nandToMint), slots);
    }
    const plan = buildPlan({...draftInput, simulations});
    const hash = planHash(plan);
    const report = renderPlan(plan, {planHash: hash, readBlock});
    console.log(redact(report.trimEnd(), secret));
    if (plan.steps.length === 0 && !plan.evalPending) {
      console.log("Tape-out already complete; no transactions sent");
      return;
    }
    const action = decide({
      fork: mode === "fork", sendFlag: args.send, confirm: args.confirm, planHash: hash,
      mainnetSend: env.CEILING_MAINNET_SEND, forkSend: env.CEILING_FORK_SEND, rpc,
      chainId, factory: pinnedFactory, mintPrice, deployFee, bemDecimals: Number(decimals),
      bemBalance, requiredBem: BigInt(plan.requiredBem), okbWei, requiredOkbWei: BigInt(plan.requiredOkbWei),
    });
    if (action === "dry-run") {
      console.log("dry run: no transactions sent");
      return;
    }
    if (!statePath) throw new Error("Set CEILING_TAPEOUT_STATE to a path outside the worktree");
    assertDistinctPaths(statePath, resolve(repoRoot, defaultDeploymentsPath(mode, env.CEILING_DEPLOYMENTS_FILE)));
    const current: Journal = journal ?? {
      mode, forkHash: pin?.forkHash ?? null, account, processorName,
      txs: {}, ids: {}, verifiedHashes: {}, evalCases: 0,
    };
    if (found) current.processor = found.address;
    await writeJournal(statePath, secret, current);
    await broadcast(provider, env, account, secret, designs, plan, current, statePath, evalCases);
  } finally {
    provider.destroy();
  }
}

function loadPrimaryPolicy(path: string) {
  const text = readFileSync(path, "utf8");
  if (text.length > 100_000) throw new Error("Policy params file is too large");
  return loadPolicyParams(JSON.parse(text));
}

function loadExtra(pathOrTemplate: string, name: string) {
  const isTemplateSlug = /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(pathOrTemplate) && !existsSync(pathOrTemplate);
  const sourcePath = isTemplateSlug ? resolve(repoRoot, "deployments/templates.json") : pathOrTemplate;
  const text = readFileSync(sourcePath, "utf8");
  if (text.length > 100_000) throw new Error("Policy params file is too large");
  const key = chipKey(name || pathOrTemplate);
  try {
    const templateId = isTemplateSlug ? pathOrTemplate : name || undefined;
    return {name: key, chip: compilePolicy(loadPolicyParams(JSON.parse(text), templateId))};
  } catch (error) {
    if (error instanceof Error && (error.message.startsWith("Chip name") || error.message.startsWith("Unknown policy template"))) {
      throw error;
    }
    throw new Error("Policy params must be integers. Template gaps are TODO(aditya).");
  }
}

async function simulateStep(provider: JsonRpcProvider, account: string, step: PlanStep, designs: Design[],
  found: {address: string, transistors: string} | null, deployFee: bigint, protocolFee: bigint,
  mintPrice: bigint, tapeoutFee: bigint, nandToMint: bigint,
  slots: {balance: number, allowance: number} | null): Promise<StepSimulation> {
  const overridesFor = (spender: string) => slots ? fundingOverride(account, spender, slots) : undefined;
  if (step.action === "approve" && step.target === "factory") {
    const data = bemIface.encodeFunctionData("approve", [pinnedFactory, deployFee]);
    return simulate(provider, account, bemAddress, data, 0n, fallbackGas("approve"), overridesFor(pinnedFactory));
  }
  if (step.action === "createCPU") {
    const data = factoryIface.encodeFunctionData("createCPU", [step.target, ...cpuArgs]);
    return simulate(provider, account, pinnedFactory, data, 0n, fallbackGas("createCPU"), overridesFor(pinnedFactory));
  }
  if (step.action === "approve") {
    const spender = found?.transistors ?? pinnedFactory;
    const amount = protocolFee + mintPrice * nandToMint;
    const data = bemIface.encodeFunctionData("approve", [spender, amount]);
    return simulate(provider, account, bemAddress, data, 0n, fallbackGas("approve"), overridesFor(spender));
  }
  if (step.action === "mint") {
    const data = transistorIface.encodeFunctionData("mint", [0n, nandToMint]);
    if (!found) return simulate(provider, account, pinnedFactory, data, 0n, fallbackGas("mint"));
    return simulate(provider, account, found.transistors, data, 0n, fallbackGas("mint"), overridesFor(found.transistors));
  }
  const design = designs.find(item => item.name === step.target);
  const bytes = (design?.gates ?? 0) * 7;
  const data = design
    ? cpuIface.encodeFunctionData("tapeout", [design.chip.netlist, design.chip.nIn, design.chip.nOut])
    : "0x";
  if (!design || !found) return simulate(provider, account, pinnedFactory, data, tapeoutFee, fallbackGas("tapeout", bytes));
  return simulate(provider, account, found.address, data, tapeoutFee, fallbackGas("tapeout", bytes),
    {[account]: {balance: hex32(10n ** 21n)}});
}

async function broadcast(provider: JsonRpcProvider, env: NodeJS.ProcessEnv, account: string, secret: string | undefined,
  designs: Design[], plan: TapeoutPlan, journal: Journal, statePath: string, evalCases: number) {
  const signer = await signerFor(provider, env, account, plan.mode === "fork");
  const factory = new Contract(pinnedFactory, factoryIface, provider);
  const bem = new Contract(bemAddress, bemIface, provider);
  let processor = plan.processor;
  let transistors = processor ? getAddress(await new Contract(processor, cpuIface, provider).transistors()) : null;

  for (const step of plan.steps) {
    if (step.action === "approve" && step.target === "factory") {
      if (await bem.allowance(account, pinnedFactory) >= BigInt(plan.deployFeeBemUnits)) continue;
      await send(signer, bem, "approve", [pinnedFactory, BigInt(plan.deployFeeBemUnits)], 0n,
        txLabel(step), journal, statePath, secret);
    } else if (step.action === "createCPU") {
      if (!processor) {
        const receipt = await send(signer, factory, "createCPU", [plan.processorName, ...cpuArgs], 0n,
          txLabel(step), journal, statePath, secret);
        const created = receipt.logs.map(log => {
          try { return factoryIface.parseLog(log); } catch { return null; }
        }).find(log => log?.name === "CPUCreated");
        if (!created) throw new Error("Expected one matching processor");
        processor = getAddress(created.args.circuits as string);
        transistors = getAddress(created.args.transistors as string);
        if (!await factory.isCPU(processor)) throw new Error("Expected processor in the TapeOut factory");
        journal.processor = processor;
        await writeJournal(statePath, secret, journal);
      }
    } else if (step.action === "approve" || step.action === "mint" || step.action === "tapeout") {
      if (!processor || !transistors) throw new Error("Processor was not created");
      const cpu = new Contract(processor, cpuIface, provider);
      const transistor = new Contract(transistors, transistorIface, provider);
      const price = await transistor.mintPrice() as bigint;
      if (price !== 0n) throw new Error("Expected zero NAND mint price");
      const feeNow = await cpu.TAPEOUT_FEE() as bigint;
      if (feeNow !== BigInt(plan.tapeoutFee)) throw new Error("Chain state changed after the plan; run the dry run again");
      if (step.action === "approve") {
        const cost = (await transistor.protocolFee() as bigint) + price * BigInt(plan.nandToMint);
        if (await bem.allowance(account, transistors) < cost) {
          await send(signer, bem, "approve", [transistors, cost], 0n, txLabel(step), journal, statePath, secret);
        }
      } else if (step.action === "mint") {
        let pending = 0n;
        for (const design of designs) if (!await hasChip(cpu, design)) pending += BigInt(design.gates);
        const have = await transistor.balanceOf(account, 0n) as bigint;
        if (have < pending) {
          const amount = pending - have;
          if (amount > BigInt(plan.nandToMint)) throw new Error("Chain state changed after the plan; run the dry run again");
          const cap = await transistor.supplyCap() as bigint;
          const minted = await transistor.minted() as bigint;
          if (minted + amount > cap) throw new Error("NAND supply cap is too small for this tape-out");
          await send(signer, transistor, "mint", [0n, amount], 0n, txLabel(step), journal, statePath, secret);
        }
      } else {
        const design = designs.find(item => item.name === step.target);
        if (!design) throw new Error(`Missing chip ${step.target}`);
        if (!await hasChip(cpu, design)) {
          await send(signer, cpu, "tapeout", [design.chip.netlist, design.chip.nIn, design.chip.nOut], feeNow,
            txLabel(step), journal, statePath, secret);
        }
      }
    }
  }

  if (!processor) throw new Error("Processor was not created");
  const cpu = new Contract(processor, cpuIface, provider);
  const ids = await tapedOut(cpu);
  for (const design of designs) {
    const id = ids.get(design.hash);
    if (id === undefined) throw new Error(`Tape-out missing for ${design.name}`);
    journal.ids[design.name] = id.toString();
    if (journal.verifiedHashes[design.name] === design.hash && journal.evalCases >= evalCases) continue;
    const [nIn, nOut, nState, gates] = (await cpu.circuitInfo(id)).map(Number);
    if (nIn !== design.chip.nIn || nOut !== design.chip.nOut || nState !== 0 || gates !== design.gates) {
      throw new Error(`TapeOut metadata mismatch for ${design.name}`);
    }
    await checkEval(cpu, id, design.chip, evalCases, done => console.log(`${design.name} eval ${done}/${evalCases}`));
    console.log(`${design.name} #${id}: ${evalCases} eval matches`);
    journal.verifiedHashes[design.name] = design.hash;
  }
  journal.evalCases = evalCases;
  journal.block = await provider.getBlockNumber();
  journal.processor = processor;
  await writeJournal(statePath, secret, journal);
  const deployment = resolve(repoRoot, defaultDeploymentsPath(plan.mode, env.CEILING_DEPLOYMENTS_FILE));
  await writeDeployment(deployment, {
    processor,
    circuits: journal.ids,
    netlistHashes: Object.fromEntries(designs.map(design => [design.name, design.hash])),
    txs: journal.txs,
    block: journal.block,
  }, plan.mode === "fork");
  console.log(`Recorded ${deployment}`);
}

async function hasChip(cpu: Contract, design: Design) {
  const next = BigInt(await cpu.nextId());
  for (let id = 1n; id <= next; id++) {
    if (keccak256(await cpu.netlist(id)) === design.hash) return true;
  }
  return false;
}

async function signerFor(provider: JsonRpcProvider, env: NodeJS.ProcessEnv, account: string, fork: boolean): Promise<Signer> {
  if (env.CEILING_DEPLOYER_KEY) {
    try {
      return new Wallet(env.CEILING_DEPLOYER_KEY, provider);
    } catch {
      throw new Error("Invalid CEILING_DEPLOYER_KEY");
    }
  }
  if (!fork) throw new Error("Set CEILING_DEPLOYER_KEY");
  await provider.send("anvil_impersonateAccount", [account]);
  return new JsonRpcSigner(provider, account);
}

async function send(signer: Signer, contract: Contract, method: string, args: readonly unknown[], value: bigint,
  label: string, journal: Journal, statePath: string, secret: string | undefined) {
  const call = (contract.connect(signer) as Contract).getFunction(method);
  await call.staticCall(...args, {value});
  const tx = await call.send(...args, {value});
  const receipt = await tx.wait();
  if (!receipt || receipt.status !== 1) throw new Error(`${method} failed`);
  console.log(redact(`${label} ${tx.hash}`, secret));
  journal.txs[label] = tx.hash;
  journal.block = receipt.blockNumber;
  await writeJournal(statePath, secret, journal);
  return receipt;
}

function ranAsScript() {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return import.meta.url === pathToFileURL(realpathSync(entry)).href;
  } catch {
    return false;
  }
}

if (ranAsScript()) {
  const secret = process.env.CEILING_DEPLOYER_KEY;
  try {
    await main();
  } catch (error) {
    const message = error instanceof Error ? error.message : "Tape-out failed";
    console.error(redact(message, secret));
    process.exitCode = 1;
  }
}
