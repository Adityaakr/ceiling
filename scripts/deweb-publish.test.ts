import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { Interface, Transaction, Wallet, getAddress, getBytes, keccak256 } from "ethers";
import {
  CHUNK_MAX, CONTENT_TYPE, EXPECTED_IMPL, FILE_MAX, FILE_PATH, SELECTORS, XLAYER,
  assertPublicRpcIsHttps, chunkFile, confirmHash, decideSend, fileHashes, gatewayUrls,
  networkMode, parseArgs, planSteps, publishIntent, sameBytes, type NetworkMode,
} from "./deweb.js";
import { mergeDeployment, run } from "./deweb-publish.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const PROCESSOR = getAddress("0x0565ea48ca41ae559d8d491dbb0a9ec945db551b");
const CONTAINER = getAddress("0x1111111111111111111111111111111111111111");
const OPEN_FEE = 80_000_000_000_000_000n;
const CONFIRM = `0x${"ab".repeat(32)}`;

function intentFor(bytes: Uint8Array, holder: string, mode: NetworkMode, rpc: string, chainId = 196) {
  const hashes = fileHashes(bytes);
  return publishIntent({
    mode, rpc, chainId,
    processor: PROCESSOR, processorIndex: 4n, circuitId: 7n, container: CONTAINER, holder,
    sha256: hashes.sha256, keccak256: hashes.keccak256, byteLength: bytes.length, months: 120n,
    openFee: OPEN_FEE, monthlyFee: 0n,
  });
}
const iface = new Interface([
  "function cpuCount() view returns (uint256)",
  "function cpuAt(uint256) view returns (address)",
  "function ownerOf(uint256) view returns (address)",
  "function accountOf(address,uint256) view returns (address)",
  "function isOpened(address,uint256) view returns (bool)",
  "function open(address,uint256) payable returns (address)",
  "function FEE() view returns (uint256)",
  "function CHUNK_MAX() view returns (uint256)",
  "function fileInfo(address,string) view returns (uint32,string,bytes32,uint40,uint256)",
  "function readRange(address,string,uint256,uint256) view returns (bytes)",
  "function fallbackPath(address) view returns (string)",
  "function putFile(address,string,string,bytes32,bytes)",
  "function appendChunk(address,string,uint256,bytes)",
  "function setFallback(address,string)",
  "function monthlyFee() view returns (uint256)",
  "function isLive(string,address) view returns (bool)",
  "function isContainerLive(address) view returns (bool)",
  "function containerPaidUntil(address) view returns (uint40)",
  "function bind(string,address,uint256) payable",
]);

type State = {
  opened: boolean;
  stored: Uint8Array;
  declaredSha: string;
  chunkCount: number;
  fallback: string;
  live: boolean;
};

function freshState(): State {
  return { opened: false, stored: new Uint8Array(), declaredSha: `0x${"00".repeat(32)}`, chunkCount: 0, fallback: "", live: false };
}

