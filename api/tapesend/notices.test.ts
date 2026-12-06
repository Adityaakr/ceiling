import assert from "node:assert/strict";
import {execFile} from "node:child_process";
import {mkdtemp, readFile, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {promisify} from "node:util";
import {fileURLToPath} from "node:url";
import {test} from "node:test";
import {Interface, getAddress, id, solidityPacked} from "ethers";
import {noticesChip, noticesXor} from "./chip.js";
import {FALLBACK_LABEL} from "./constants.js";
import {assertNoSecret, decideSend, planHash} from "./gate.js";
import {journalMode, readJournal, writeJournal} from "./journal.js";
import {boughtTopic, classifyKeeperLog, logPageSize, logPages, paymentTopic, settledTopic} from "./keeper.js";
import {buildNotice, readNotice} from "./message.js";
import {noticeRef} from "./ref.js";

const run = promisify(execFile);
const vault = "0x1111111111111111111111111111111111111111";
const payee = "0x2222222222222222222222222222222222222222";
const tx = "0x" + "ab".repeat(32);

test("a public notice round-trips through the vendored TapeSend decoder", () => {
  const built = buildNotice({
    type: "new-payee", vault, payee, amount: 5_000_000n, payId: 2n, txHash: tx,
  });
  assert.equal(built.subject, "New payee paid");
  assert.equal(Buffer.from(built.payload.subarray(0, 4)).toString("hex"), "54530200");
  const read = readNotice(built.payload);
  assert.equal(read.message.kind, "message");
  if (read.message.kind !== "message") return;
  assert.equal(read.message.subject, built.subject);
  assert.equal(read.message.body, built.body);
  assert.equal(read.ceiling?.type, "new-payee");
  assert.equal(read.ceiling?.payId, "2");
  assert.equal(read.ceiling?.vault, getAddress(vault));
});

test("notice references are ceiling domain hashes, not SCV1", () => {
  const ref = noticeRef("cover-bought", 9n);
  assert.equal(ref, noticeRef("cover-bought", 9n));
  assert.notEqual(ref, noticeRef("cover-bought", 10n));
  assert.match(ref, /^0x[0-9a-f]{64}$/);
  const packed = solidityPacked(["string", "string", "uint256"], ["ceiling/notice/v1", "cover-bought", 9n]);
  assert.equal(packed.toLowerCase().includes("53435631"), false);
});

test("the optional notices chip is a 4-NAND XOR", () => {
  const chip = noticesChip();
  assert.equal(chip.netlist.length / 7, 4);
  assert.deepEqual([noticesXor(0, 0), noticesXor(0, 1), noticesXor(1, 0), noticesXor(1, 1)], [0, 1, 1, 0]);
});

test("the send gate stays on dry-run until the fork or mainnet checks pass", () => {
  const hash = planHash({kind: "notice", ref: "0x" + "11".repeat(32)});
  const base = {rpcUrl: "https://rpc.xlayer.tech", chainId: 196n, fork: false, sendFlag: false, planHash: hash, mainnetEnv: false, forkEnv: false};
  assert.equal(decideSend(base).action, "dry-run");
  assert.equal(decideSend({...base, sendFlag: true}).action, "refuse");
  assert.equal(decideSend({...base, sendFlag: true, mainnetEnv: true, confirm: "0x" + "00".repeat(32)}).action, "refuse");
  assert.deepEqual(decideSend({...base, sendFlag: true, mainnetEnv: true, confirm: hash}), {action: "send", network: "mainnet"});
  const fork = {...base, rpcUrl: "http://127.0.0.1:18548", sendFlag: true, forkEnv: true, fork: true};
  assert.deepEqual(decideSend(fork), {action: "send", network: "fork"});
  assert.equal(decideSend({...fork, fork: false}).action, "refuse");
  assert.equal(decideSend({...fork, forkEnv: false}).action, "refuse");
});

test("printed plans cannot contain the deployer key", () => {
  const key = "0x" + "cd".repeat(32);
  assert.throws(() => assertNoSecret(`plan ${key}`, {CEILING_DEPLOYER_KEY: key}), /private key/);
  assert.doesNotThrow(() => assertNoSecret(JSON.stringify({hub: vault, payload: "0x54530200"}), {CEILING_DEPLOYER_KEY: key}));
});

test("the notice journal is mode 0600 and keeps one record per key", async () => {
  const dir = await mkdtemp(join(tmpdir(), "ceiling-notices-"));
  const path = join(dir, "outbox.json");
  try {
    await writeJournal(path, {v: 1, notices: {"new-payee:2": {
      key: "new-payee:2", type: "new-payee", id: "2", ref: noticeRef("new-payee", 2n),
      to: "0x" + "22".repeat(32), payloadHash: "0x" + "33".repeat(32), status: "sent", at: "2026-12-06T00:00:00.000Z",
    }}});
    assert.equal(await journalMode(path), 0o600);
    const again = await readJournal(path);
    assert.equal(again.notices["new-payee:2"]?.status, "sent");
    assert.equal(FALLBACK_LABEL.includes("TapeSend notices unavailable"), true);
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
});

test("keeper logs page at 100 blocks on mainnet and ignore approved payments", () => {
  assert.equal(logPageSize("https://rpc.xlayer.tech"), 100);
  assert.equal(logPageSize("http://127.0.0.1:8545"), 5000);
  assert.deepEqual(logPages(0, 250, 100), [
    {fromBlock: 0, toBlock: 99},
    {fromBlock: 100, toBlock: 199},
    {fromBlock: 200, toBlock: 250},
  ]);
  assert.equal(paymentTopic, id("Payment(uint256,address,uint256,bool,uint8,uint256,uint256)"));
  assert.equal(boughtTopic, id("Bought(uint256,address,bytes32,uint32,uint256)"));
  assert.equal(settledTopic, id("Settled(uint256,uint256)"));
  const payment = new Interface([
    "event Payment(uint256 indexed payId, address indexed payee, uint256 amount, bool approved, uint8 outcome, uint256 inputs, uint256 indexed chip)",
  ]);
  const paid = payment.encodeEventLog("Payment", [2n, payee, 5_000_000n, false, 1, 0n, 7n]);
  const hit = classifyKeeperLog({
    address: vault, topics: [...paid.topics], data: paid.data, transactionHash: tx,
  }, {});
  assert.equal(hit?.type, "new-payee");
  assert.equal(hit?.fields.payId, 2n);
  const approved = payment.encodeEventLog("Payment", [2n, payee, 5_000_000n, true, 1, 0n, 7n]);
  assert.equal(classifyKeeperLog({address: vault, topics: [...approved.topics], data: approved.data, transactionHash: tx}, {}), null);
  const refused = payment.encodeEventLog("Payment", [2n, payee, 5_000_000n, false, 0, 0n, 7n]);
  assert.equal(classifyKeeperLog({address: vault, topics: [...refused.topics], data: refused.data, transactionHash: tx}, {}), null);
});

test("the app build embeds outbox reads and the vendored decoder", async () => {
  const dir = await mkdtemp(join(tmpdir(), "ceiling-app-"));
  const config = join(dir, "deployment.json");
  const output = join(dir, "app.html");
  const address = (byte: number) => `0x${byte.toString(16).padStart(40, "0")}`;
  try {
    await writeFile(config, JSON.stringify({
      chainId: 196,
      token: address(1), processor: address(2), factory: address(3), registry: address(4),
      cover: address(5), claims: address(6), pool: address(7),
      notices: {mode: "tapesend"},
    }));
    await run(process.execPath, ["app/build.mjs", config, output], {
      cwd: fileURLToPath(new URL("../..", import.meta.url)),
    });
    const html = await readFile(output, "utf8");
    assert.match(html, /Load notices/);
    assert.match(html, new RegExp(id("outboxPage(address,uint256,uint256)").slice(0, 10)));
    assert.match(html, /ceilingTapeSend/);
    assert.match(html, /0xe61A9C7213a6Aa616C246a2B569e555B417b25ee/i);
    assert.doesNotMatch(html, /CEILING_DEPLOYER_KEY/);
    assert.ok(html.length < 400_000, `decoder bundle grew to ${html.length} bytes`);
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
});
