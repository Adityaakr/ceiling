import {readFile, rename, writeFile} from "node:fs/promises";
import {fileURLToPath} from "node:url";
import {
  Contract, ContractFactory, getAddress, getBytes, hexlify, keccak256, type JsonRpcProvider, type Signer,
  type TransactionReceipt,
} from "ethers";
import {compilePolicy, demoPolicy, packPolicy} from "../../chips/index.js";
import {assertAnvilFork, fundForkBalance, impersonate} from "./anvil.js";
import {FORK_BLOCK} from "./money.js";

const USDT0 = getAddress("0x779Ded0c9e1022225f8E0630b35a9b54bE713736");
const BEM = getAddress("0x60e62efa9405d6873c5deabd4e6cc91c25363952");
const LATCH = getAddress("0x3728a5dfE596F6bF7309cA911e61ecaC9b0b6813");
const OWNER = getAddress("0xce100000000000000000000000000000000000d1");
const AGENT = getAddress("0xCe100000000000000000000000000000000000A6");
const VAULT_FUND = 30_000_000n;

const cpuAbi = [
  "function transistors() view returns (address)",
  "function TAPEOUT_FEE() view returns (uint256)",
  "function tapeout(bytes,uint32,uint32) payable returns (uint256)",
  "function netlist(uint256) view returns (bytes)",
  "function circuitInfo(uint256) view returns (uint32,uint32,uint32,uint32)",
  "function eval(uint256,bytes) view returns (bytes)",
  "event TapedOut(uint256 indexed circuitId, address indexed author, uint32 gateCount, uint32 nState)",
];
const transistorAbi = [
  "function protocolFee() view returns (uint256)",
  "function mintPrice() view returns (uint256)",
  "function balanceOf(address,uint256) view returns (uint256)",
  "function mint(uint256,uint256) payable",
];
const bemAbi = [
  "function approve(address,uint256) returns (bool)",
  "function allowance(address,address) view returns (uint256)",
];

interface DemoState {
  forkHash: string;
  netlistHash: string;
  processor: string;
  policyCircuitId: string;
  pool: string;
  vault: string;
  owner: string;
  agent: string;
  payee: string;
  token: string;
}

export interface DemoDeployment {
  vault: string;
  agent: string;
  owner: string;
  pool: string;
  payee: string;
  policyCircuitId: bigint;
}

async function artifact(name: string) {
  const path = fileURLToPath(new URL(`../../contracts/out/${name}.sol/${name}.json`, import.meta.url));
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(path, "utf8"));
  } catch {
    throw new Error("Run forge build --root contracts before the fork demo");
  }
  if (typeof parsed !== "object" || parsed === null || !("bytecode" in parsed) || !("abi" in parsed)) {
    throw new Error(`Malformed artifact for ${name}`);
  }
  const bytecode = (parsed as {bytecode: {object?: string}}).bytecode.object;
  if (!bytecode || bytecode.includes("__$")) throw new Error(`Artifact ${name} is not fully linked`);
  return {abi: (parsed as {abi: ConstructorParameters<typeof ContractFactory>[0]}).abi, bytecode};
}

async function send(label: string, pending: Promise<{hash: string; wait: () => Promise<TransactionReceipt | null>}>): Promise<TransactionReceipt> {
  const tx = await pending;
  const receipt = await tx.wait();
  if (!receipt || receipt.status !== 1) throw new Error(`${label} failed`);
  console.log(`${label} ${tx.hash}`);
  return receipt;
}

async function tapeOut(provider: JsonRpcProvider, signer: Signer, netlist: Uint8Array): Promise<bigint> {
  const cpu = new Contract(LATCH, cpuAbi, signer);
  const hash = keccak256(netlist);
  const logs = await cpu.queryFilter(cpu.filters.TapedOut(null, await signer.getAddress()), FORK_BLOCK);
  for (const log of logs) {
    if (!("args" in log)) continue;
    const id = log.args.circuitId as bigint;
    if (keccak256(await cpu.netlist(id)) === hash) return id;
  }
  const transistors = new Contract(await cpu.transistors() as string, transistorAbi, signer);
  const gates = BigInt(netlist.length / 7);
  const have = BigInt(await transistors.balanceOf(await signer.getAddress(), 0n));
  if (have < gates) {
    const cost = BigInt(await transistors.protocolFee()) + gates * BigInt(await transistors.mintPrice());
    await fundForkBalance(provider, BEM, await signer.getAddress(), cost);
    const bem = new Contract(BEM, bemAbi, signer);
    if (BigInt(await bem.allowance(await signer.getAddress(), await transistors.getAddress())) < cost) {
      await send("approve BEM", bem.approve(await transistors.getAddress(), cost));
    }
    await send("mint NAND", transistors.mint(0n, gates - have));
  }
  const fee = BigInt(await cpu.TAPEOUT_FEE());
  const tape = cpu.getFunction("tapeout");
  await tape.staticCall(netlist, 54, 2, {value: fee});
  const receipt = await send("tapeout", tape(netlist, 54, 2, {value: fee}));
  const minted = receipt.logs.flatMap(log => {
    try {
      return [cpu.interface.parseLog(log)];
    } catch {
      return [];
    }
  }).find(log => log?.name === "TapedOut");
  if (!minted) throw new Error("Tape-out event missing");
  const id = minted.args.circuitId as bigint;
  const [nIn, nOut, nState, gateCount] = (await cpu.circuitInfo(id)).map(Number);
  if (nIn !== 54 || nOut !== 2 || nState !== 0 || gateCount !== Number(gates)) {
    throw new Error("Tape-out metadata mismatch");
  }
  for (const [cents, expected] of [[500_000, 2], [500, 1]] as const) {
    const output = getBytes(await cpu.eval(id, hexlify(packPolicy(cents, 0, 0, false, 0))) as string);
    if ((output[0] ?? 0) !== expected) throw new Error(`Fork eval for ${cents} cents returned ${output[0] ?? 0}`);
  }
  return id;
}

