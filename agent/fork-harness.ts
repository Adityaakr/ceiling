// Local Anvil fixture for the agent SDK.
//
// CE-04's rehearsal entrypoint is contracts/script/local-fork.sh. This fixture
// shells out to `local-fork.sh deploy` for the contract deployment, which is
// the part that should stay on that script. Tape-out, the certificate, the
// vault, and the USDT0 funding stay here: `local-fork.sh rehearse` also runs
// the staged claim, and these tests need a vault they can pay from themselves.
//
// When CE-04 publishes a machine-readable deployment (or a prepare step that
// stops before the claim), replace the console/broadcast parsing and the
// post-deploy funding below with that output. Do not grow a second deployer.

import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  Contract,
  JsonRpcProvider,
  JsonRpcSigner,
  Wallet,
  getAddress,
  id,
  keccak256,
  toUtf8Bytes,
} from "ethers";
import { demoPolicy } from "../chips/index.js";
import { contractAbi } from "./abi.js";
import type { CeilingConfig } from "./client.js";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const FORK_URL = "https://rpc.xlayer.tech";
const FORK_BLOCK = 77_763_195;
const USDT0 = getAddress("0x779Ded0c9e1022225f8E0630b35a9b54bE713736");
const BEM = getAddress("0x60e62efa9405d6873c5deabd4e6cc91c25363952");
const TAPEOUT_FACTORY = getAddress("0x1f09daefa827f02cbb40967cc91b259763760761");
const USDT = 1_000_000n;

const TOKEN_ABI = [
  "function balanceOf(address) view returns (uint256)",
  "function transfer(address,uint256) returns (bool)",
  "function approve(address,uint256) returns (bool)",
  "event Transfer(address indexed from, address indexed to, uint256 value)",
];

export interface ForkFixture {
  rpc: string;
  configPath: string;
  config: CeilingConfig;
  /** In memory only. The caller sets CEILING_AGENT_KEY; this file never writes it. */
  agentKey: string;
  payee: string;
  cleanup: () => Promise<void>;
}

export async function startFork(): Promise<ForkFixture> {
  for (const command of ["anvil", "forge", "cast"]) {
    if (!commandExists(command)) throw new Error(`Fork tests need ${command} on PATH`);
  }
  const port = await freePort();
  const rpc = `http://127.0.0.1:${port}`;
  const logs: string[] = [];
  const anvil = spawn("anvil", [
    "--fork-url", FORK_URL,
    "--fork-block-number", String(FORK_BLOCK),
    "--chain-id", "196",
    "--host", "127.0.0.1",
    "--port", String(port),
  ], { stdio: ["ignore", "pipe", "pipe"] });
  const keep = (chunk: unknown) => {
    logs.push(String(chunk));
    if (logs.length > 40) logs.shift();
  };
  anvil.stdout.on("data", keep);
  anvil.stderr.on("data", keep);
  const work = mkdtempSync(join(tmpdir(), "ceiling-agent-fork-"));
  const broadcastDir = join(repoRoot, "contracts", "broadcast");
  const broadcastExisted = pathExists(broadcastDir);
  const agent = Wallet.createRandom();
  const secrets = [agent.privateKey, agent.privateKey.slice(2)];
  const provider = new JsonRpcProvider(rpc, 196, { staticNetwork: true, cacheTimeout: -1 });
  let configPath = "";
  const cleanup = async () => {
    provider.destroy();
    await stop(anvil);
    if (configPath) rmSync(configPath, { force: true });
    rmSync(work, { recursive: true, force: true });
    if (!broadcastExisted) rmSync(broadcastDir, { recursive: true, force: true });
  };
  try {
    await waitForFork(rpc, anvil, logs);
    const deployer = await impersonated(provider);
    const owner = await impersonated(provider);
    const treasury = Wallet.createRandom().address;
    const payee = Wallet.createRandom().address;
    await fundOkb(provider, agent.address);
    await fundToken(provider, BEM, deployer.address, await bemNeeded(provider));
    const taped = await tapeOut(rpc, deployer.address, work, secrets);
    await fundToken(provider, USDT0, owner.address, 250n * USDT);
    await fundToken(provider, USDT0, agent.address, 10n * USDT);
    await deploy(rpc, deployer.address, owner.address, treasury, taped, secrets);
    const deployed = await readDeployment(provider);
    const vault = await openVault(provider, owner, deployed, taped.processor, taped.policyChip, agent.address);
    const certId = await registerCertificate(provider, owner, deployed, taped);
    const config: CeilingConfig = {
      rpc,
      chainId: 196,
      token: USDT0,
      processor: taped.processor,
      pricingChip: taped.pricingChip,
      claimsChip: taped.claimsChip,
      factory: deployed.factory,
      registry: deployed.registry,
      cover: deployed.cover,
      pool: deployed.pool,
      vault,
      certId,
      localLimitCents: 200,
    };
    configPath = join(work, "deployment.json");
    writeFileSync(configPath, `${JSON.stringify(config, (_key, value) =>
      typeof value === "bigint" ? value.toString() : value, 2)}\n`, { mode: 0o600 });
    return { rpc, configPath, config, agentKey: agent.privateKey, payee, cleanup };
  } catch (error) {
    await cleanup();
    const detail = scrub(`${error instanceof Error ? error.message : "Fork setup failed"}\n${logs.join("").slice(-2000)}`, secrets);
    throw new Error(detail);
  }
}

