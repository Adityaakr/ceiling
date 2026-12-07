import {execFileSync, spawn, type ChildProcess} from "node:child_process";
import {existsSync, mkdirSync, readFileSync, writeFileSync} from "node:fs";
import {createServer} from "node:net";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
import {
  AbiCoder, Contract, ContractFactory, Interface, JsonRpcProvider, Wallet,
  getAddress, hexlify, keccak256, toBeHex, toUtf8Bytes, type InterfaceAbi,
} from "ethers";
import {compileClaims, compilePolicy, compilePricing, demoPolicy} from "../../../chips/index.js";
import {USDT0} from "../src/money.js";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const latch = getAddress("0x3728a5dfE596F6bF7309cA911e61ecaC9b0b6813");
const bem = getAddress("0x60e62Efa9405d6873C5deaBD4E6CC91c25363952");
const treasury = getAddress("0x0000000000000000000000000000000000006378");
const agent = getAddress("0x000000000000000000000000000000000000a613");
const payer = getAddress("0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC");
const forkBlock = 77_763_195;
// Anvil's published account 0. It is not the operator key.
const deployerKey = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";

const cpuAbi = [
  "function transistors() view returns (address)",
  "function TAPEOUT_FEE() view returns (uint256)",
  "function tapeout(bytes,uint32,uint32) payable returns (uint256)",
  "function netlist(uint256) view returns (bytes)",
  "function circuitInfo(uint256) view returns (uint32,uint32,uint32,uint32)",
  "event TapedOut(uint256 indexed circuitId,address indexed author,uint32 gateCount,uint32 nState)",
];
const transistorAbi = [
  "function protocolFee() view returns (uint256)",
  "function mintPrice() view returns (uint256)",
  "function mint(uint256,uint256)",
];
const erc20Abi = [
  "function balanceOf(address) view returns (uint256)",
  "function allowance(address,address) view returns (uint256)",
  "function approve(address,uint256) returns (bool)",
  "function transfer(address,uint256) returns (bool)",
];

export interface ForkWorld {
  rpcUrl: string;
  provider: JsonRpcProvider;
  operator: Wallet;
  payer: string;
  usdt: Contract;
  cover: Contract;
  pool: Contract;
  vault: string;
  certId: string;
  highCertId: string;
  close: () => Promise<void>;
}

export async function startFork(): Promise<ForkWorld> {
  const port = await freePort();
  const rpcUrl = `http://127.0.0.1:${port}`;
  ensureArtifacts();
  const child = spawn(foundry("anvil"), [
    "--fork-url", process.env.XLAYER_FORK_URL ?? "https://rpc.xlayer.tech",
    "--fork-block-number", String(forkBlock),
    "--chain-id", "196",
    "--host", "127.0.0.1",
    "--port", String(port),
    "--gas-limit", "100000000",
    "--auto-impersonate",
  ], {stdio: ["ignore", "pipe", "pipe"]});
  let log = "";
  for (const stream of [child.stdout, child.stderr]) {
    stream?.on("data", (chunk: Buffer) => { log = (log + chunk.toString()).slice(-5000); });
  }
  const provider = new JsonRpcProvider(rpcUrl, 196, {staticNetwork: true, cacheTimeout: -1});
  try {
    await waitForFork(provider, child, () => log);
    const world = await deploy(provider);
    return {...world, rpcUrl, provider, close: async () => { shutdown(child); provider.destroy(); }};
  } catch (error) {
    shutdown(child);
    provider.destroy();
    const detail = error instanceof Error ? error.message : "fork setup failed";
    throw new Error(`${detail}\n${log.slice(-1500)}`);
  }
}

