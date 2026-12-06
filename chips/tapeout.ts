import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { Contract, JsonRpcProvider, JsonRpcSigner, Wallet, getAddress, hexlify, keccak256 } from "ethers";
import { adder16, closureGateCount, compileClaims, compilePolicy, compilePolicyRef, compilePricing,
  demoPolicy, le16, le5, pack, policyParams, refKey, simulator, topLevelNandCount, type Chip,
  type PolicyCells } from "./index.js";
import { factoryAddress, readAbi } from "../prover/chain.js";

const bemAddress = "0x60e62efa9405d6873c5deabd4e6cc91c25363952";
const factoryAbi = [
  "function deployFee() view returns(uint256)",
  "function isCPU(address) view returns(bool)",
  "function createCPU(string,string,string,uint256,uint256) payable returns(address,address)",
  "event CPUCreated(address indexed circuits,address indexed transistors,address indexed creator,string name,uint256 supply,uint256 mintPrice)",
];
const bemAbi = [
  "function balanceOf(address) view returns(uint256)",
  "function allowance(address,address) view returns(uint256)",
  "function approve(address,uint256) returns(bool)",
];
const transistorAbi = [
  "function balanceOf(address,uint256) view returns(uint256)",
  "function protocolFee() view returns(uint256)",
  "function mintPrice() view returns(uint256)",
  "function mint(uint256,uint256) payable",
];
const cpuAbi = [...readAbi,
  "function TAPEOUT_FEE() view returns(uint256)",
  "function transistors() view returns(address)",
  "function tapeout(bytes,uint32,uint32) payable returns(uint256)",
  "event TapedOut(uint256 indexed circuitId,address indexed author,uint32 gateCount,uint32 nState)",
];

const rpc = process.env.XLAYER_RPC_URL ?? "https://rpc.xlayer.tech";
const url = new URL(rpc);
const send = process.env.CEILING_FORK_SEND === "1";
if (send && (url.protocol !== "http:" || url.hostname !== "127.0.0.1")) {
  throw new Error("Fork sends require an HTTP loopback Anvil RPC");
}
const provider = new JsonRpcProvider(rpc, undefined, {cacheTimeout: -1});
const designs = [
  ["pricing", compilePricing()],
  ["claims", compileClaims()],
  ["policy", compilePolicy(demoPolicy)],
] as const;
const processorName = process.env.CEILING_CPU_NAME ?? "Ceiling";

async function checkEval(cpu: Contract, id: bigint, chip: Chip, count: number, cells?: Map<string, Chip>) {
  const run = simulator(chip, cells);
  let seed = 0x857d03d4e255ab13n;
  const mask = (1n << BigInt(chip.nIn)) - 1n;
  for (let done = 0; done < count; done += 20) {
    await Promise.all(Array.from({length: Math.min(count - done, 20)}, async (_, index) => {
      seed ^= seed << 13n;
      seed ^= seed >> 7n;
      seed ^= seed << 17n;
      seed &= (1n << 64n) - 1n;
      const input = pack(done + index === 0 ? 0n : seed & mask, chip.nIn);
      if (await cpu.eval(id, input) !== hexlify(run(input))) {
        throw new Error(`On-chain eval mismatch for circuit ${id} input ${hexlify(input)}`);
      }
    }));
  }
}

const args = parseArgs({
  options: {
    cells: {type: "boolean", default: false},
    "policy-ref": {type: "string"},
    send: {type: "boolean", default: false},
    confirm: {type: "string"},
  },
}).values;