async function tapeOut(rpc: string, deployer: string, work: string, secrets: string[]): Promise<{
  processor: string;
  pricingChip: bigint;
  claimsChip: bigint;
  policyChip: bigint;
}> {
  const statePath = join(work, "tapeout.json");
  await run("npm", ["run", "tapeout"], {
    XLAYER_RPC_URL: rpc,
    CEILING_FORK_SEND: "1",
    CEILING_DEPLOYER: deployer,
    CEILING_TAPEOUT_STATE: statePath,
    CEILING_CPU_NAME: "CeilingSdk",
    CEILING_FORK_EVAL_CASES: "1",
  }, secrets);
  const state = JSON.parse(readFileSync(statePath, "utf8")) as {
    processor?: string;
    ids?: { pricing?: string; claims?: string; policy?: string };
  };
  if (!state.processor || !state.ids?.pricing || !state.ids.claims || !state.ids.policy) {
    throw new Error("Tape-out state is missing the processor or chip ids");
  }
  return {
    processor: getAddress(state.processor),
    pricingChip: BigInt(state.ids.pricing),
    claimsChip: BigInt(state.ids.claims),
    policyChip: BigInt(state.ids.policy),
  };
}

async function deploy(
  rpc: string,
  deployer: string,
  owner: string,
  treasury: string,
  taped: { processor: string; pricingChip: bigint; claimsChip: bigint },
  secrets: string[],
): Promise<void> {
  const flagger2 = Wallet.createRandom().address;
  const guardian = Wallet.createRandom().address;
  const flagOwner = Wallet.createRandom().address;
  const pricingAdmin = Wallet.createRandom().address;
  const reviewerA = Wallet.createRandom().address;
  const reviewerB = Wallet.createRandom().address;
  const reviewerC = Wallet.createRandom().address;
  await run("bash", ["contracts/script/local-fork.sh", "deploy"], {
    XLAYER_RPC_URL: rpc,
    CEILING_FORK_SEND: "1",
    CEILING_FORK_UNLOCKED: "1",
    CEILING_USDT0: USDT0,
    CEILING_PROCESSOR: taped.processor,
    CEILING_PRICING_CHIP: taped.pricingChip.toString(),
    CEILING_CLAIMS_CHIP: taped.claimsChip.toString(),
    CEILING_TREASURY: treasury,
    CEILING_PROVER: owner,
    CEILING_FLAGGER: owner,
    CEILING_FLAGGER_2: flagger2,
    CEILING_GUARDIAN: guardian,
    CEILING_FLAG_OWNER: flagOwner,
    CEILING_PRICING_ADMIN: pricingAdmin,
    CEILING_REVIEWER_A: reviewerA,
    CEILING_REVIEWER_B: reviewerB,
    CEILING_REVIEWER_C: reviewerC,
    CEILING_DEPLOYER: deployer,
    CEILING_CERT_BOND: "0",
  }, secrets);
}