function startMock(holder: string, state = freshState()) {
  const calls: string[] = [];
  const unexpected: string[] = [];
  const sent: { name: string; value: bigint; to: string }[] = [];
  const receipts = new Map<string, Record<string, unknown>>();
  const zero = `0x${"00".repeat(32)}`;
  const block = {
    number: "0x1", hash: `0x${"ab".repeat(32)}`, parentHash: zero, sha3Uncles: zero,
    stateRoot: zero, transactionsRoot: zero, receiptsRoot: zero, mixHash: zero,
    timestamp: "0x65000000", gasLimit: "0xc845880", gasUsed: "0x0", miner: holder,
    extraData: "0x", nonce: "0x0000000000000000", logsBloom: `0x${"00".repeat(256)}`,
    difficulty: "0x0", totalDifficulty: "0x0", size: "0x100", transactions: [], uncles: [],
  };
  const fail = (message: string) => ({ error: { code: 3, message } });
  const answer = (to: string, data: string) => {
    const parsed = iface.parseTransaction({ data });
    if (!parsed) return fail("could not parse call");
    calls.push(parsed.name);
    const target = getAddress(to);
    if (parsed.name === "cpuCount") return iface.encodeFunctionResult("cpuCount", [8n]);
    if (parsed.name === "cpuAt") {
      const index = parsed.args[0] as bigint;
      return iface.encodeFunctionResult("cpuAt", [index === 4n ? PROCESSOR : Wallet.createRandom().address]);
    }
    if (parsed.name === "ownerOf") {
      if (target !== PROCESSOR) return fail("ownerOf on the wrong contract");
      return iface.encodeFunctionResult("ownerOf", [holder]);
    }
    if (parsed.name === "accountOf") return iface.encodeFunctionResult("accountOf", [CONTAINER]);
    if (parsed.name === "isOpened") return iface.encodeFunctionResult("isOpened", [state.opened]);
    if (parsed.name === "FEE") return iface.encodeFunctionResult("FEE", [OPEN_FEE]);
    if (parsed.name === "CHUNK_MAX") return iface.encodeFunctionResult("CHUNK_MAX", [BigInt(CHUNK_MAX)]);
    if (parsed.name === "open") {
      if (state.opened) return fail("execution reverted: already opened");
      return iface.encodeFunctionResult("open", [CONTAINER]);
    }
    if (parsed.name === "fileInfo") {
      return iface.encodeFunctionResult("fileInfo", [
        state.stored.length, state.chunkCount ? CONTENT_TYPE : "", state.declaredSha, 0, state.chunkCount,
      ]);
    }
    if (parsed.name === "readRange") {
      const offset = Number(parsed.args[2]);
      const length = Number(parsed.args[3]);
      return iface.encodeFunctionResult("readRange", [state.stored.subarray(offset, offset + length)]);
    }
    if (parsed.name === "fallbackPath") return iface.encodeFunctionResult("fallbackPath", [state.fallback]);
    if (parsed.name === "monthlyFee") return iface.encodeFunctionResult("monthlyFee", [0n]);
    if (parsed.name === "isLive" || parsed.name === "isContainerLive") {
      return iface.encodeFunctionResult(parsed.name, [state.live]);
    }
    if (parsed.name === "containerPaidUntil") return iface.encodeFunctionResult("containerPaidUntil", [0]);
    if (!state.opened && ["putFile", "appendChunk", "setFallback", "bind"].includes(parsed.name)) {
      return fail("execution reverted: container not opened");
    }
    if (parsed.name === "putFile" || parsed.name === "appendChunk" || parsed.name === "setFallback" || parsed.name === "bind") {
      return iface.encodeFunctionResult(parsed.name, []);
    }
    return fail(`unexpected call ${parsed.name}`);
  };
  const apply = (tx: Transaction) => {
    const parsed = iface.parseTransaction({ data: tx.data });
    if (!parsed) throw new Error("could not parse signed call");
    if (parsed.name === "open") state.opened = true;
    if (parsed.name === "putFile") {
      state.stored = Uint8Array.from(getBytes(parsed.args[4] as string));
      state.declaredSha = String(parsed.args[3]).toLowerCase();
      state.chunkCount = 1;
    }
    if (parsed.name === "appendChunk") {
      const index = Number(parsed.args[2]);
      if (index !== state.chunkCount) throw new Error(`append index ${index} but count is ${state.chunkCount}`);
      const chunk = getBytes(parsed.args[3] as string);
      const next = new Uint8Array(state.stored.length + chunk.length);
      next.set(state.stored);
      next.set(chunk, state.stored.length);
      state.stored = next;
      state.chunkCount += 1;
    }
    if (parsed.name === "setFallback") state.fallback = String(parsed.args[1]);
    if (parsed.name === "bind") state.live = true;
    sent.push({ name: parsed.name, value: tx.value, to: getAddress(tx.to ?? "") });
  };
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", chunk => chunks.push(chunk));
    req.on("end", () => {
      const body = JSON.parse(Buffer.concat(chunks).toString()) as { id?: number; method: string; params?: unknown[] };
      const reply = (result?: unknown, error?: unknown) => {
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ jsonrpc: "2.0", id: body.id ?? null, ...(error ? { error } : { result }) }));
      };
      const method = body.method;
      const params = body.params ?? [];
      if (method === "eth_chainId") return reply("0xc4");
      if (method === "net_version") return reply("196");
      if (method === "eth_gasPrice" || method === "eth_maxPriorityFeePerGas") return reply("0x1312d01");
      if (method === "eth_getBalance") return reply(`0x${(10n ** 18n).toString(16)}`);
      if (method === "eth_blockNumber") return reply("0x5");
      if (method === "eth_getBlockByNumber") return reply(block);
      if (method === "eth_getTransactionCount") return reply(`0x${sent.length.toString(16)}`);
      if (method === "anvil_nodeInfo") return reply({ forkConfig: { forkBlockNumber: 77800850 } });
      if (method === "eth_getStorageAt") {
        const target = getAddress(String(params[0]));
        const impl = target === getAddress(XLAYER.sites) ? EXPECTED_IMPL.sites : EXPECTED_IMPL.binding;
        return reply(`0x${impl.replace(/^0x/, "").padStart(64, "0")}`);
      }
      if (method === "eth_call" || method === "eth_estimateGas") {
        const tx = params[0] as { to: string; data: string };
        const encoded = answer(tx.to, tx.data);
        if (typeof encoded !== "string") return reply(undefined, encoded.error);
        if (method === "eth_estimateGas") return reply("0x30000");
        return reply(encoded);
      }
      if (method === "eth_sendRawTransaction") {
        const raw = String(params[0]);
        const tx = Transaction.from(raw);
        const hash = keccak256(raw);
        apply(tx);
        receipts.set(hash, {
          transactionHash: hash, status: "0x1", gasUsed: "0x28000", blockNumber: "0x6",
          gasPrice: "0x1312d01", effectiveGasPrice: "0x1312d01",
          blockHash: block.hash, cumulativeGasUsed: "0x28000", logs: [], logsBloom: block.logsBloom,
          contractAddress: null, to: tx.to, from: tx.from, transactionIndex: "0x0", type: "0x0",
        });
        return reply(hash);
      }
      if (method === "eth_getTransactionReceipt") return reply(receipts.get(String(params[0])) ?? null);
      if (method === "eth_getTransactionByHash") return reply(null);
      unexpected.push(method);
      return reply(undefined, { code: -32601, message: method });
    });
  });
  return new Promise<{ url: string; calls: string[]; unexpected: string[]; sent: typeof sent; close: () => Promise<void> }>(resolve => {
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as AddressInfo;
      resolve({
        url: `http://127.0.0.1:${port}`, calls, unexpected, sent,
        close: () => new Promise(done => server.close(() => done())),
      });
    });
  });
}