async function main() {
  if (args.send) {
    if (process.env.CEILING_MAINNET_SEND !== "1" || !args.confirm) {
      throw new Error("Mainnet sends require CEILING_MAINNET_SEND=1, --send and --confirm <dry-run hash>");
    }
    throw new Error("Mainnet tape-out is disabled");
  }
  if (args.cells || args["policy-ref"]) {
    await tapeCells();
    return;
  }
  if ((await provider.getNetwork()).chainId !== 196n) throw new Error("Expected X Layer chain ID 196");
  const factory = new Contract(factoryAddress, factoryAbi, provider);
  const bem = new Contract(bemAddress, bemAbi, provider);
  const key = process.env.CEILING_DEPLOYER_KEY;
  const wallet = key ? new Wallet(key, provider) : undefined;
  const account = getAddress(wallet?.address ?? process.env.CEILING_DEPLOYER ?? "");
  const fee = await factory.deployFee();
  console.log(JSON.stringify({account, processorName, deployFeeBemUnits: fee.toString(),
    bemBalance: (await bem.balanceOf(account)).toString(),
    okbWei: (await provider.getBalance(account)).toString(),
    chips: designs.map(([name, chip]) => ({name, gates: chip.netlist.length / 7, hash: keccak256(chip.netlist)}))}));
  if (!send) return;

  const info = await provider.send("anvil_nodeInfo", []);
  const forkBlock = Number(info.forkConfig?.forkBlockNumber);
  if (!Number.isSafeInteger(forkBlock) || forkBlock <= 0) throw new Error("Expected a pinned X Layer Anvil fork");
  const statePath = process.env.CEILING_TAPEOUT_STATE;
  if (!statePath) throw new Error("Set CEILING_TAPEOUT_STATE to a path outside the worktree");
  const forkHash = (await provider.getBlock(forkBlock))?.hash;
  const state = {forkHash, account, processorName};
  try {
    const saved = JSON.parse(await readFile(statePath, "utf8"));
    for (const [k, v] of Object.entries(state)) if (saved[k] !== v) throw new Error("Fork journal identity mismatch");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    await writeFile(statePath, JSON.stringify(state), {flag: "wx", mode: 0o600});
  }

  if (!wallet) await provider.send("anvil_impersonateAccount", [account]);
  const signer = wallet ?? new JsonRpcSigner(provider, account);
  async function execute(contract: Contract, method: string, args: unknown[], value = 0n) {
    const call = (contract.connect(signer) as Contract).getFunction(method);
    await call.staticCall(...args, {value});
    const tx = await call.send(...args, {value});
    const receipt = await tx.wait();
    if (!receipt || receipt.status !== 1) throw new Error(`${method} failed`);
    console.log(`${method} ${tx.hash}`);
  }
  async function approve(spender: string, amount: bigint) {
    if (await bem.allowance(account, spender) < amount) {
      await execute(bem, "approve", [spender, amount]);
    }
  }

  // Recover from chain events even if the process exited immediately after a send.
  const created = async () => (await provider.getBlockNumber()) === forkBlock ? [] :
    factory.queryFilter(factory.filters.CPUCreated(null, null, account), forkBlock + 1);
  let processors = await created();
  let matching = processors.filter(log => "args" in log && log.args.name === processorName);
  if (matching.length === 0) {
    await approve(factoryAddress, fee);
    await execute(factory, "createCPU", [processorName, "CLNG", "Ceiling agent cover", 10000n, 0n]);
    processors = await created();
    matching = processors.filter(log => "args" in log && log.args.name === processorName);
  }
  if (matching.length !== 1 || !("args" in matching[0])) throw new Error("Expected one matching processor");
  const address = matching[0].args.circuits as string;
  if (!await factory.isCPU(address)) throw new Error("Expected processor in the TapeOut factory");
  const cpu = new Contract(address, cpuAbi, provider);
  const transistorAddress = await cpu.transistors() as string;
  const transistor = new Contract(transistorAddress, transistorAbi, provider);
  if (await transistor.mintPrice() !== 0n) throw new Error("Expected zero NAND mint price");

  async function findCircuits() {
    const logs = await cpu.queryFilter(cpu.filters.TapedOut(null, account), forkBlock + 1);
    const circuits = new Map<string, bigint>();
    for (const log of logs) {
      if (!("args" in log)) continue;
      const id = log.args.circuitId as bigint;
      circuits.set(keccak256(await cpu.netlist(id)), id);
    }
    return circuits;
  }

  const known = await findCircuits();
  const need = designs.reduce((n, [, chip]) =>
    n + (known.has(keccak256(chip.netlist)) ? 0n : BigInt(chip.netlist.length / 7)), 0n);
  const have = await transistor.balanceOf(account, 0n) as bigint;
  if (have < need) {
    await approve(transistorAddress, await transistor.protocolFee());
    await execute(transistor, "mint", [0n, need - have]);
  }

  for (const [, chip] of designs) {
    if (!known.has(keccak256(chip.netlist))) {
      await execute(cpu, "tapeout", [chip.netlist, chip.nIn, chip.nOut], await cpu.TAPEOUT_FEE());
    }
  }
  const circuits = await findCircuits();
  const count = Number(process.env.CEILING_FORK_EVAL_CASES ?? 32);
  if (!Number.isSafeInteger(count) || count < 1 || count > 10_000) throw new Error("Invalid eval sample count");
  const ids: Record<string, string> = {};
  for (const [name, chip] of designs) {
    const id = circuits.get(keccak256(chip.netlist));
    if (id === undefined) throw new Error(`Tape-out event missing for ${name}`);
    const [nIn, nOut, nState, gates] = (await cpu.circuitInfo(id)).map(Number);
    if (nIn !== chip.nIn || nOut !== chip.nOut || nState !== 0 || gates !== chip.netlist.length / 7) {
      throw new Error(`TapeOut metadata mismatch for ${name}`);
    }
    await checkEval(cpu, id, chip, count);
    ids[name] = id.toString();
    console.log(`${name} #${id}: ${count} fork eval matches`);
  }
  await writeFile(statePath + ".tmp", JSON.stringify({...state, processor: address, ids}, null, 2) + "\n",
    {mode: 0o600});
  await rename(statePath + ".tmp", statePath);
}

