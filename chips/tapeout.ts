import { readFile, rename, writeFile } from "node:fs/promises";
import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { Contract, JsonRpcProvider, JsonRpcSigner, Wallet, getAddress, hexlify, keccak256 } from "ethers";
import { compileClaims, compilePolicy, compilePricing, demoPolicy, pack, simulator, type Chip } from "./index.js";
import { factoryAddress, readAbi } from "../prover/chain.js";

export const bemAddress = "0x60e62efa9405d6873c5deabd4e6cc91c25363952";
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
const designs = [
  ["pricing", compilePricing()],
  ["claims", compileClaims()],
  ["policy", compilePolicy(demoPolicy)],
] as const;

export async function checkEval(cpu: Contract, id: bigint, chip: Chip, count: number,
  onProgress?: (done: number) => void) {
  const run = simulator(chip);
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
    const completed = Math.min(done + 20, count);
    if (onProgress && (completed === count || completed % 2000 === 0)) onProgress(completed);
  }
}

async function main() {
  const rpc = process.env.XLAYER_RPC_URL ?? "https://rpc.xlayer.tech";
  const url = new URL(rpc);
  const send = process.env.CEILING_FORK_SEND === "1";
  if (send && (url.protocol !== "http:" || url.hostname !== "127.0.0.1")) {
    throw new Error("Fork sends require an HTTP loopback Anvil RPC");
  }
  const provider = new JsonRpcProvider(rpc, undefined, {cacheTimeout: -1});
  const processorName = process.env.CEILING_CPU_NAME ?? "Ceiling";
  try {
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
  } finally {
    provider.destroy();
  }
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

if (ranAsScript()) await main();