async function deploy(provider: JsonRpcProvider): Promise<Omit<ForkWorld, "rpcUrl" | "provider" | "close">> {
  const deployer = new Wallet(deployerKey, provider);
  const operator = new Wallet(Wallet.createRandom().privateKey, provider);
  await provider.send("anvil_setBalance", [operator.address, "0x3635c9adc5dea00000"]);
  const actor = await deployActor(deployer);
  await provider.send("anvil_setBalance", [await actor.getAddress(), "0x3635c9adc5dea00000"]);
  const cpu = new Contract(latch, cpuAbi, provider);
  const transistorAddress = await cpu.transistors() as string;
  const transistors = new Contract(transistorAddress, transistorAbi, provider);
  const policy = compilePolicy(demoPolicy);
  const pricing = compilePricing();
  const claims = compileClaims();
  const gates = [policy, pricing, claims].reduce((sum, chip) => sum + BigInt(chip.netlist.length / 7), 0n);
  const bemFee = BigInt(await transistors.protocolFee()) + gates * BigInt(await transistors.mintPrice());
  await fundToken(provider, bem, await actor.getAddress(), bemFee);
  const calls = new Interface([
    "function approve(address,uint256) returns (bool)",
    "function mint(uint256,uint256)",
    "function tapeout(bytes,uint32,uint32) payable returns (uint256)",
  ]);
  await (await actor.run(bem, calls.encodeFunctionData("approve", [transistorAddress, bemFee]))).wait();
  await (await actor.run(transistorAddress, calls.encodeFunctionData("mint", [0n, gates]), {gasLimit: 5_000_000n})).wait();
  const fee = BigInt(await cpu.TAPEOUT_FEE());
  const policyId = await tapeOut(actor, cpu, calls, policy.netlist, policy.nIn, policy.nOut, fee);
  const pricingId = await tapeOut(actor, cpu, calls, pricing.netlist, pricing.nIn, pricing.nOut, fee);
  const claimsId = await tapeOut(actor, cpu, calls, claims.netlist, claims.nIn, claims.nOut, fee);

  const guardian = Wallet.createRandom().address;
  const pricingAdmin = Wallet.createRandom().address;
  const flagOwner = Wallet.createRandom().address;
  const flagger2 = Wallet.createRandom().address;
  const reviewerA = Wallet.createRandom().address;
  const reviewerB = Wallet.createRandom().address;
  const reviewerC = Wallet.createRandom().address;

  const pool = await deployContract("CoverPool", deployer, [USDT0, guardian]);
  const factory = await deployContract("VaultFactory", deployer, [pool.address]);
  const registry = await deployContract("CertificateRegistry", deployer, [latch, deployer.address, 0]);
  const cover = await deployContract("CoverDesk", deployer, [
    registry.address, factory.address, pool.address, treasury, pricingAdmin, pricingId,
  ]);
  const flags = await deployContract("FlagRegistry", deployer, [flagOwner, [deployer.address, flagger2]]);
  const claimsDesk = await deployContract("ClaimsDesk", deployer, [
    cover.address, flags.address, claimsId, reviewerA, reviewerB, reviewerC,
  ]);
  const poolContract = new Contract(pool.address, pool.abi, deployer);
  await (await poolContract.configure(cover.address, claimsDesk.address)).wait();

  const factoryContract = new Contract(factory.address, factory.abi, deployer);
  const registryContract = new Contract(registry.address, registry.abi, deployer);
  const codehash = await factoryContract.vaultCodehash() as string;
  const netlistHash = keccak256(await cpu.netlist(policyId));
  const certId = await register(registryContract, policyId, netlistHash, codehash, "test certificate", demoPolicy);
  const highCertId = await register(registryContract, policyId, netlistHash, codehash, "high certificate", {
    ...demoPolicy, capDay: 20000,
  });
  const vault = await factoryContract.create.staticCall(deployer.address, agent, latch, policyId) as string;
  await (await factoryContract.create(deployer.address, agent, latch, policyId)).wait();

  const usdt = new Contract(USDT0, erc20Abi, deployer);
  await fundToken(provider, USDT0, deployer.address, 250_000_000n);
  await fundToken(provider, USDT0, payer, 50_000_000n);
  await (await usdt.approve(pool.address, 200_000_000n)).wait();
  await (await poolContract.deposit(200_000_000n)).wait();
  const coverContract = new Contract(cover.address, cover.abi, provider);
  const premium = BigInt(await coverContract.quote(certId, 14000));
  if (premium !== 109n) throw new Error(`Expected the fork quote to be 109 cents, got ${premium}`);
  return {operator, payer, usdt: new Contract(USDT0, erc20Abi, provider), cover: coverContract,
    pool: new Contract(pool.address, pool.abi, provider), vault: getAddress(vault), certId, highCertId};
}

async function register(registry: Contract, circuitId: bigint, netlistHash: string, vaultCodehash: string,
  label: string, limits: typeof demoPolicy) {
  const cert = {
    circuitId, netlistHash, vaultCodehash, jsonHash: keccak256(toUtf8Bytes(label)),
    limits: {...limits, hourStart: limits.hourStart, hourEnd: limits.hourEnd},
  };
  const certId = await registry.register.staticCall(cert, "0x") as string;
  const tx = await registry.register(cert, "0x");
  const receipt = await tx.wait();
  if (!receipt || receipt.status !== 1) throw new Error(`Certificate ${label} was not registered`);
  return certId;
}

async function tapeOut(actor: Contract, cpu: Contract, calls: Interface, netlist: Uint8Array,
  nIn: number, nOut: number, fee: bigint) {
  const tx = await actor.run(await cpu.getAddress(), calls.encodeFunctionData("tapeout", [hexlify(netlist), nIn, nOut]),
    {value: fee, gasLimit: 80_000_000n});
  const receipt = await tx.wait();
  if (!receipt || receipt.status !== 1) throw new Error("Tape-out failed");
  for (const entry of receipt.logs) {
    try {
      const parsed = cpu.interface.parseLog(entry);
      if (parsed?.name === "TapedOut") return parsed.args.circuitId as bigint;
    } catch {
      // Token logs are not tape-out events.
    }
  }
  throw new Error("Tape-out event missing");
}