const cellLibrary = [
  ["adder16", adder16],
  ["le16", le16],
  ["le5", le5],
] as const;

function cellRefs(processor: string, ids: Record<string, string>): PolicyCells {
  const id = (name: string, nIn: number, nOut: number) => {
    if (!ids[name]) throw new Error(`Tape out ${name} with --cells before a REF policy`);
    return {cpu: processor, id: BigInt(ids[name]), nIn, nOut};
  };
  return {
    adder16: id("adder16", 32, 17),
    le16: id("le16", 32, 1),
    le5: id("le5", 10, 1),
  };
}

function cellMap(processor: string, ids: Record<string, string>) {
  return new Map<string, Chip>([
    [refKey(processor, BigInt(ids.adder16)), adder16],
    [refKey(processor, BigInt(ids.le16)), le16],
    [refKey(processor, BigInt(ids.le5)), le5],
  ]);
}

async function tapeCells() {
  if ((await provider.getNetwork()).chainId !== 196n) throw new Error("Expected X Layer chain ID 196");
  const factory = new Contract(factoryAddress, factoryAbi, provider);
  const bem = new Contract(bemAddress, bemAbi, provider);
  const key = process.env.CEILING_DEPLOYER_KEY;
  const wallet = key ? new Wallet(key, provider) : undefined;
  const account = getAddress(wallet?.address ?? process.env.CEILING_DEPLOYER ?? "");
  const params = args["policy-ref"] ? policyParams(JSON.parse(await readFile(args["policy-ref"], "utf8"))) : undefined;
  const provisionalCpu = "0x0000000000000000000000000000000000000001";
  const provisionalIds = {adder16: "1", le16: "2", le5: "3"};
  const provisional = params ? compilePolicyRef(params, cellRefs(provisionalCpu, provisionalIds)) : undefined;
  const planned = [
    ...cellLibrary.map(([name, chip]) => ({name, burnedNand: topLevelNandCount(chip),
      closureGates: chip.netlist.length / 7, hash: keccak256(chip.netlist)})),
    ...(provisional ? [{name: "policy-ref", burnedNand: topLevelNandCount(provisional),
      closureGates: closureGateCount(provisional, cellMap(provisionalCpu, provisionalIds)),
      provisional: true}] : []),
  ];
  console.log(JSON.stringify({account, processorName, deployFeeBemUnits: (await factory.deployFee()).toString(),
    bemBalance: (await bem.balanceOf(account)).toString(),
    okbWei: (await provider.getBalance(account)).toString(), chips: planned}));
  if (!send) return;

  const info = await provider.send("anvil_nodeInfo", []);
  const forkBlock = Number(info.forkConfig?.forkBlockNumber);
  if (!Number.isSafeInteger(forkBlock) || forkBlock <= 0) throw new Error("Expected a pinned X Layer Anvil fork");
  const statePath = process.env.CEILING_TAPEOUT_STATE;
  if (!statePath) throw new Error("Set CEILING_TAPEOUT_STATE to a path outside the worktree");
  const forkHash = (await provider.getBlock(forkBlock))?.hash;
  const state = {forkHash, account, processorName};
  try {
    const saved = JSON.parse(await readFile(statePath, "utf8"));
    for (const [k, v] of Object.entries(state)) if (saved[k] !== v) throw new Error("Fork journal identity mismatch");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    await writeFile(statePath, JSON.stringify(state), {flag: "wx", mode: 0o600});
  }
  if (!wallet) await provider.send("anvil_impersonateAccount", [account]);
  const signer = wallet ?? new JsonRpcSigner(provider, account);
  async function execute(contract: Contract, method: string, callArgs: unknown[], value = 0n) {
    const call = (contract.connect(signer) as Contract).getFunction(method);
    await call.staticCall(...callArgs, {value});
    const tx = await call.send(...callArgs, {value});
    const receipt = await tx.wait();
    if (!receipt || receipt.status !== 1) throw new Error(`${method} failed`);
    console.log(`${method} ${tx.hash}`);
  }
  async function approve(spender: string, amount: bigint) {
    if (await bem.allowance(account, spender) < amount) await execute(bem, "approve", [spender, amount]);
  }
  const created = async () => (await provider.getBlockNumber()) === forkBlock ? [] :
    factory.queryFilter(factory.filters.CPUCreated(null, null, account), forkBlock + 1);
  let processors = await created();
  let matching = processors.filter(log => "args" in log && log.args.name === processorName);
  if (matching.length === 0) {
    await approve(factoryAddress, await factory.deployFee());
    await execute(factory, "createCPU", [processorName, "CLNG", "Ceiling agent cover", 10000n, 0n]);
    processors = await created();
    matching = processors.filter(log => "args" in log && log.args.name === processorName);
  }
  if (matching.length !== 1 || !("args" in matching[0])) throw new Error("Expected one matching processor");
  const address = matching[0].args.circuits as string;
  if (!await factory.isCPU(address)) throw new Error("Expected processor in the TapeOut factory");
  const cpu = new Contract(address, cpuAbi, provider);
  const transistorAddress = await cpu.transistors() as string;
  const transistor = new Contract(transistorAddress, transistorAbi, provider);
  if (await transistor.mintPrice() !== 0n) throw new Error("Expected zero NAND mint price");

  async function findCircuits() {
    const logs = await cpu.queryFilter(cpu.filters.TapedOut(null, account), forkBlock + 1);
    const circuits = new Map<string, bigint>();
    for (const log of logs) {
      if (!("args" in log)) continue;
      circuits.set(keccak256(await cpu.netlist(log.args.circuitId as bigint)), log.args.circuitId as bigint);
    }
    return circuits;
  }

  const wanted: Array<[string, Chip]> = args.cells ? cellLibrary.map(([name, chip]) => [name, chip]) : [];
  let known = await findCircuits();
  const missing = (items: Array<[string, Chip]>) => items.filter(([, chip]) => !known.has(keccak256(chip.netlist)));
  const mint = async (items: Array<[string, Chip]>) => {
    const need = missing(items).reduce((total, [, chip]) => total + BigInt(topLevelNandCount(chip)), 0n);
    const have = await transistor.balanceOf(account, 0n) as bigint;
    if (have < need) {
      await approve(transistorAddress, await transistor.protocolFee());
      await execute(transistor, "mint", [0n, need - have]);
    }
  };
  await mint(wanted);
  for (const [, chip] of missing(wanted)) {
    await execute(cpu, "tapeout", [chip.netlist, chip.nIn, chip.nOut], await cpu.TAPEOUT_FEE());
  }
  known = await findCircuits();
  const ids: Record<string, string> = {};
  for (const [name, chip] of cellLibrary) {
    const id = known.get(keccak256(chip.netlist));
    if (id !== undefined) ids[name] = id.toString();
  }
  if (params) {
    const policy = compilePolicyRef(params, cellRefs(address, ids));
    const policyItem: [string, Chip] = ["policy-ref", policy];
    await mint([policyItem]);
    if (!known.has(keccak256(policy.netlist))) {
      await execute(cpu, "tapeout", [policy.netlist, policy.nIn, policy.nOut], await cpu.TAPEOUT_FEE());
      known = await findCircuits();
    }
    const id = known.get(keccak256(policy.netlist));
    if (id === undefined) throw new Error("Tape-out event missing for policy-ref");
    ids.policyRef = id.toString();
  }

  const count = Number(process.env.CEILING_FORK_EVAL_CASES ?? 32);
  if (!Number.isSafeInteger(count) || count < 1 || count > 10_000) throw new Error("Invalid eval sample count");
  const resolver = ids.adder16 ? cellMap(address, ids) : undefined;
  for (const [name, chip] of [...(args.cells ? cellLibrary : []), ...(params ? [["policy-ref", compilePolicyRef(params, cellRefs(address, ids))] as const] : [])]) {
    const id = known.get(keccak256(chip.netlist));
    if (id === undefined) throw new Error(`Tape-out event missing for ${name}`);
    const [nIn, nOut, nState, gates] = (await cpu.circuitInfo(id)).map(Number);
    const closure = name === "policy-ref" ? closureGateCount(chip, resolver) : chip.netlist.length / 7;
    if (nIn !== chip.nIn || nOut !== chip.nOut || nState !== 0 || gates !== closure) {
      throw new Error(`TapeOut metadata mismatch for ${name}`);
    }
    await checkEval(cpu, id, chip, count, name === "policy-ref" ? resolver : undefined);
    console.log(`${name} #${id}: burned ${topLevelNandCount(chip)} NAND, closure ${gates}, ${count} fork eval matches`);
  }
  const deployments = process.env.CEILING_DEPLOYMENTS ??
    fileURLToPath(new URL("../deployments/xlayer-mainnet.json", import.meta.url));
  let existing: Record<string, unknown> = {};
  try {
    existing = JSON.parse(await readFile(deployments, "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const recorded = {processor: address, ...ids, forkBlock};
  await mkdir(dirname(deployments), {recursive: true});
  await writeFile(deployments + ".tmp", JSON.stringify({...existing, cells: recorded}, null, 2) + "\n", {mode: 0o600});
  await rename(deployments + ".tmp", deployments);
  await writeFile(statePath + ".tmp", JSON.stringify({...state, processor: address, ids: recorded}, null, 2) + "\n",
    {mode: 0o600});
  await rename(statePath + ".tmp", statePath);
}

try {
  await main();
} finally {
  provider.destroy();
}
