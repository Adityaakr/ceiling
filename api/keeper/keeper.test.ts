import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";
import { Wallet, ZeroAddress, keccak256 } from "ethers";
import { encode, eventTopic, fragments, selector, topic } from "./abi.js";
import { evidenceHash, flag, flaggerAccount } from "./flag.js";
import { assertConfirm, planHash, rememberSecret, resolveMode, scrub, type Call } from "./gate.js";
import { reviewerAccount } from "./review.js";
import { goplusUrl, writeGoplusEvidence } from "./goplus.js";
import { isExpirable } from "./expire.js";
import { paymentNotice, readWatchState, writeWatchState } from "./watch.js";

const root = fileURLToPath(new URL("../..", import.meta.url));
const window = 7n * 24n * 60n * 60n;
const call: Call = {to: ZeroAddress, data: "0x1234", label: "flag"};

test("evidence hash is keccak256 of the raw file bytes", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ceiling-evidence-"));
  const file = join(dir, "note.bin");
  const bytes = Buffer.from([0, 1, 255, 10, 13]);
  writeFileSync(file, bytes);
  assert.equal(await evidenceHash(file), keccak256(bytes));
});

test("dry-run hash covers the exact calls and ignores the key", () => {
  const from = "0x14dC79964da2C08b23698B3D3cc7Ca32193d9955";
  const first = planHash(196n, from, [call]);
  assert.equal(planHash(196n, from, [call]), first);
  assert.notEqual(planHash(196n, from, [{...call, data: "0x1235"}]), first);
  assert.notEqual(planHash(1n, from, [call]), first);
  assert.match(first, /^0x[0-9a-f]{64}$/);
});

test("send mode stays dry-run until --send, and mainnet needs every gate", () => {
  const fork = "http://127.0.0.1:18548";
  const mainnet = "https://rpc.xlayer.tech";
  const confirm = `0x${"ab".repeat(32)}`;
  assert.equal(resolveMode({send: false, rpc: fork}, {CEILING_FORK_SEND: "1"}), "dry-run");
  assert.equal(resolveMode({send: false, rpc: mainnet}, {CEILING_MAINNET_SEND: "1"}), "dry-run");
  assert.equal(resolveMode({send: true, rpc: fork}, {CEILING_FORK_SEND: "1"}), "fork");
  assert.equal(resolveMode({send: true, confirm, rpc: mainnet}, {CEILING_MAINNET_SEND: "1"}), "mainnet");
  assert.throws(() => resolveMode({send: true, rpc: fork}, {}), /CEILING_FORK_SEND/);
  assert.throws(() => resolveMode({send: true, rpc: mainnet}, {CEILING_FORK_SEND: "1"}), /loopback/);
  assert.throws(() => resolveMode({send: true, rpc: mainnet}, {CEILING_MAINNET_SEND: "1"}), /--confirm/);
  assert.throws(() => resolveMode({send: true, rpc: fork}, {CEILING_MAINNET_SEND: "1", CEILING_FORK_SEND: "1"}), /only one/);
  assert.throws(() => resolveMode({send: true, confirm: "0x1234", rpc: mainnet}, {CEILING_MAINNET_SEND: "1"}), /32-byte/);
  assert.throws(() => assertConfirm(`0x${"cd".repeat(32)}`, confirm), /does not match/);
  assertConfirm(confirm.toUpperCase(), confirm);
});

test("expire selection uses end + claim window and remaining cover", () => {
  const end = 1_700_000_000n;
  assert.equal(isExpirable({end, remaining: 1n}, end + window - 1n, window), false);
  assert.equal(isExpirable({end, remaining: 1n}, end + window, window), true);
  assert.equal(isExpirable({end, remaining: 0n}, end + window, window), false);
  assert.equal(isExpirable({end: 0n, remaining: 5n}, end + window, window), false);
});

test("flag rejects a zero source before any network call", async () => {
  await assert.rejects(() => flag(ZeroAddress, 0, "missing"), /source/);
  await assert.rejects(() => flag(ZeroAddress, 4, "missing"), /source/);
});