async function readDeployment(provider: JsonRpcProvider): Promise<{
  pool: string; cover: string; factory: string; registry: string;
}> {
  const journal = JSON.parse(readFileSync(join(
    repoRoot, "contracts", "broadcast", "Deploy.s.sol", "196", "run-latest.json",
  ), "utf8")) as { transactions?: { contractName?: string; contractAddress?: string }[] };
  const pool = journal.transactions?.find(tx => tx.contractName === "CoverPool")?.contractAddress;
  if (!pool) throw new Error("Deploy journal has no CoverPool address");
  const poolContract = new Contract(getAddress(pool), contractAbi("CoverPool"), provider);
  const cover = getAddress(String(await poolContract.coverDesk()));
  const coverContract = new Contract(cover, contractAbi("CoverDesk"), provider);
  const [factory, registry] = await Promise.all([
    coverContract.factory() as Promise<string>,
    coverContract.registry() as Promise<string>,
  ]);
  return { pool: getAddress(pool), cover, factory: getAddress(factory), registry: getAddress(registry) };
}

async function registerCertificate(
  provider: JsonRpcProvider,
  owner: JsonRpcSigner,
  deployed: { registry: string; factory: string },
  taped: { processor: string; policyChip: bigint },
): Promise<string> {
  const cpu = new Contract(taped.processor, ["function netlist(uint256) view returns (bytes)"], provider);
  const factory = new Contract(deployed.factory, contractAbi("VaultFactory"), provider);
  const registry = new Contract(deployed.registry, contractAbi("CertificateRegistry"), provider);
  const cert = {
    circuitId: taped.policyChip,
    netlistHash: keccak256(await cpu.netlist(taped.policyChip) as string),
    vaultCodehash: await factory.vaultCodehash() as string,
    jsonHash: keccak256(toUtf8Bytes("ceiling agent sdk fork certificate")),
    limits: {
      capTx: demoPolicy.capTx,
      capTxNew: demoPolicy.capTxNew,
      capDay: demoPolicy.capDay,
      capDayNew: demoPolicy.capDayNew,
      holdAbove: demoPolicy.holdAbove,
      hourStart: demoPolicy.hourStart,
      hourEnd: demoPolicy.hourEnd,
    },
  };
  const tx = await registry.connect(owner).getFunction("register").send(cert, "0x");
  const receipt = await tx.wait();
  if (!receipt || receipt.status !== 1) throw new Error("Certificate registration failed");
  const certId = String(await registry.certificateId(cert));
  if (await registry.isValid(certId) !== true) throw new Error("Certificate was not registered");
  return certId.toLowerCase();
}

