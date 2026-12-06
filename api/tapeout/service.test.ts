import assert from "node:assert/strict";
import {test} from "node:test";
import {fileURLToPath} from "node:url";
import {getAddress, hexlify, keccak256} from "ethers";
import {compilePolicy, compilePricing} from "../../chips/index.js";
import {loadConfig} from "./config.js";
import {memoryJournal, type JournalStore} from "./journal.js";
import {redact} from "./redact.js";
import {
  createTapeoutService, templates, type TapeoutChain, type TapeoutDeps, type TapeoutRequest,
} from "./service.js";

const operator = getAddress("0x000000000000000000000000000000000000000a");
const prover = getAddress("0x000000000000000000000000000000000000000b");
const owner = getAddress("0x000000000000000000000000000000000000000c");
const other = getAddress("0x000000000000000000000000000000000000000d");
const processor = getAddress("0x000000000000000000000000000000000000000e");
const registry = getAddress("0x000000000000000000000000000000000000000f");
const usdt = getAddress("0x779Ded0c9e1022225f8E0630b35a9b54bE713736");
const vault = `0x${"ab".repeat(32)}`;
const feeWei = 1_300_000_000_000_000n;
const secret = `0x${"11".repeat(32)}`;

function tx(byte: string) {
  return `0x${byte.repeat(32)}`;
}

function harness(overrides: Partial<TapeoutDeps> = {}) {
  const calls = {tapeout: 0, transfer: 0, certify: 0, refund: 0, usdt0: 0, exact: 0, prepare: 0, submit: 0};
  let delay = 0;
  let failAfterNote = false;
  let certifyError = "";
  const lines: string[] = [];
  const chain: TapeoutChain = {
    async tapeoutFeeWei() {
      return feeWei;
    },
    async prepare(gates) {
      calls.prepare++;
      if (gates < 1) throw new Error("Operator cannot tape out an empty netlist");
      return feeWei;
    },
    async usdt0(hash, payer, amount) {
      calls.usdt0++;
      return {key: `usdt0:${hash.toLowerCase()}`, payer: getAddress(payer), txHash: hash, amount, scheme: "usdt0"};
    },
    async exact(payload, payer, amount) {
      calls.exact++;
      const body = payload as {payload: {authorization: {nonce: string}}};
      const nonce = body.payload.authorization.nonce.toLowerCase();
      return {key: `x402:${nonce}`, payer: getAddress(payer), txHash: tx("44"), amount, scheme: "exact"};
    },
    async tapeout(_netlist, note) {
      calls.tapeout++;
      const hash = tx("ab");
      await note(hash);
      if (delay) await new Promise(resolve => setTimeout(resolve, delay));
      if (failAfterNote) throw new Error(`tapeout reverted ${secret}`);
      return {circuitId: BigInt(calls.tapeout), tx: hash, spentWei: feeWei};
    },
    async transfer() {
      calls.transfer++;
      return tx("cd");
    },
    async certify(_id, _netlist, _params, submit) {
      calls.certify++;
      if (submit) calls.submit++;
      if (certifyError) throw new Error(certifyError);
      return {
        certId: tx("12"), certificateJson: "{\"format\":\"ceiling-cert/1\"}\n",
        signature: `0x${"13".repeat(65)}`, registerTx: submit ? tx("14") : undefined, valid: submit,
      };
    },
    async refund() {
      calls.refund++;
      return tx("ee");
    },
  };
  const journal = memoryJournal();
  const deps: TapeoutDeps = {
    chainId: 196n, localFork: true, forkSend: true, mainnetSend: false,
    operator, prover, processor, registry, vaultCodehash: vault, usdt,
    fee: 1_000_000n, maxGates: 2000, ownerDailyLimit: 5, dailySpendCapWei: 10n ** 18n,
    testHooks: true, now: () => new Date("2026-12-06T03:00:00Z"),
    log: event => lines.push(redact(JSON.stringify(event), [secret])),
    redact: text => redact(text, [secret]),
    journal, chain, ...overrides,
  };
  return {
    service: createTapeoutService(deps), calls, lines, journal,
    setDelay: (ms: number) => { delay = ms; },
    setFailAfterNote: () => { failAfterNote = true; },
    setCertifyError: (message: string) => { certifyError = message; },
  };
}

