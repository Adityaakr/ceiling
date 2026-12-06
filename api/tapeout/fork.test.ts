import assert from "node:assert/strict";
import {spawn, type ChildProcess} from "node:child_process";
import {accessSync, constants} from "node:fs";
import {mkdtemp, readFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {test} from "node:test";
import {fileURLToPath} from "node:url";
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {
  AbiCoder, Contract, ContractFactory, JsonRpcProvider, Wallet, getAddress, keccak256, toBeHex,
  zeroPadValue,
} from "ethers";
import {createTapeoutServer, listen, openTapeout} from "./server.js";

const exec = promisify(execFile);
const root = fileURLToPath(new URL("../..", import.meta.url));
const home = process.env.HOME ?? "/home/ubuntu";
const anvilBin = join(home, ".foundry/bin/anvil");
const forgeBin = join(home, ".foundry/bin/forge");
const coder = AbiCoder.defaultAbiCoder();
const factoryAddress = "0x1f09daefa827f02cbb40967cc91b259763760761";
const bemAddress = "0x60e62efa9405d6873c5deabd4e6cc91c25363952";
const usdtAddress = "0x779Ded0c9e1022225f8E0630b35a9b54bE713736";
const forkUrl = "https://rpc.xlayer.tech";
const forkBlock = "77763195";
// Anvil's published development keys. They are not secret and are used only on this local fork.
const operatorKey = "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a";
const ownerKey = "0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6";
const fee = 1_000_000n;

const factoryAbi = [
  "function deployFee() view returns (uint256)",
  "function isCPU(address) view returns (bool)",
  "function createCPU(string,string,string,uint256,uint256) payable returns (address,address)",
  "event CPUCreated(address indexed circuits,address indexed transistors,address indexed creator,string name,uint256 supply,uint256 mintPrice)",
];
const bemAbi = [
  "function balanceOf(address) view returns (uint256)",
  "function allowance(address,address) view returns (uint256)",
  "function approve(address,uint256) returns (bool)",
];
const transistorAbi = [
  "function balanceOf(address,uint256) view returns (uint256)",
  "function mintPrice() view returns (uint256)",
  "function protocolFee() view returns (uint256)",
  "function mint(uint256,uint256)",
];
const cpuAbi = [
  "function TAPEOUT_FEE() view returns (uint256)",
  "function transistors() view returns (address)",
  "function ownerOf(uint256) view returns (address)",
  "event TapedOut(uint256 indexed circuitId,address indexed author,uint32 gateCount,uint32 nState)",
];
const tokenAbi = ["function balanceOf(address) view returns (uint256)", "function transfer(address,uint256) returns (bool)"];
const registryAbi = ["function isValid(bytes32) view returns (bool)", "function prover() view returns (address)"];

test("fork tape-out pays, transfers the NFT, proves, and registers", {
  skip: process.env.CEILING_TAPEOUT_FORK !== "1",
  timeout: 420_000,
}, async () => {
  accessSync(anvilBin, constants.X_OK);
  accessSync(forgeBin, constants.X_OK);
  const rpc = "http://127.0.0.1:18573";
  const running = startAnvil([
    "--host", "127.0.0.1", "--port", "18573", "--chain-id", "196",
    "--fork-url", forkUrl, "--fork-block-number", forkBlock,
    "--gas-limit", "30000000", "--timeout", "60000", "--retries", "5", "--quiet",
  ]);
  const provider = new JsonRpcProvider(rpc, 196, {staticNetwork: true, cacheTimeout: -1});
  const captured: string[] = [];
  const originalError = console.error;
  const originalLog = console.log;
  console.error = (...args: unknown[]) => {
    captured.push(args.map(String).join(" "));
    originalError(...args);
  };
  console.log = (...args: unknown[]) => {
    captured.push(args.map(String).join(" "));
    originalLog(...args);
  };
  let server: ReturnType<typeof createTapeoutServer> | undefined;
  let closeChain = () => {};
  try {
    assert.equal(await waitReady(rpc, running), "0xc4");
    const info = await provider.send("anvil_nodeInfo", []) as {forkConfig?: {forkBlockNumber?: unknown}};
    assert.equal(Number(info.forkConfig?.forkBlockNumber), Number(forkBlock));
    const operator = new Wallet(operatorKey, provider);
    const owner = new Wallet(ownerKey, provider);
    assert.equal(await provider.getCode(operator.address), "0x");
    assert.equal(await provider.getCode(owner.address), "0x");
    let prover = Wallet.createRandom();
    for (let attempt = 0; attempt < 5; attempt++) {
      if (await provider.getCode(prover.address) === "0x" && await provider.getBalance(prover.address) === 0n) break;
      prover = Wallet.createRandom();
    }
    assert.equal(await provider.getCode(prover.address), "0x");
    assert.equal(await provider.getBalance(prover.address), 0n);
    assert.notEqual(prover.address, operator.address);
    const proverNonce = await provider.getTransactionCount(prover.address);
    await provider.send("anvil_setBalance", [operator.address, toBeHex(2n * 10n ** 18n)]);
    await provider.send("anvil_setBalance", [owner.address, toBeHex(2n * 10n ** 18n)]);
    await fundErc20(provider, bemAddress, operator.address, 10n ** 18n);
    await fundErc20(provider, usdtAddress, owner.address, 5n * fee);
    await exec(forgeBin, ["build", "--root", "contracts"], {cwd: root});

    const factory = new Contract(factoryAddress, factoryAbi, provider);
    const bem = new Contract(bemAddress, bemAbi, provider);
    const deployFee = BigInt(await factory.deployFee());
    if (BigInt(await bem.allowance(operator.address, factoryAddress)) < deployFee) {
      await send(bem, operator, "approve", [factoryAddress, deployFee]);
    }
    const name = `C20${keccak256(toBeHex(Date.now())).slice(2, 8)}`;
    const created = await send(factory, operator, "createCPU", [name, "CLNG", "Ceiling tape-out", 10_000n, 0n]);
    const born = created.logs.map(log => {
      try { return factory.interface.parseLog(log); } catch { return null; }
    }).find(parsed => parsed?.name === "CPUCreated");
    if (!born) throw new Error("createCPU emitted no CPUCreated event");
    const processor = getAddress(born.args.circuits as string);
    assert.equal(await factory.isCPU(processor), true);
    const cpu = new Contract(processor, cpuAbi, provider);
    const transistorAddress = getAddress(await cpu.transistors());
    const transistor = new Contract(transistorAddress, transistorAbi, provider);
    assert.equal(await transistor.mintPrice(), 0n);
    const protocolFee = BigInt(await transistor.protocolFee());
    if (BigInt(await bem.allowance(operator.address, transistorAddress)) < protocolFee) {
      await send(bem, operator, "approve", [transistorAddress, protocolFee]);
    }
    await send(transistor, operator, "mint", [0n, 5_000n]);
    assert.ok(BigInt(await transistor.balanceOf(operator.address, 0n)) >= 2_000n);

    const pool = await deploy(operator, "CoverPool.sol/CoverPool.json", [usdtAddress]);
    const vaultFactory = await deploy(operator, "VaultFactory.sol/VaultFactory.json", [await pool.getAddress()]);
    const vaultCodehash = String(await vaultFactory.getFunction("vaultCodehash")()).toLowerCase();
    const registryContract = await deploy(operator, "CertificateRegistry.sol/CertificateRegistry.json",
      [processor, prover.address, 0]);
    const registryAddress = await registryContract.getAddress();
    assert.equal(getAddress(await registryContract.getFunction("prover")()), prover.address);

    const dir = await mkdtemp(join(tmpdir(), "ceiling-tapeout-"));
    const journalPath = join(dir, "journal.json");
    const opened = await openTapeout({
      ...process.env,
      XLAYER_RPC_URL: rpc,
      CEILING_FORK_SEND: "1",
      CEILING_MAINNET_SEND: "",
      CEILING_TAPEOUT_TEST_HOOKS: "1",
      CEILING_TAPEOUT_JOURNAL: journalPath,
      CEILING_PROCESSOR: processor,
      CEILING_REGISTRY: registryAddress,
      CEILING_VAULT_CODEHASH: vaultCodehash,
      CEILING_USDT0: usdtAddress,
      CEILING_OPERATOR_KEY: operatorKey,
      CEILING_PROVER_KEY: prover.privateKey,
      CEILING_TAPEOUT_FEE: fee.toString(),
    });
    closeChain = opened.connected.close;
    server = createTapeoutServer(opened.service, opened.config.secrets);
    await listen(server, 0, "127.0.0.1");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Server did not bind");
    const base = `http://127.0.0.1:${address.port}`;
    const usdt = new Contract(usdtAddress, tokenAbi, owner);
    const registry = new Contract(registryAddress, registryAbi, provider);

    const firstPay = await usdt.transfer(operator.address, fee);
    await firstPay.wait();
    const tapedBefore = await tapedOut(cpu);
    const done = await post(`${base}/tapeout`, {
      owner: owner.address, template: "api-buyer", send: true,
      payment: {kind: "usdt0", txHash: firstPay.hash},
    });
    assert.equal(done.status, 200, JSON.stringify(done.body));
    assert.equal(done.body.status, "registered");
    assert.equal(done.body.valid, true);
    assert.equal(done.body.nIn, 54);
    assert.equal(done.body.nOut, 2);
    assert.equal(done.body.nState, 0);
    assert.equal(done.body.fee, fee.toString());
    const cert = done.body.certificate as {
      chainId: number; nIn: number; nOut: number; nState: number; ceilingPerDay: number;
      riskFlags: {A: boolean; B: boolean}; properties: Record<string, string>;
    };
    assert.equal(cert.chainId, 196);
    assert.equal(cert.nIn, 54);
    assert.equal(cert.nOut, 2);
    assert.equal(cert.nState, 0);
    assert.equal(cert.ceilingPerDay, 2000);
    assert.equal(cert.riskFlags.A, false);
    assert.equal(cert.riskFlags.B, false);
    for (const name of ["P1", "P2", "P3", "P4", "P5", "P6"]) assert.equal(cert.properties[name], "proven");
    assert.equal(await registry.isValid(done.body.certId), true);
    assert.equal(getAddress(await cpu.ownerOf(done.body.circuitId as string)), owner.address);
    assert.equal(await tapedOut(cpu), tapedBefore + 1);
    const replay = await post(`${base}/tapeout`, {
      owner: owner.address, template: "api-buyer", send: true,
      payment: {kind: "usdt0", txHash: firstPay.hash},
    });
    assert.equal(replay.body.id, done.body.id);
    assert.equal(replay.body.circuitId, done.body.circuitId);
    assert.equal(await tapedOut(cpu), tapedBefore + 1);
    const fetched = await get(`${base}/tapeout/${done.body.id}`);
    assert.equal(fetched.status, 200);
    assert.equal(fetched.body.certId, done.body.certId);

    const nonce = `0x${"24".repeat(32)}`;
    const exact = await post(`${base}/tapeout`, {
      owner: owner.address, template: "social-tipper", send: true,
      payment: {kind: "x402", payload: {
        x402Version: 1, scheme: "exact", network: "eip155:196",
        payload: {authorization: {
          from: owner.address, to: operator.address, value: fee.toString(), nonce,
        }},
      }},
    });
    assert.equal(exact.status, 200, JSON.stringify(exact.body));
    assert.equal(exact.body.status, "registered");
    assert.equal(exact.body.scheme, "exact");
    assert.equal(await registry.isValid(exact.body.certId), true);
    assert.equal(getAddress(await cpu.ownerOf(exact.body.circuitId as string)), owner.address);
    assert.notEqual(exact.body.circuitId, done.body.circuitId);
    assert.equal(await tapedOut(cpu), tapedBefore + 2);
    const social = exact.body.certificate as {riskFlags: {A: boolean; B: boolean}; ceilingPerDay: number};
    assert.equal(social.riskFlags.A, true);
    assert.equal(social.riskFlags.B, false);
    assert.equal(social.ceilingPerDay, 1000);

    const before = BigInt(await usdt.balanceOf(owner.address));
    const failPay = await usdt.transfer(operator.address, fee);
    await failPay.wait();
    assert.equal(before - BigInt(await usdt.balanceOf(owner.address)), fee);
    const failed = await post(`${base}/tapeout`, {
      owner: owner.address, template: "shopper", send: true, failAfter: "payment",
      payment: {kind: "usdt0", txHash: failPay.hash},
    });
    assert.equal(failed.status, 200, JSON.stringify(failed.body));
    assert.equal(failed.body.status, "refunded");
    assert.equal(BigInt(await usdt.balanceOf(owner.address)), before);
    assert.equal(await tapedOut(cpu), tapedBefore + 2);
    const failedAgain = await post(`${base}/tapeout`, {
      owner: owner.address, template: "shopper", send: true, failAfter: "payment",
      payment: {kind: "usdt0", txHash: failPay.hash},
    });
    assert.equal(failedAgain.body.status, "refunded");
    assert.equal(await tapedOut(cpu), tapedBefore + 2);
    assert.equal(BigInt(await usdt.balanceOf(owner.address)), before);

    assert.equal(await provider.getBalance(prover.address), 0n);
    assert.equal(await provider.getTransactionCount(prover.address), proverNonce);
    const token = new Contract(usdtAddress, tokenAbi, provider);
    const bemView = new Contract(bemAddress, bemAbi, provider);
    assert.equal(await token.balanceOf(prover.address), 0n);
    assert.equal(await bemView.balanceOf(prover.address), 0n);
    const journal = await readFile(journalPath, "utf8");
    const rendered = [journal, JSON.stringify(done.body), JSON.stringify(exact.body), JSON.stringify(failed.body),
      captured.join("\n")].join("\n");
    assert.equal(rendered.includes(prover.privateKey), false);
    assert.equal(rendered.includes(prover.privateKey.slice(2)), false);
    assert.equal(rendered.includes(operatorKey), false);
    assert.equal(rendered.includes(operatorKey.slice(2)), false);
    assert.equal(rendered.includes(ownerKey), false);
    originalLog(`registered ${String(done.body.certId)} and refunded ${String(failed.body.refundTx)}`);
  } finally {
    console.error = originalError;
    console.log = originalLog;
    if (server) await new Promise<void>(resolve => server?.close(() => resolve()));
    closeChain();
    provider.destroy();
    await stop(running);
  }
});

function startAnvil(args: string[]) {
  const child = spawn(anvilBin, args, {stdio: ["ignore", "pipe", "pipe"]});
  let text = "";
  const take = (chunk: Buffer) => { text = (text + chunk.toString()).slice(-20_000); };
  child.stdout?.on("data", take);
  child.stderr?.on("data", take);
  child.on("error", error => { text += `\n${error.message}`; });
  return {child, log: () => text};
}

async function waitReady(rpc: string, running: {child: ChildProcess; log: () => string}) {
  const deadline = Date.now() + 180_000;
  while (Date.now() < deadline) {
    if (running.child.exitCode !== null) throw new Error(`anvil exited ${running.child.exitCode}: ${running.log()}`);
    try {
      const response = await fetch(rpc, {
        method: "POST", headers: {"content-type": "application/json"},
        body: JSON.stringify({jsonrpc: "2.0", id: 1, method: "eth_chainId", params: []}),
      });
      if (response.ok) {
        const body = await response.json() as {result?: string};
        if (body.result) return body.result;
      }
    } catch { /* anvil is still binding the port */ }
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  throw new Error(`anvil did not start: ${running.log()}`);
}

async function stop(running: {child: ChildProcess}) {
  if (running.child.exitCode !== null) return;
  running.child.kill("SIGTERM");
  const deadline = Date.now() + 5_000;
  while (running.child.exitCode === null && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  if (running.child.exitCode === null) running.child.kill("SIGKILL");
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
  const contract = await factory.deploy(...args);
  await contract.waitForDeployment();
  return contract;
}

async function send(contract: Contract, signer: Wallet, method: string, args: unknown[], value = 0n) {
  const call = (contract.connect(signer) as Contract).getFunction(method);
  try {
    await call.staticCall(...args, {value});
  } catch (error) {
    throw new Error(`${method} simulation failed: ${error instanceof Error ? error.message : String(error)}`);
  }
  const tx = await call.send(...args, {value});
  const receipt = await tx.wait();
  if (!receipt || receipt.status !== 1) throw new Error(`${method} failed`);
  return receipt;
}

async function tapedOut(cpu: Contract) {
  let count = 0;
  for (let id = 1; id < 20; id++) {
    try {
      await cpu.ownerOf(id);
      count++;
    } catch {
      break;
    }
  }
  return count;
}

async function post(url: string, body: unknown) {
  const response = await fetch(url, {
    method: "POST", headers: {"content-type": "application/json"}, body: JSON.stringify(body),
  });
  return {status: response.status, body: await response.json() as Record<string, unknown>};
}

async function get(url: string) {
  const response = await fetch(url);
  return {status: response.status, body: await response.json() as Record<string, unknown>};
}