test("hardened selectors and event topics match the desk", () => {
  assert.equal(selector("review(uint256,bool)"), "0x150ad280");
  assert.equal(selector("withdrawReward()"), "0xc885bc58");
  assert.equal(selector("pausePayouts()"), "0x5ce95030");
  assert.equal(selector("proposeFlagger(address,bool)"), "0x015dc507");
  assert.equal(selector("executeFlagger(address)"), "0xefdefcc4");
  assert.equal(selector("file(uint256,uint256,uint8,bytes32)"), "0xf1ec9bdf");
  assert.equal(topic("Filed(uint256,uint256,uint256,bytes32)"),
    "0x75090862ade8959eb57469f3ec51000530eaa2a472f83ecc299a2e6262a7267d");
  assert.equal(topic("Reviewed(uint256,address,bool)"),
    "0x34b252470d160e3b25833130be5ac30198d5bf4dbe3109b7c1096434d8e8550b");
  assert.equal(topic("RewardPaid(address,uint256)"),
    "0xe2403640ba68fed3a2f88b7557551d1993f84b99bb10ff833f0cf8db0c5e0486");
  assert.equal(topic("PayoutsHalted(address)"),
    "0xd7a221850d305b988b425d5c0850b218ba81e4089bb817b112712a35851e3f50");
  assert.equal(topic("FlaggerProposed(address,bool,uint64)"),
    "0xc89b1bb73477b70484b687f96280e2b1a4f726c560da755c261dedc40905d3f6");
  assert.equal(topic("FlaggerUpdated(address,bool)"),
    "0x4b81945594bb71dd638e5b6f006ede622f8a20e9f08eac5c93137e6026a5e3c7");
  assert.equal(eventTopic("Filed"), topic("Filed(uint256,uint256,uint256,bytes32)"));
  assert.equal(eventTopic("Payment"), topic("Payment(uint256,address,uint256,bool,uint8,uint256,uint256)"));
  assert.equal(eventTopic("VaultCreated"), topic("VaultCreated(address,address,address,uint256)"));
  assert.equal(encode("review", [1n, true]).slice(0, 10), "0x150ad280");
  assert.equal(encode("withdrawReward").slice(0, 10), "0xc885bc58");
  assert.equal(encode("pausePayouts").slice(0, 10), "0x5ce95030");
  assert.equal(fragments.filed.includes("bytes32 sealedRef"), true);
  assert.equal(flaggerAccount(2).addressEnv, "CEILING_FLAGGER_2");
  assert.equal(reviewerAccount("c").addressEnv, "CEILING_REVIEWER_C");
  assert.throws(() => reviewerAccount("d"), /reviewer/);
});

test("output scrubber removes a private key and its bare hex", () => {
  const key = `0x${randomBytes(32).toString("hex")}`;
  rememberSecret(key);
  const text = `wallet ${key} body ${key.slice(2)} tail`;
  const cleaned = scrub(text);
  assert.equal(cleaned.includes(key), false);
  assert.equal(cleaned.includes(key.slice(2)), false);
  assert.equal(cleaned, "wallet [redacted] body [redacted] tail");
});

test("GoPlus writes the raw response and survives a network failure", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ceiling-goplus-"));
  const body = Buffer.from('{"code":1,"message":"ok","result":{"phishing_activities":"1"}}');
  const payee = "0x779Ded0c9e1022225f8E0630b35a9b54bE713736";
  assert.equal(goplusUrl(payee, 196),
    "https://api.gopluslabs.io/api/v1/address_security/0x779ded0c9e1022225f8e0630b35a9b54be713736?chain_id=196");
  const saved = await writeGoplusEvidence(payee, dir, 196, (async () => new Response(body, {status: 200})) as typeof fetch);
  assert.equal(saved.ok, true);
  if (saved.ok) assert.deepEqual(readFileSync(saved.file), body);
  const refused = await writeGoplusEvidence(payee, dir, 196, (async () => new Response("no", {status: 503})) as typeof fetch);
  assert.deepEqual(refused, {ok: false, error: "HTTP 503"});
  const failed = await writeGoplusEvidence(payee, dir, 196, (async () => {
    throw new Error("network down");
  }) as typeof fetch);
  assert.deepEqual(failed, {ok: false, error: "network down"});
});

test("watcher keeps unapproved payments and drops approved ones", () => {
  const meta = {blockNumber: 10, transactionHash: `0x${"11".repeat(32)}`};
  const paid = paymentNotice(ZeroAddress, {
    payId: 3n, payee: "0xa0Ee7A142d267C1f36714E4a8F75612F20a79720", amount: 5_000_000n, approved: false, outcome: 1,
  }, meta);
  assert.equal(paid?.type, "unapproved-payment");
  assert.equal(paid?.outcome, "Paid");
  assert.equal(paid?.cents, "500");
  assert.equal(paymentNotice(ZeroAddress, {
    payId: 1n, payee: ZeroAddress, amount: 1n, approved: true, outcome: 1,
  }, meta), undefined);
});

test("watch state stores only the next block", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ceiling-state-"));
  const file = join(dir, "watch.json");
  await writeWatchState(file, 77763196);
  assert.equal(await readWatchState(file), 77763196);
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), {nextBlock: 77763196});
  await assert.rejects(() => writeWatchState("relative.json", 1), /absolute/);
  await assert.rejects(() => writeWatchState(join(dir, ".env"), 1), /env file/);
});

test("flag script output does not contain the flagger key", () => {
  const key = `0x${randomBytes(32).toString("hex")}`;
  const address = new Wallet(key).address;
  const dir = mkdtempSync(join(tmpdir(), "ceiling-flag-"));
  const evidence = join(dir, "evidence.bin");
  writeFileSync(evidence, Buffer.from("staged"));
  const result = spawnSync(process.execPath, [
    join(root, "node_modules/tsx/dist/cli.mjs"),
    "api/keeper/flag.ts", address, "1", evidence, "--send",
  ], {
    cwd: root,
    encoding: "utf8",
    env: {
      ...process.env,
      CEILING_FLAGGER_KEY: key,
      CEILING_FLAGGER: address,
      CEILING_FLAGS: address,
      CEILING_FORK_SEND: "1",
      CEILING_MAINNET_SEND: "",
      XLAYER_RPC_URL: "http://127.0.0.1:1",
    },
  });
  const blob = `${result.stdout}\n${result.stderr}`;
  assert.notEqual(result.status, 0);
  assert.equal(blob.includes(key), false);
  assert.equal(blob.includes(key.slice(2)), false);
  assert.match(blob, /ECONNREFUSED|connect|fetch|network|request/i);
});