async function openVault(
  provider: JsonRpcProvider,
  owner: JsonRpcSigner,
  deployed: { factory: string; pool: string },
  processor: string,
  policyChip: bigint,
  agent: string,
): Promise<string> {
  const factory = new Contract(deployed.factory, contractAbi("VaultFactory"), provider);
  const tx = await factory.connect(owner).getFunction("create").send(owner.address, agent, processor, policyChip);
  const receipt = await tx.wait();
  if (!receipt || receipt.status !== 1) throw new Error("Vault creation failed");
  const vault = receipt.logs.flatMap(log => {
    try {
      const parsed = factory.interface.parseLog(log);
      return parsed?.name === "VaultCreated" ? [getAddress(String(parsed.args.vault))] : [];
    } catch {
      return [];
    }
  })[0];
  if (!vault) throw new Error("Vault creation did not emit VaultCreated");
  const token = new Contract(USDT0, TOKEN_ABI, provider);
  const pool = new Contract(deployed.pool, contractAbi("CoverPool"), provider);
  const approved = await token.connect(owner).getFunction("approve").send(deployed.pool, 200n * USDT);
  if ((await approved.wait())?.status !== 1) throw new Error("Pool approval failed");
  const deposited = await pool.connect(owner).getFunction("deposit").send(200n * USDT);
  if ((await deposited.wait())?.status !== 1) throw new Error("Pool deposit failed");
  const seeded = await token.connect(owner).getFunction("transfer").send(vault, 30n * USDT);
  if ((await seeded.wait())?.status !== 1) throw new Error("Vault funding failed");
  return vault;
}

async function bemNeeded(provider: JsonRpcProvider): Promise<bigint> {
  const factory = new Contract(TAPEOUT_FACTORY, ["function deployFee() view returns (uint256)"], provider);
  const fee = await factory.deployFee() as bigint;
  return fee + 10n ** 18n;
}

async function impersonated(provider: JsonRpcProvider): Promise<JsonRpcSigner> {
  const account = Wallet.createRandom().address;
  await fundOkb(provider, account);
  await provider.send("anvil_impersonateAccount", [account]);
  return new JsonRpcSigner(provider, account);
}

async function fundOkb(provider: JsonRpcProvider, account: string): Promise<void> {
  await provider.send("anvil_setBalance", [account, quantity(1_000n * 10n ** 18n)]);
}

async function fundToken(provider: JsonRpcProvider, token: string, recipient: string, amount: bigint): Promise<void> {
  const contract = new Contract(token, TOKEN_ABI, provider);
  const topic = id("Transfer(address,address,uint256)");
  let logs: Awaited<ReturnType<JsonRpcProvider["getLogs"]>> = [];
  try {
    logs = await provider.getLogs({
      address: token,
      topics: [topic],
    fromBlock: FORK_BLOCK - 99,
    toBlock: FORK_BLOCK,
    });
  } catch {
    logs = [];
  }
  const ranked = new Map<string, bigint>();
  for (const log of logs) {
    const parsed = contract.interface.parseLog(log);
    if (!parsed) continue;
    const value = BigInt(parsed.args.value);
    for (const side of [parsed.args.from, parsed.args.to]) {
      const account = getAddress(String(side));
      const seen = ranked.get(account) ?? 0n;
      if (value > seen) ranked.set(account, value);
    }
  }
  const holders = [...ranked.entries()].sort((a, b) => (a[1] > b[1] ? -1 : 1)).slice(0, 25);
  for (const [holder] of holders) {
    if (holder === recipient) continue;
    const balance = await contract.balanceOf(holder) as bigint;
    if (balance < amount) continue;
    await fundOkb(provider, holder);
    await provider.send("anvil_impersonateAccount", [holder]);
    const signer = new JsonRpcSigner(provider, holder);
    const tx = await contract.connect(signer).getFunction("transfer").send(recipient, amount);
    const receipt = await tx.wait();
    if (receipt?.status === 1 && await contract.balanceOf(recipient) as bigint >= amount) return;
  }
  await fundByStorage(provider, contract, recipient, amount);
}