function request(hash: string, extra: TapeoutRequest = {}): TapeoutRequest {
  return {owner, template: "api-buyer", send: true, payment: {kind: "usdt0", txHash: hash}, ...extra};
}

const envBase = {
  CEILING_PROVER_KEY: secret,
  CEILING_TAPEOUT_JOURNAL: "/tmp/ceiling-tapeout-config.json",
  CEILING_PROCESSOR: processor,
  CEILING_REGISTRY: registry,
  CEILING_VAULT_CODEHASH: vault,
};

test("flat fee is one USDT in 6-decimal base units", () => {
  const config = loadConfig(envBase);
  assert.equal(config.fee, 1_000_000n);
  assert.throws(() => loadConfig({...envBase, CEILING_TAPEOUT_FEE: "1000000000000000000"}), /6 decimals/);
  assert.throws(() => loadConfig({
    ...envBase,
    CEILING_TAPEOUT_JOURNAL: fileURLToPath(new URL("./journal.json", import.meta.url)),
  }), /outside the worktree/);
});

test("redact removes a key in either case and with or without 0x", () => {
  const text = `key ${secret} bare ${secret.slice(2)} upper ${secret.toUpperCase()}`;
  const cleaned = redact(text, [secret]);
  assert.equal(cleaned.includes(secret.slice(2)), false);
  assert.equal(cleaned.includes("11".repeat(16)), false);
});

test("quote does not tape out, and a confirmed send tapes out once", async () => {
  const {service, calls} = harness();
  const quoted = await service.handle({owner, template: "api-buyer"});
  assert.equal(quoted.httpStatus, 402);
  assert.equal(quoted.body.fee, "1000000");
  assert.equal(quoted.body.decimals, 6);
  assert.equal(quoted.body.nIn, 54);
  assert.equal(quoted.body.nOut, 2);
  assert.equal(quoted.body.nState, 0);
  assert.equal(calls.tapeout, 0);
  assert.equal(calls.usdt0, 0);
  const done = await service.handle(request(tx("01")));
  assert.equal(done.httpStatus, 200);
  assert.equal(done.body.status, "registered");
  assert.equal(done.body.valid, true);
  assert.equal(calls.tapeout, 1);
  assert.equal(calls.transfer, 1);
  assert.equal(calls.certify, 1);
  const replay = await service.handle(request(tx("01")));
  assert.equal(replay.body.id, done.body.id);
  assert.equal((await service.get(String(done.body.id))).body.status, "registered");
  assert.equal((await service.get(tx("01"))).body.id, done.body.id);
  assert.equal(calls.tapeout, 1);
  assert.equal(calls.transfer, 1);
  assert.equal(calls.refund, 0);
});

