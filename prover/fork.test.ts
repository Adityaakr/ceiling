import assert from "node:assert/strict";
import {execFile, spawn, type ChildProcess} from "node:child_process";
import {accessSync, constants} from "node:fs";
import {mkdtemp, readFile, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {delimiter, join} from "node:path";
import {test} from "node:test";
import {fileURLToPath} from "node:url";
import {promisify} from "node:util";
import {
  AbiCoder, Contract, ContractFactory, JsonRpcProvider, Wallet, ZeroAddress, getAddress, getBytes, keccak256,
  toBeHex, verifyMessage, zeroPadValue,
} from "ethers";
import {demoPolicy, simulator, unpack} from "../chips/index.js";
import {readCircuit} from "./chain.js";
import {prove} from "./proof.js";
import {registryAbi} from "./register.js";

const exec = promisify(execFile);
const root = fileURLToPath(new URL("..", import.meta.url));
const tsx = fileURLToPath(new URL("../node_modules/tsx/dist/cli.mjs", import.meta.url));
const coder = AbiCoder.defaultAbiCoder();

function executable(file: string) {
  try {
    accessSync(file, constants.X_OK);
    return file;
  } catch {
    return undefined;
  }
}

function resolveBin(envName: string, name: string) {
  const fromEnv = process.env[envName];
  if (fromEnv) return executable(fromEnv);
  for (const directory of (process.env.PATH ?? "").split(delimiter)) {
    if (!directory) continue;
    const found = executable(join(directory, name));
    if (found) return found;
  }
  return undefined;
}

const anvilBin = resolveBin("ANVIL_BIN", "anvil");
const forgeBin = resolveBin("FORGE_BIN", "forge");

function skipReason(needsForge: boolean) {
  if (process.env.CEILING_FORK_TEST !== "1") return "CEILING_FORK_TEST=1 is not set";
  if (!anvilBin) return "anvil was not found on PATH or at ANVIL_BIN";
  if (needsForge && !forgeBin) return "forge was not found on PATH or at FORGE_BIN";
  return false;
}

// Anvil's published development keys. They are not secret and are used only on the local fork.
// The first two Anvil accounts have EIP-7702 delegations on X Layer at this block, so a NAND
// mint cannot deliver ERC-1155 to them. These later accounts have no code.
const PROVER_KEY = "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a";
const SENDER_KEY = "0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6";
const BEM = "0x60e62efa9405d6873c5deabd4e6cc91c25363952";
const USDT0 = "0x779Ded0c9e1022225f8E0630b35a9b54bE713736";
const FORK_URL = "https://rpc.xlayer.tech";
const FORK_BLOCK = "77763195";

interface Running {child: ChildProcess; log: () => string}

function startAnvil(binary: string, args: string[]): Running {
  const child = spawn(binary, args, {stdio: ["ignore", "pipe", "pipe"]});
  let text = "";
  const take = (chunk: Buffer) => { text = (text + chunk.toString()).slice(-16_000); };
  child.stdout?.on("data", take);
  child.stderr?.on("data", take);
  child.on("error", error => { text += `\n${error.message}`; });
  return {child, log: () => text};
}

async function waitReady(rpc: string, running: Running) {
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    if (running.child.exitCode !== null) {
      throw new Error(`anvil exited ${running.child.exitCode}: ${running.log()}`);
    }
    try {
      const response = await fetch(rpc, {
        method: "POST", headers: {"content-type": "application/json"},
        body: JSON.stringify({jsonrpc: "2.0", id: 1, method: "eth_chainId", params: []}),
      });
      if (response.ok) {
        const body = await response.json() as {result?: string};
        if (body.result) return body.result;
      }
    } catch { /* process is still binding the port */ }
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  throw new Error(`anvil did not start: ${running.log()}`);
}

async function stop(running: Running) {
  if (running.child.exitCode !== null) return;
  running.child.kill("SIGTERM");
  const deadline = Date.now() + 5_000;
  while (running.child.exitCode === null && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  if (running.child.exitCode === null) running.child.kill("SIGKILL");
}

async function run(command: string, args: string[], env: NodeJS.ProcessEnv = {}) {
  try {
    return (await exec(command, args, {
      cwd: root, env: {...process.env, ...env}, timeout: 240_000, maxBuffer: 16 * 1024 * 1024,
    })).stdout;
  } catch (error) {
    const failed = error as {stdout?: string; stderr?: string; message?: string};
    throw new Error([failed.stdout, failed.stderr, failed.message].filter(Boolean).join("\n"));
  }
}

function ceiling(args: string[], env: NodeJS.ProcessEnv = {}) {
  return run(process.execPath, [tsx, "prover/cli.ts", ...args], env);
}

async function fundErc20(provider: JsonRpcProvider, token: string, account: string, amount: bigint) {
  const erc20 = new Contract(token, ["function balanceOf(address) view returns (uint256)"], provider);
  const current = BigInt(await erc20.balanceOf(account));
  const slots = new Set<string>();
  try {
    const traced = await provider.send("debug_traceCall", [
      {to: token, data: erc20.interface.encodeFunctionData("balanceOf", [account])},
      "latest", {tracer: "prestateTracer"},
    ]) as {pre?: Record<string, {storage?: Record<string, string>}>} &
      Record<string, {storage?: Record<string, string>}>;
    const accounts = traced.pre ?? traced;
    for (const [holder, state] of Object.entries(accounts)) {
      if (!state || typeof state !== "object" || !("storage" in state) || !state.storage) continue;
      try {
        if (getAddress(holder) !== getAddress(token)) continue;
      } catch { continue; }
      for (const [slot, value] of Object.entries(state.storage)) {
        try {
          if (BigInt(value) === current) slots.add(zeroPadValue(slot, 32));
        } catch { /* tracer returned a non-word */ }
      }
    }
  } catch { /* mapping-slot search still runs */ }
  for (let slot = 0n; slot < 30n; slot++) {
    slots.add(keccak256(coder.encode(["address", "uint256"], [account, slot])));
  }
  const word = zeroPadValue(toBeHex(amount), 32);
  for (const slot of slots) {
    const previous = await provider.getStorage(token, slot);
    try {
      await provider.send("anvil_setStorageAt", [token, slot, word]);
      if (BigInt(await erc20.balanceOf(account)) === amount) return;
    } catch { /* a neighboring slot can make balanceOf revert */ }
    await provider.send("anvil_setStorageAt", [token, slot, previous]);
  }
  throw new Error(`Unable to locate the ${token} balance slot`);
}

async function deploy(wallet: Wallet, file: string, args: unknown[]) {
  const artifact = JSON.parse(await readFile(join(root, "contracts/out", file), "utf8")) as {
    abi: string; bytecode: {object: string};
  };
  if (artifact.bytecode.object.includes("__$")) throw new Error(`Unlinked bytecode in ${file}`);
  const factory = new ContractFactory(artifact.abi, artifact.bytecode.object, wallet);
  if (!wallet.provider) throw new Error("Deployer wallet has no provider");
  const nonce = await wallet.provider.getTransactionCount(wallet.address, "latest");
  const contract = await factory.deploy(...args, {nonce});
  await contract.waitForDeployment();
  return contract;
}

test("register --broadcast refuses chain 196 unless every mainnet gate is set", {
  skip: skipReason(false),
}, async () => {
  if (!anvilBin) return;
  const rpc = "http://127.0.0.1:18562";
  const running = startAnvil(anvilBin, ["--host", "127.0.0.1", "--port", "18562", "--chain-id", "196", "--quiet"]);
  const provider = new JsonRpcProvider(rpc, 196, {staticNetwork: true});
  try {
    assert.equal(await waitReady(rpc, running), "0xc4");
    const dir = await mkdtemp(join(tmpdir(), "ceiling-refuse-"));
    const cert = join(dir, "cert.json");
    await writeFile(cert, "{}\n");
    const before = await provider.getBlockNumber();
    const missing: Array<{args: string[]; send: string; pattern: RegExp}> = [
      {args: ["--broadcast"], send: "", pattern: /without --allow-mainnet/},
      {args: ["--broadcast", "--allow-mainnet"], send: "", pattern: /CEILING_MAINNET_SEND/},
      {args: ["--broadcast", "--confirm", "0xabc"], send: "", pattern: /without --allow-mainnet/},
      {args: ["--broadcast"], send: "1", pattern: /without --allow-mainnet/},
      {args: ["--broadcast", "--allow-mainnet", "--confirm", "0xabc"], send: "", pattern: /CEILING_MAINNET_SEND/},
      {args: ["--broadcast", "--allow-mainnet"], send: "1", pattern: /without --confirm/},
      {args: ["--broadcast", "--confirm", "0xabc"], send: "1", pattern: /without --allow-mainnet/},
      {args: ["--broadcast", "--allow-mainnet"], send: "true", pattern: /CEILING_MAINNET_SEND/},
    ];
    for (const {args, send, pattern} of missing) {
      await assert.rejects(ceiling([
        "register", "--cert", cert, "--registry", ZeroAddress, "--rpc", rpc, ...args,
      ], {CEILING_PROVER_KEY: PROVER_KEY, CEILING_MAINNET_SEND: send}), pattern);
      assert.equal(await provider.getBlockNumber(), before);
    }
  } finally {
    provider.destroy();
    await stop(running);
  }
});

test("fork tape-out, prove, register, and challenge", {
  skip: skipReason(true), timeout: 360_000,
}, async () => {
  if (!anvilBin || !forgeBin) return;
  const rpc = "http://127.0.0.1:18561";
  const running = startAnvil(anvilBin, [
    "--host", "127.0.0.1", "--port", "18561", "--chain-id", "196",
    "--fork-url", FORK_URL, "--fork-block-number", FORK_BLOCK,
    "--no-fork-node-info", "--timeout", "60000", "--retries", "5", "--quiet",
  ]);
  const provider = new JsonRpcProvider(rpc, 196, {staticNetwork: true, cacheTimeout: -1});
  try {
    assert.equal(await waitReady(rpc, running), "0xc4");
    const prover = new Wallet(PROVER_KEY, provider);
    const sender = new Wallet(SENDER_KEY, provider);
    assert.notEqual(prover.address, sender.address);
    assert.equal(await provider.getCode(prover.address), "0x");
    assert.equal(await provider.getCode(sender.address), "0x");
    await provider.send("anvil_setBalance", [prover.address, toBeHex(10n * 10n ** 18n)]);
    await provider.send("anvil_setBalance", [sender.address, toBeHex(10n ** 18n)]);
    await provider.send("anvil_setBalance", [
      "0x0000000000000000000000000000000000000001", toBeHex(10n ** 18n),
    ]);
    await fundErc20(provider, BEM, prover.address, 100_000_000n);
    await run(forgeBin, ["build", "--root", "contracts"]);

    const dir = await mkdtemp(join(tmpdir(), "ceiling-fork-"));
    const statePath = join(dir, "tapeout.json");
    console.log("tape-out on the X Layer fork");
    await run(process.execPath, [tsx, "chips/tapeout.ts"], {
      XLAYER_RPC_URL: rpc,
      CEILING_FORK_SEND: "1",
      CEILING_DEPLOYER_KEY: PROVER_KEY,
      CEILING_TAPEOUT_STATE: statePath,
      CEILING_CPU_NAME: "CE02",
      CEILING_FORK_EVAL_CASES: "1",
    });
    const state = JSON.parse(await readFile(statePath, "utf8")) as {
      processor: string; ids: {policy: string};
    };
    const processor = getAddress(state.processor);
    const policyId = state.ids.policy;
    console.log(`taped out policy #${policyId} on ${processor}`);

    const pool = await deploy(prover, "CoverPool.sol/CoverPool.json", [USDT0]);
    const factory = await deploy(prover, "VaultFactory.sol/VaultFactory.json", [await pool.getAddress()]);
    const vaultCodehash = String(await factory.getFunction("vaultCodehash")());
    const registryContract = await deploy(prover, "CertificateRegistry.sol/CertificateRegistry.json",
      [processor, prover.address, 0]);
    const registryAddress = await registryContract.getAddress();
    const certPath = join(dir, "cert.json");
    console.log("prove from chain bytes");
    await ceiling(["prove", processor, policyId, "--vault-codehash", vaultCodehash, "--rpc", rpc, "--out", certPath]);
    const verified = await ceiling(["verify", certPath, "--vault-codehash", vaultCodehash, "--rpc", rpc]);
    assert.match(verified, /Verified P1–P6/);
    const cert = JSON.parse(await readFile(certPath, "utf8")) as {
      chainId: number; circuitId: number; processor: string; properties: Record<string, string>;
      params: {capTx: number; capDay: number};
    };
    assert.equal(cert.chainId, 196);
    assert.equal(cert.circuitId, Number(policyId));
    assert.equal(getAddress(cert.processor), processor);
    for (const name of ["P1", "P2", "P3", "P4", "P5", "P6"]) assert.equal(cert.properties[name], "proven");
    assert.equal(cert.params.capTx, demoPolicy.capTx);

    const registry = new Contract(registryAddress, registryAbi, provider);
    const nonce = await provider.getTransactionCount(prover.address);
    const dry = JSON.parse(await ceiling([
      "register", "--cert", certPath, "--registry", registryAddress, "--rpc", rpc,
    ], {CEILING_PROVER_KEY: PROVER_KEY})) as {dryRun: boolean; certId: string; data: string; value: string};
    assert.equal(dry.dryRun, true);
    assert.equal(dry.value, "0");
    assert.equal(await provider.getTransactionCount(prover.address), nonce);
    assert.equal(await registry.isValid(dry.certId), false);
    const decoded = registry.interface.decodeFunctionData("register", dry.data);
    const signature = String(decoded[1]);
    assert.equal(getBytes(signature).length, 65);
    assert.ok([27, 28].includes(getBytes(signature)[64]));
    assert.equal(verifyMessage(getBytes(dry.certId), signature), prover.address);
    assert.equal(String(decoded[0][3]).toLowerCase(), keccak256(await readFile(certPath)));
    const submitted = await sender.sendTransaction({to: registryAddress, data: dry.data, value: 0n});
    const submission = await submitted.wait();
    assert.equal(submission?.status, 1);
    assert.equal(await registry.isValid(dry.certId), true);
    assert.equal(await provider.getTransactionCount(prover.address), nonce);

    const source = await readCircuit(rpc, processor, Number(policyId));
    const broken = {...demoPolicy, capTx: 400};
    const {properties} = await prove(source.chip, broken);
    assert.equal(typeof properties.P1, "object");
    if (typeof properties.P1 !== "object") throw new Error("Expected a P1 counterexample");
    const packed = getBytes(properties.P1.counterexample);
    const inputs = unpack(packed);
    assert.ok(inputs < 1n << 54n);
    assert.ok(simulator(source.chip)(packed)[0] & 1);
    assert.ok((inputs & 65535n) > 400n);
    await assert.rejects(registry.challenge.staticCall(dry.certId, inputs));

    const tamperedPath = join(dir, "tampered.json");
    const tampered = JSON.parse(await readFile(certPath, "utf8")) as {params: {capTx: number}};
    tampered.params = {...tampered.params, capTx: 400};
    await writeFile(tamperedPath, JSON.stringify(tampered, null, 2) + "\n");
    const sent = JSON.parse(await ceiling([
      "register", "--cert", tamperedPath, "--registry", registryAddress, "--rpc", rpc, "--broadcast",
    ], {CEILING_PROVER_KEY: PROVER_KEY})) as {dryRun: boolean; valid: boolean; tx: string; certId: string};
    assert.equal(sent.dryRun, false);
    assert.equal(sent.valid, true);
    assert.equal((await provider.getTransactionReceipt(sent.tx))?.status, 1);
    assert.equal(await registry.isValid(sent.certId), true);
    assert.notEqual(sent.certId, dry.certId);
    const challenge = await new Contract(registryAddress, registryAbi, sender).getFunction("challenge")(
      sent.certId, inputs);
    assert.equal((await challenge.wait())?.status, 1);
    assert.equal(await registry.isValid(sent.certId), false);
    assert.equal(await registry.revoked(sent.certId), true);
    assert.equal(await registry.isValid(dry.certId), true);
    console.log(`registered ${dry.certId} and revoked ${sent.certId}`);
  } finally {
    provider.destroy();
    await stop(running);
  }
});