async function fundByStorage(provider: JsonRpcProvider, token: Contract, account: string, amount: bigint): Promise<void> {
  const current = await token.balanceOf(account) as bigint;
  const data = token.interface.encodeFunctionData("balanceOf", [account]);
  const trace = await provider.send("debug_traceCall", [
    { to: await token.getAddress(), data },
    "latest",
    { disableMemory: true, disableStorage: true },
  ]) as { structLogs?: { op?: string; stack?: string[] }[] };
  const slots: string[] = [];
  for (const step of trace.structLogs ?? []) {
    if (step.op !== "SLOAD" || !step.stack?.length) continue;
    const slot = quantity(BigInt(step.stack[step.stack.length - 1] ?? "0"));
    if (!slots.includes(slot)) slots.push(slot);
  }
  const tokenAddress = await token.getAddress();
  for (const slot of slots) {
    const previous = await provider.getStorage(tokenAddress, slot);
    if (BigInt(previous) !== current) continue;
    await provider.send("anvil_setStorageAt", [tokenAddress, slot, quantity(amount)]);
    if (await token.balanceOf(account) as bigint === amount) return;
    await provider.send("anvil_setStorageAt", [tokenAddress, slot, previous]);
  }
  throw new Error(`Unable to fund ${tokenAddress} on the fork`);
}

async function waitForFork(rpc: string, anvil: ChildProcess, logs: string[]): Promise<void> {
  const deadline = Date.now() + 90_000;
  let last = "";
  while (Date.now() < deadline) {
    if (anvil.exitCode !== null) throw new Error(`Anvil exited ${anvil.exitCode}: ${logs.join("").slice(-1500)}`);
    try {
      const chain = await rpcCall(rpc, "eth_chainId", []);
      const info = await rpcCall(rpc, "anvil_nodeInfo", []) as { forkConfig?: { forkBlockNumber?: unknown } };
      const block = Number(info?.forkConfig?.forkBlockNumber);
      if (chain === "0xc4" && block === FORK_BLOCK) return;
      last = `chain ${String(chain)} block ${block}`;
    } catch (error) {
      last = error instanceof Error ? error.message : "waiting";
    }
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  throw new Error(`Anvil fork did not become ready (${last})`);
}

function rpcCall(rpc: string, method: string, params: unknown[]): Promise<unknown> {
  return fetch(rpc, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  }).then(async response => {
    if (!response.ok) throw new Error(`${method} HTTP ${response.status}`);
    const body = await response.json() as { result?: unknown; error?: { message?: string } };
    if (body.error) throw new Error(body.error.message ?? method);
    return body.result;
  });
}

function run(command: string, args: string[], extra: Record<string, string>, secrets: string[]): Promise<string> {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined) continue;
    // Git injects GIT_CONFIG_KEY_* for this process. Leave those alone.
    if (!key.startsWith("GIT_") && /_KEY$|MNEMONIC|SECRET|PASSWORD|TOKEN/i.test(key)) continue;
    env[key] = value;
  }
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: repoRoot, env: { ...env, ...extra }, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    child.stdout.on("data", chunk => { out += String(chunk); });
    child.stderr.on("data", chunk => { err += String(chunk); });
    child.on("error", error => reject(error));
    child.on("close", code => {
      if (code === 0) resolve(out);
      else reject(new Error(scrub(`${command} failed\n${out}\n${err}`, secrets).slice(-4000)));
    });
  });
}

function scrub(text: string, secrets: string[]): string {
  let out = text;
  for (const secret of secrets) if (secret.length > 8) out = out.split(secret).join("[redacted]");
  return out;
}

function quantity(value: bigint): string {
  return `0x${value.toString(16).padStart(64, "0")}`;
}

function pathExists(path: string): boolean {
  try {
    statSync(path);
    return true;
  } catch {
    return false;
  }
}

function commandExists(command: string): boolean {
  return (process.env.PATH ?? "").split(":").some(dir => pathExists(join(dir, command)));
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        server.close();
        reject(new Error("No local port"));
        return;
      }
      const { port } = address;
      server.close(() => resolve(port));
    });
  });
}

function stop(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null) return Promise.resolve();
  return new Promise(resolve => {
    child.once("close", () => resolve());
    child.kill("SIGTERM");
    setTimeout(() => {
      if (child.exitCode === null) child.kill("SIGKILL");
    }, 2_000).unref();
  });
}