test("names, chunks, selectors and the send gate", () => {
  assert.equal(SELECTORS.fee, "0xc57981b5");
  assert.equal(SELECTORS.open, "0x0a0e5c9d");
  assert.equal(SELECTORS.putFile, "0xfab2ed82");
  assert.equal(SELECTORS.appendChunk, "0xe2b51347");
  assert.equal(SELECTORS.setFallback, "0x4dc21ad0");
  assert.equal(SELECTORS.bind, "0x69e292ce");
  assert.equal(SELECTORS.fileInfo, "0x6c609107");
  assert.equal(SELECTORS.readRange, "0x15a4cae2");
  const urls = gatewayUrls(6n, 272n);
  assert.equal(urls.name, "6.2.272.tape");
  assert.equal(urls.gatewayUrl, "https://6-2-272.tapekit.org/");
  assert.equal(urls.statusUrl, "https://6-2-272.tapekit.org/.tape/status");
  assert.equal(urls.serverFileUrl, "https://6-2-272-open.tapekit.org/index.html");
  assert.equal(urls.tapeUrl, "tape://6.2.272.tape/");
  assert.equal(chunkFile(new Uint8Array(CHUNK_MAX)).length, 1);
  assert.equal(chunkFile(new Uint8Array(CHUNK_MAX + 1)).length, 2);
  assert.throws(() => chunkFile(new Uint8Array()), /empty/);
  assert.throws(() => chunkFile(new Uint8Array(FILE_MAX + 1)), /8/);
  const bytes = Uint8Array.from([1, 2, 3]);
  const hashes = fileHashes(bytes);
  assert.equal(hashes.sha256.length, 66);
  assert.equal(hashes.keccak256.length, 66);
  assert.equal(decideSend(parseArgs(["app.html"]), {}, "https://rpc.xlayer.tech").mode, "dry-run");
  assert.equal(decideSend(parseArgs(["app.html"]), { CEILING_MAINNET_SEND: "1" }, "https://rpc.xlayer.tech").mode, "dry-run");
  assert.throws(() => decideSend(parseArgs(["app.html", "--send"]), {}, "https://rpc.xlayer.tech"), /--confirm/);
  assert.throws(() => decideSend(parseArgs(["app.html", "--confirm", CONFIRM]), {}, "https://rpc.xlayer.tech"), /--send/);
  assert.throws(() => decideSend(
    parseArgs(["app.html", "--send", "--confirm", CONFIRM]),
    {}, "https://rpc.xlayer.tech"), /CEILING_MAINNET_SEND/);
  assert.equal(decideSend(
    parseArgs(["app.html", "--send", "--confirm", CONFIRM]),
    { CEILING_MAINNET_SEND: "1" }, "https://rpc.xlayer.tech").mode, "mainnet");
  assert.throws(() => decideSend(
    parseArgs(["app.html", "--send", "--confirm", CONFIRM]),
    { CEILING_MAINNET_SEND: "1" }, "http://rpc.xlayer.tech"), /https/);
  assert.throws(() => decideSend(
    parseArgs(["app.html", "--send", "--confirm", CONFIRM]),
    { CEILING_MAINNET_SEND: "1" }, "http://localhost:8545"), /https/);
  assert.throws(() => decideSend(
    parseArgs(["app.html", "--send", "--confirm", CONFIRM]),
    { CEILING_MAINNET_SEND: "1" }, "http://[::1]:8545"), /https/);
  assert.equal(decideSend(
    parseArgs(["app.html", "--send", "--confirm", CONFIRM]),
    { CEILING_FORK_SEND: "1" }, "http://127.0.0.1:18547").mode, "fork");
  assert.throws(() => decideSend(
    parseArgs(["app.html", "--send", "--confirm", CONFIRM]),
    { CEILING_FORK_SEND: "1", CEILING_MAINNET_SEND: "1" }, "http://127.0.0.1:9"), /CEILING_MAINNET_SEND/);
  assert.equal(networkMode("http://127.0.0.1:18547", 196), "fork");
  assert.equal(networkMode("https://rpc.xlayer.tech", 196), "mainnet");
  assert.equal(networkMode("https://testrpc.xlayer.tech", 195), "testnet");
  assert.doesNotThrow(() => assertPublicRpcIsHttps("https://rpc.xlayer.tech"));
  assert.doesNotThrow(() => assertPublicRpcIsHttps("http://127.0.0.1:18547"));
  const sample = Uint8Array.from([1, 2, 3]);
  const forkHash = confirmHash(intentFor(sample, PROCESSOR, "fork", "http://127.0.0.1:18547"));
  const mainnetHash = confirmHash(intentFor(sample, PROCESSOR, "mainnet", "https://rpc.xlayer.tech"));
  const sameHostWithKey = confirmHash(intentFor(sample, PROCESSOR, "mainnet", "https://rpc.xlayer.tech/?token=secret"));
  const otherPort = confirmHash(intentFor(sample, PROCESSOR, "fork", "http://127.0.0.1:18548"));
  const testnetHash = confirmHash(intentFor(sample, PROCESSOR, "testnet", "https://testrpc.xlayer.tech", 195));
  const forkOnPublicHost = confirmHash(intentFor(sample, PROCESSOR, "fork", "https://rpc.xlayer.tech"));
  assert.notEqual(forkHash, mainnetHash);
  assert.notEqual(forkHash, otherPort);
  assert.notEqual(mainnetHash, testnetHash);
  assert.notEqual(forkOnPublicHost, mainnetHash);
  assert.equal(sameHostWithKey, mainnetHash);
  const steps = planSteps({
    bytes: new Uint8Array(CHUNK_MAX + 1), processor: PROCESSOR, circuitId: 7n, container: CONTAINER,
    opened: true, openFee: OPEN_FEE, monthlyFee: 0n, months: 12n, name: "7.2.4.tape",
    fallback: FILE_PATH, nameLive: true, containerLive: false, resumeAt: 1,
  });
  assert.deepEqual(steps.map(step => step.method), ["appendChunk"]);
  assert.equal(steps[0].expectIndex, "1");
  const again = planSteps({
    bytes: Uint8Array.from([9]), processor: PROCESSOR, circuitId: 7n, container: CONTAINER,
    opened: false, openFee: OPEN_FEE, monthlyFee: 0n, months: 12n, name: "7.2.4.tape",
    fallback: "", nameLive: false, containerLive: true, resumeAt: 0,
  });
  assert.deepEqual(again.map(step => step.method), ["open", "putFile", "setFallback"]);
  assert.equal(again[0].value, OPEN_FEE);
  assert.ok(sameBytes(again[1].args[4] as Uint8Array, Uint8Array.from([9])));
});