async function deployVault(provider: JsonRpcProvider, signer: Signer, circuitId: bigint): Promise<{pool: string; vault: string}> {
  const poolArtifact = await artifact("CoverPool");
  const poolFactory = new ContractFactory(poolArtifact.abi, poolArtifact.bytecode, signer);
  const pool = await poolFactory.deploy(USDT0);
  await pool.waitForDeployment();
  const poolAddress = await pool.getAddress();
  console.log(`pool ${poolAddress}`);
  const factoryArtifact = await artifact("VaultFactory");
  const factoryDeploy = new ContractFactory(factoryArtifact.abi, factoryArtifact.bytecode, signer);
  const factory = await factoryDeploy.deploy(poolAddress);
  await factory.waitForDeployment();
  const created = await send("vault", factory.getFunction("create")(OWNER, AGENT, LATCH, circuitId));
  const parsed = created.logs.flatMap(log => {
    try {
      return [factory.interface.parseLog(log)];
    } catch {
      return [];
    }
  }).find(log => log?.name === "VaultCreated");
  if (!parsed) throw new Error("Vault creation event missing");
  const vault = getAddress(parsed.args.vault as string);
  await fundForkBalance(provider, USDT0, vault, VAULT_FUND);
  return {pool: poolAddress, vault};
}

async function readState(path: string, forkHash: string, netlistHash: string, payee: string): Promise<DemoState | undefined> {
  try {
    const saved = JSON.parse(await readFile(path, "utf8")) as DemoState;
    if (saved.forkHash !== forkHash || saved.netlistHash !== netlistHash) {
      throw new Error("Demo state is for a different fork or policy chip. Use a new --state file.");
    }
    if (getAddress(saved.payee) !== payee) throw new Error("Demo state payee does not match the poisoned page");
    return saved;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

async function writeState(path: string, state: DemoState) {
  await writeFile(`${path}.tmp`, JSON.stringify(state, null, 2) + "\n", {mode: 0o600});
  await rename(`${path}.tmp`, path);
}

/** Deploys a fresh policy chip and vault on the pinned fork, or reuses a matching state file. No claim is filed. */
export async function prepareDemo(provider: JsonRpcProvider, statePath: string, payee: string): Promise<DemoDeployment> {
  const {forkHash} = await assertAnvilFork(provider);
  const chip = compilePolicy(demoPolicy);
  const netlistHash = keccak256(chip.netlist);
  const signer = await impersonate(provider, OWNER);
  let state = await readState(statePath, forkHash, netlistHash, payee);
  const policyCircuitId = state
    ? BigInt(state.policyCircuitId)
    : await tapeOut(provider, signer, chip.netlist);
  if (!state) {
    const deployed = await deployVault(provider, signer, policyCircuitId);
    state = {
      forkHash, netlistHash, processor: LATCH, policyCircuitId: policyCircuitId.toString(),
      pool: deployed.pool, vault: deployed.vault, owner: OWNER, agent: AGENT, payee, token: USDT0,
    };
    await writeState(statePath, state);
  } else {
    const code = await provider.getCode(state.vault);
    if (code === "0x") throw new Error("Demo vault is not deployed on this fork");
    const vault = new Contract(state.vault, ["function paymentCount() view returns (uint256)"], provider);
    if (BigInt(await vault.paymentCount()) === 0n) {
      const token = new Contract(USDT0, ["function balanceOf(address) view returns (uint256)"], provider);
      if (BigInt(await token.balanceOf(state.vault)) < VAULT_FUND) {
        await fundForkBalance(provider, USDT0, state.vault, VAULT_FUND);
      }
    }
  }
  return {
    vault: state.vault, agent: state.agent, owner: state.owner, pool: state.pool,
    payee: state.payee, policyCircuitId,
  };
}