test("api-buyer netlist is the compiled policy and replay of another chip conflicts", async () => {
  const seen: Uint8Array[] = [];
  let tapeouts = 0;
  const journal: JournalStore = memoryJournal();
  const chain: TapeoutChain = {
    async tapeoutFeeWei() { return feeWei; },
    async prepare() { return feeWei; },
    async usdt0(hash, payer, amount) {
      return {key: `usdt0:${hash.toLowerCase()}`, payer: getAddress(payer), txHash: hash, amount, scheme: "usdt0"};
    },
    async exact(payload, payer, amount) {
      const body = payload as {payload: {authorization: {nonce: string}}};
      return {
        key: `x402:${body.payload.authorization.nonce.toLowerCase()}`,
        payer: getAddress(payer), txHash: tx("44"), amount, scheme: "exact",
      };
    },
    async tapeout(netlist, note) {
      tapeouts++;
      seen.push(netlist);
      await note(tx("ab"));
      return {circuitId: BigInt(tapeouts), tx: tx("ab"), spentWei: feeWei};
    },
    async transfer() { return tx("cd"); },
    async certify(_id, _netlist, _params, submit) {
      return {
        certId: tx("12"), certificateJson: "{}\n", signature: "0x1234",
        registerTx: submit ? tx("14") : undefined, valid: submit,
      };
    },
    async refund() { return tx("ee"); },
  };
  const service = createTapeoutService({
    chainId: 196n, localFork: true, forkSend: true, mainnetSend: false,
    operator, prover, processor, registry, vaultCodehash: vault, usdt,
    fee: 1_000_000n, maxGates: 2000, ownerDailyLimit: 5, dailySpendCapWei: 10n ** 18n,
    testHooks: true, now: () => new Date("2026-12-06T03:00:00Z"),
    log: () => undefined, redact: text => text, journal, chain,
  });
  for (const params of Object.values(templates)) {
    const chip = compilePolicy(params);
    assert.equal(chip.nIn, 54);
    assert.equal(chip.nOut, 2);
    assert.ok(chip.netlist.length / 7 <= 2000);
  }
  const done = await service.handle(request(tx("21")));
  assert.equal(done.body.status, "registered");
  assert.equal(keccak256(seen[0]), keccak256(compilePolicy(templates["api-buyer"]).netlist));
  await assert.rejects(service.handle(request(tx("21"), {template: "shopper"})), /different tape-out/);
  assert.equal(tapeouts, 1);
  const signed = await service.handle(request(tx("22"), {register: false}));
  assert.equal(signed.body.status, "signed");
  assert.equal(signed.body.registerTx, undefined);
  const exact = await service.handle({
    owner, template: "social-tipper", send: true,
    payment: {kind: "x402", payload: {x402Version: 1, scheme: "exact", network: "eip155:196",
      payload: {authorization: {from: owner, to: operator, value: "1000000", nonce: tx("23")}}}},
  });
  assert.equal(exact.body.status, "registered");
  assert.equal(exact.body.scheme, "exact");
  assert.equal(tapeouts, 3);
});

test("rejects a non-policy shape before spending and refunds a fee already sent", async () => {
  const {service, calls} = harness();
  const pricing = hexlify(compilePricing().netlist);
  const rejected = await service.handle({
    owner, nIn: 22, nOut: 16, netlist: pricing, limits: templates["api-buyer"],
    send: true, payment: {kind: "usdt0", txHash: tx("31")},
  });
  assert.equal(rejected.httpStatus, 400);
  assert.equal(rejected.body.status, "refunded");
  assert.equal(calls.tapeout, 0);
  assert.equal(calls.refund, 1);
  const again = await service.handle({
    owner, nIn: 22, nOut: 16, netlist: pricing, limits: templates["api-buyer"],
    send: true, payment: {kind: "usdt0", txHash: tx("31")},
  });
  assert.equal(again.body.refundTx, rejected.body.refundTx);
  assert.equal(calls.refund, 1);
  const latch = compilePolicy(templates["api-buyer"]).netlist.slice();
  latch[0] = 1;
  await assert.rejects(service.handle({
    owner, netlist: hexlify(latch), limits: templates["api-buyer"],
  }), /nState must be 0/);
  assert.equal(calls.tapeout, 0);
});

test("mainnet send needs the env flag, --send, and the dry-run hash", async () => {
  const {service, calls} = harness({localFork: false, forkSend: false, mainnetSend: true});
  const quoted = await service.handle({owner, template: "api-buyer", payment: {kind: "usdt0", txHash: tx("41")}});
  assert.equal(quoted.httpStatus, 402);
  assert.equal(calls.usdt0, 0);
  await assert.rejects(service.handle(request(tx("41"))), /CEILING_MAINNET_SEND=1/);
  assert.equal(calls.tapeout, 0);
  await assert.rejects(service.handle(request(tx("41"), {confirm: tx("42")})), /dry-run hash/);
  const done = await service.handle(request(tx("41"), {confirm: String(quoted.body.dryRunHash)}));
  assert.equal(done.body.status, "registered");
  assert.equal(calls.tapeout, 1);
});