test("dry-run uses the DeWEB ABI and prints a confirm hash without sending", async () => {
  const wallet = Wallet.createRandom();
  const mock = await startMock(wallet.address);
  const dir = await mkdtemp(join(tmpdir(), "ceiling-deweb-"));
  const file = join(dir, "app.html");
  const bytes = Buffer.from("<!doctype html><p>ceiling</p>");
  await writeFile(file, bytes);
  const deployment = join(dir, "xlayer-mainnet.json");
  let out = "";
  let err = "";
  try {
    const code = await run({
      argv: [file],
      env: {
        XLAYER_RPC_URL: mock.url, CEILING_PROCESSOR: PROCESSOR, CEILING_CIRCUIT_ID: "7",
        CEILING_DEPLOYER_KEY: wallet.privateKey, CEILING_DEWEB_DEPLOYMENT: deployment,
      },
      stdout: line => { out += line; }, stderr: line => { err += line; },
    });
    const report = JSON.parse(out) as { mode: string; network: string; confirm: string; steps: { method: string; staticCall: string }[]; protocolWei: string; sha256: string };
    assert.equal(code, 0);
    assert.equal(report.mode, "dry-run");
    assert.equal(report.network, "fork");
    assert.equal(report.protocolWei, OPEN_FEE.toString());
    assert.deepEqual(report.steps.map(step => [step.method, step.staticCall]), [
      ["open", "ok"], ["putFile", "revert"], ["setFallback", "revert"], ["bind", "revert"],
    ]);
    const hashes = fileHashes(bytes);
    assert.equal(report.sha256, hashes.sha256);
    assert.equal(report.confirm, confirmHash(intentFor(bytes, wallet.address, "fork", mock.url)));
    assert.equal(mock.sent.length, 0);
    assert.deepEqual(mock.unexpected, []);
    assert.ok(mock.calls.includes("open"));
    assert.ok(mock.calls.includes("putFile"));
    assert.ok(mock.calls.includes("FEE"));
    assert.equal(await readFile(deployment, "utf8").then(() => true, () => false), false);
    assert.equal(out.includes(wallet.privateKey), false);
    assert.equal(err.includes(wallet.privateKey), false);
    assert.equal(`${out}${err}`.includes(wallet.privateKey.slice(2)), false);
  } finally {
    await mock.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("a partial upload resumes at the next chunk", async () => {
  const wallet = Wallet.createRandom();
  const bytes = Buffer.alloc(CHUNK_MAX + 1, 0x61);
  const hashes = fileHashes(bytes);
  const state: State = {
    opened: true, stored: bytes.subarray(0, CHUNK_MAX), declaredSha: hashes.sha256,
    chunkCount: 1, fallback: FILE_PATH, live: true,
  };
  const mock = await startMock(wallet.address, state);
  const dir = await mkdtemp(join(tmpdir(), "ceiling-deweb-"));
  const file = join(dir, "app.html");
  await writeFile(file, bytes);
  let out = "";
  try {
    const code = await run({
      argv: [file],
      env: { XLAYER_RPC_URL: mock.url, CEILING_PROCESSOR: PROCESSOR, CEILING_CIRCUIT_ID: "7", CEILING_DEPLOYER: wallet.address },
      stdout: line => { out += line; }, stderr: () => {},
    });
    const report = JSON.parse(out) as { resumeAt: number; steps: { method: string; expectIndex: string | null; staticCall: string }[] };
    assert.equal(code, 0);
    assert.equal(report.resumeAt, 1);
    assert.deepEqual(report.steps.map(step => [step.method, step.expectIndex, step.staticCall]), [["appendChunk", "1", "ok"]]);
    assert.equal(mock.sent.length, 0);
  } finally {
    await mock.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("fork send is refused without the gate and replays against the mocked ABI when confirmed", async () => {
  const wallet = Wallet.createRandom();
  const mock = await startMock(wallet.address);
  const dir = await mkdtemp(join(tmpdir(), "ceiling-deweb-"));
  const file = join(dir, "app.html");
  const bytes = Buffer.from("<!doctype html><p>ceiling</p>");
  await writeFile(file, bytes);
  const deployment = join(dir, "should-not-exist.json");
  const stateFile = join(dir, "fork-state.json");
  const env = {
    XLAYER_RPC_URL: mock.url, CEILING_PROCESSOR: PROCESSOR, CEILING_CIRCUIT_ID: "7",
    CEILING_DEPLOYER_KEY: wallet.privateKey, CEILING_FORK_SEND: "1",
    CEILING_DEWEB_DEPLOYMENT: deployment, CEILING_DEWEB_STATE: stateFile,
  };
  let dry = "";
  try {
    await run({ argv: [file], env, stdout: line => { dry = line; }, stderr: () => {} });
    const confirm = (JSON.parse(dry) as { confirm: string }).confirm;
    await assert.rejects(run({
      argv: [file, "--send", "--confirm", `0x${"11".repeat(32)}`], env,
      stdout: () => {}, stderr: () => {},
    }), /does not match/);
    assert.equal(mock.sent.length, 0);
    let sent = "";
    const code = await run({
      argv: [file, "--send", "--confirm", confirm], env,
      stdout: line => { sent = line; }, stderr: () => {},
    });
    const report = JSON.parse(sent) as { readback: boolean; gateway: { poll: string }; wrote: string; sent: { method: string }[] };
    assert.equal(code, 0);
    assert.equal(report.readback, true);
    assert.equal(report.gateway.poll, "skipped");
    assert.equal(report.wrote, stateFile);
    assert.deepEqual(report.sent.map(step => step.method), ["open", "putFile", "setFallback", "bind"]);
    assert.equal(mock.sent[0].value, OPEN_FEE);
    assert.equal(mock.sent[0].to, getAddress(XLAYER.opener));
    assert.equal(mock.sent[1].to, getAddress(XLAYER.sites));
    assert.equal(mock.sent[3].to, getAddress(XLAYER.binding));
    assert.equal(mock.sent[3].value, 0n);
    assert.deepEqual(mock.unexpected, []);
    assert.equal(await readFile(deployment, "utf8").then(() => true, () => false), false);
    const journal = JSON.parse(await readFile(stateFile, "utf8")) as { deweb: { sha256: string; container: string } };
    assert.equal(journal.deweb.sha256, fileHashes(bytes).sha256);
    assert.equal(journal.deweb.container, CONTAINER);
    assert.equal(sent.includes(wallet.privateKey.slice(2)), false);
  } finally {
    await mock.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("a confirm hash from another mode or RPC is rejected", async () => {
  const wallet = Wallet.createRandom();
  const mock = await startMock(wallet.address);
  const other = await startMock(wallet.address);
  const dir = await mkdtemp(join(tmpdir(), "ceiling-deweb-"));
  const file = join(dir, "app.html");
  const bytes = Buffer.from("<!doctype html><p>ceiling</p>");
  await writeFile(file, bytes);
  const deployment = join(dir, "should-not-exist.json");
  const env = {
    XLAYER_RPC_URL: mock.url, CEILING_PROCESSOR: PROCESSOR, CEILING_CIRCUIT_ID: "7",
    CEILING_DEPLOYER_KEY: wallet.privateKey, CEILING_FORK_SEND: "1",
    CEILING_DEWEB_DEPLOYMENT: deployment,
  };
  let dry = "";
  try {
    await assert.rejects(run({
      argv: [file],
      env: { ...env, XLAYER_RPC_URL: "http://rpc.xlayer.tech", CEILING_FORK_SEND: undefined },
      stdout: () => {}, stderr: () => {},
    }), /https/);
    const code = await run({ argv: [file], env, stdout: line => { dry = line; }, stderr: () => {} });
    const report = JSON.parse(dry) as { mode: string; network: string; confirm: string };
    assert.equal(code, 0);
    assert.equal(report.mode, "dry-run");
    assert.equal(report.network, "fork");
    const forkHash = confirmHash(intentFor(bytes, wallet.address, "fork", mock.url));
    assert.equal(report.confirm, forkHash);
    const rejected = [
      confirmHash(intentFor(bytes, wallet.address, "mainnet", "https://rpc.xlayer.tech")),
      confirmHash(intentFor(bytes, wallet.address, "testnet", "https://testrpc.xlayer.tech", 195)),
      confirmHash(intentFor(bytes, wallet.address, "fork", other.url)),
    ];
    for (const confirm of rejected) {
      await assert.rejects(run({
        argv: [file, "--send", "--confirm", confirm], env,
        stdout: () => {}, stderr: () => {},
      }), /does not match/);
    }
    await assert.rejects(run({
      argv: [file, "--send", "--confirm", forkHash],
      env: { ...env, XLAYER_RPC_URL: other.url },
      stdout: () => {}, stderr: () => {},
    }), /does not match/);
    assert.equal(mock.sent.length, 0);
    assert.equal(other.sent.length, 0);
    assert.equal(await readFile(deployment, "utf8").then(() => true, () => false), false);
    assert.equal(dry.includes(wallet.privateKey.slice(2)), false);
  } finally {
    await mock.close();
    await other.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("--check polls the server-tier file for a SHA-256 match", async () => {
  const wallet = Wallet.createRandom();
  const mock = await startMock(wallet.address);
  const dir = await mkdtemp(join(tmpdir(), "ceiling-deweb-"));
  const file = join(dir, "app.html");
  const bytes = Buffer.from("<!doctype html><p>ceiling</p>");
  await writeFile(file, bytes);
  const sha = fileHashes(bytes).sha256;
  let out = "";
  try {
    const code = await run({
      argv: [file, "--check"],
      env: { XLAYER_RPC_URL: mock.url, CEILING_PROCESSOR: PROCESSOR, CEILING_CIRCUIT_ID: "7", CEILING_DEPLOYER: wallet.address },
      fetchImpl: async url => {
        const href = String(url);
        if (href.endsWith("/index.html")) {
          return new Response(bytes, { status: 200, headers: { "x-tape-sha256": sha, "x-tape-verified": "1", "x-tape-mode": "server" } });
        }
        if (href.includes("-open.")) return new Response("<p>These files were read by the gateway, on its server</p>");
        return new Response("<p>Service Worker bootstrap</p>");
      },
      stdout: line => { out = line; }, stderr: () => {},
    });
    const report = JSON.parse(out) as { gateway: { byteMatch: boolean; selfVerifyStatus: string; serverStatus: string } };
    assert.equal(code, 0);
    assert.equal(report.gateway.byteMatch, true);
    assert.equal(report.gateway.serverStatus, "server-explanation");
    assert.equal(report.gateway.selfVerifyStatus, "bootstrap");
    assert.equal(mock.sent.length, 0);
  } finally {
    await mock.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("deployment merge keeps other keys and refuses another chain", async () => {
  const dir = await mkdtemp(join(tmpdir(), "ceiling-deweb-"));
  const file = join(dir, "xlayer-mainnet.json");
  try {
    await mergeDeployment(file, { container: CONTAINER });
    const created = JSON.parse(await readFile(file, "utf8")) as { chainId: number; deweb: { container: string } };
    assert.equal(created.chainId, 196);
    assert.equal(created.deweb.container, CONTAINER);
    await writeFile(file, JSON.stringify({ chainId: 196, token: PROCESSOR, deweb: { old: true } }));
    await mergeDeployment(file, { container: CONTAINER, sha256: "0xabc" });
    const merged = JSON.parse(await readFile(file, "utf8")) as { token: string; deweb: { old?: boolean; sha256: string } };
    assert.equal(merged.token, PROCESSOR);
    assert.equal(merged.deweb.sha256, "0xabc");
    assert.equal(merged.deweb.old, undefined);
    await writeFile(file, JSON.stringify({ chainId: 56 }));
    await assert.rejects(mergeDeployment(file, { container: CONTAINER }), /another chain/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("the cli starts without sending", async () => {
  const child = spawn("node_modules/.bin/tsx", ["scripts/deweb-publish.ts"], { cwd: root });
  const code = await new Promise(resolve => child.on("exit", resolve));
  assert.equal(code, 1);
});