async function deployActor(signer: Wallet) {
  const dir = join(tmpdir(), "ceiling-fork-actor");
  mkdirSync(join(dir, "src"), {recursive: true});
  writeFileSync(join(dir, "src/ForkActor.sol"), readFileSync(join(root, "api/x402/test/ForkActor.sol")));
  writeFileSync(join(dir, "foundry.toml"), "[profile.default]\nsrc = \"src\"\nsolc_version = \"0.8.30\"\noptimizer = true\noptimizer_runs = 200\n");
  execFileSync(foundry("forge"), ["build", "--root", dir], {stdio: "pipe"});
  const artifact = JSON.parse(readFileSync(join(dir, "out/ForkActor.sol/ForkActor.json"), "utf8")) as {
    abi: InterfaceAbi; bytecode: {object: string};
  };
  const factory = new ContractFactory(artifact.abi, artifact.bytecode.object, signer);
  const deployed = await factory.deploy();
  await deployed.waitForDeployment();
  return new Contract(await deployed.getAddress(), [
    "function run(address target, bytes data) payable returns (bytes)",
  ], signer);
}

async function deployContract(name: string, signer: Wallet, args: unknown[]) {
  const artifact = JSON.parse(readFileSync(join(root, "contracts/out", `${name}.sol`, `${name}.json`), "utf8")) as {
    abi: InterfaceAbi; bytecode: {object: string};
  };
  const factory = new ContractFactory(artifact.abi, artifact.bytecode.object, signer);
  const deployed = await factory.deploy(...(args as []));
  await deployed.waitForDeployment();
  return {address: await deployed.getAddress(), abi: artifact.abi};
}

async function fundToken(provider: JsonRpcProvider, token: string, account: string, amount: bigint) {
  const erc = new Contract(token, ["function balanceOf(address) view returns (uint256)"], provider);
  if (BigInt(await erc.balanceOf(account)) === amount) return;
  const data = new Interface(["function balanceOf(address) view returns (uint256)"]).encodeFunctionData("balanceOf", [account]);
  let slots: string[] = [];
  try {
    const traced = await provider.send("debug_traceCall", [{to: token, data}, "latest", {
      tracer: `{data:[],fault:function(){},step:function(log){if(log.op.toString()==="SLOAD")this.data.push(log.stack.peek(0).toString(16));},result:function(){return this.data;}}`,
    }]) as string[];
    slots = traced.map(slot => "0x" + slot.replace(/^0x/, "").padStart(64, "0"));
  } catch {
    slots = [];
  }
  const seen = new Set<string>();
  for (const slot of slots) {
    const key = slot.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    if (await trySlot(provider, erc, token, account, slot, amount)) return;
  }
  for (let i = 0; i < 80; i++) {
    const slot = keccak256(AbiCoder.defaultAbiCoder().encode(["address", "uint256"], [account, i]));
    if (await trySlot(provider, erc, token, account, slot, amount)) return;
  }
  throw new Error(`Unable to locate the balance slot for ${token}`);
}

async function trySlot(provider: JsonRpcProvider, erc: Contract, token: string, account: string, slot: string, amount: bigint) {
  const current = BigInt(await erc.balanceOf(account));
  const previous = await provider.getStorage(token, slot);
  if (BigInt(previous) !== current) return false;
  await provider.send("anvil_setStorageAt", [token, slot, toBeHex(amount, 32)]);
  if (BigInt(await erc.balanceOf(account)) === amount) return true;
  await provider.send("anvil_setStorageAt", [token, slot, previous]);
  return false;
}

function ensureArtifacts() {
  if (existsSync(join(root, "contracts/out/CoverDesk.sol/CoverDesk.json"))) return;
  const forge = foundry("forge");
  execFileSync(forge, ["build", "--root", join(root, "contracts")], {stdio: "pipe"});
}

function foundry(name: string) {
  const local = join(process.env.HOME ?? "", ".foundry/bin", name);
  return existsSync(local) ? local : name;
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

async function waitForFork(provider: JsonRpcProvider, child: ChildProcess, log: () => string) {
  const started = Date.now();
  while (Date.now() - started < 90_000) {
    if (child.exitCode !== null) throw new Error(`Anvil exited ${child.exitCode}`);
    try {
      const [block, network] = await Promise.all([provider.getBlockNumber(), provider.getNetwork()]);
      if (block === forkBlock && network.chainId === 196n) return;
    } catch {
      // The fork is still downloading the pinned block.
    }
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  throw new Error(`Anvil did not reach block ${forkBlock}. ${log()}`);
}

function shutdown(child: ChildProcess) {
  if (child.exitCode === null) child.kill("SIGTERM");
}