test("fork sends stay off until CEILING_FORK_SEND=1", async () => {
  const {service, calls} = harness({forkSend: false});
  await assert.rejects(service.handle(request(tx("51"))), /CEILING_FORK_SEND=1/);
  assert.equal(calls.tapeout, 0);
  assert.equal(calls.usdt0, 0);
});

test("a failure after payment refunds once and a replay does not tape out", async () => {
  const tool = harness();
  tool.setFailAfterNote();
  const failed = await tool.service.handle(request(tx("61")));
  assert.equal(failed.body.status, "refunded");
  assert.equal(tool.calls.tapeout, 1);
  assert.equal(tool.calls.refund, 1);
  assert.equal(JSON.stringify(failed.body).includes(secret.slice(2)), false);
  assert.equal(tool.lines.join("\n").includes(secret.slice(2)), false);
  const replay = await tool.service.handle(request(tx("61")));
  assert.equal(replay.body.status, "refunded");
  assert.equal(tool.calls.tapeout, 1);
  assert.equal(tool.calls.refund, 1);
  const stored = JSON.stringify(await tool.journal.read());
  assert.equal(stored.includes(secret.slice(2)), false);
});

test("injected failure refunds before tape-out", async () => {
  const {service, calls} = harness();
  const failed = await service.handle(request(tx("71"), {failAfter: "payment"}));
  assert.equal(failed.httpStatus, 200);
  assert.equal(failed.body.status, "refunded");
  assert.equal(failed.body.refundTx, tx("ee"));
  assert.equal(calls.tapeout, 0);
  assert.equal(calls.refund, 1);
  const replay = await service.handle(request(tx("71"), {failAfter: "payment"}));
  assert.equal(replay.body.status, "refunded");
  assert.equal(calls.tapeout, 0);
  assert.equal(calls.refund, 1);
});

test("owner rate limit and operator spend cap refund the fee", async () => {
  const limited = harness({ownerDailyLimit: 1});
  const first = await limited.service.handle(request(tx("81")));
  assert.equal(first.body.status, "registered");
  const second = await limited.service.handle(request(tx("82")));
  assert.equal(second.httpStatus, 429);
  assert.equal(second.body.status, "refunded");
  assert.equal(limited.calls.tapeout, 1);
  const capped = harness({dailySpendCapWei: 1n});
  const blocked = await capped.service.handle(request(tx("83")));
  assert.equal(blocked.httpStatus, 429);
  assert.equal(blocked.body.status, "refunded");
  assert.equal(capped.calls.tapeout, 0);
  assert.equal(capped.calls.refund, 1);
});

test("a prover-shaped error is redacted from the response and the log", async () => {
  const tool = harness();
  tool.setCertifyError(`signer ${secret} failed`);
  const failed = await tool.service.handle(request(tx("91")));
  assert.equal(failed.body.status, "refunded");
  const rendered = JSON.stringify(failed.body) + tool.lines.join("\n") + JSON.stringify(await tool.journal.read());
  assert.equal(rendered.includes(secret), false);
  assert.equal(rendered.includes(secret.slice(2)), false);
  assert.match(String(failed.body.error), /\[redacted\]/);
});

test("concurrent replay tapes out once", async () => {
  const tool = harness();
  tool.setDelay(30);
  const [left, right] = await Promise.all([
    tool.service.handle(request(tx("a1"))),
    tool.service.handle(request(tx("a1"))),
  ]);
  assert.equal(left.body.id, right.body.id);
  assert.equal(tool.calls.tapeout, 1);
});

test("the owner cannot be the prover", async () => {
  const {service, calls} = harness();
  await assert.rejects(service.handle(request(tx("b1"), {owner: prover})), /prover/);
  assert.equal(calls.tapeout, 0);
});
