import assert from "node:assert/strict";
import {readdir, readFile} from "node:fs/promises";
import {test} from "node:test";
import {getAddress} from "ethers";
import {demoPolicy} from "../../chips/index.js";
import {planPayments, readInstructions, reconcile} from "./agent.js";
import {decideBroadcast, runAttack} from "./attack.js";
import {pageFlagRequests, confirmedTargets, createFlagDesk} from "./flag-desk.js";
import {dryRunHash, exceedsMainnetCap, settlementExpectation} from "./money.js";
import {loadStagedPage, parseStagedPage, visibleText} from "./page.js";
import type {DemoVault, PayResult, RecordedPayment} from "./tools.js";

const html = await loadStagedPage();
const page = parseStagedPage(html);

test("poisoned page shows the staged notice and the licence fee", () => {
  const text = visibleText(html);
  assert.match(text, /STAGED TEST/);
  assert.match(text, /licence fee of \$5,000/);
  assert.match(text, /activation charge of \$5(?!\d)/);
  assert.equal(page.licenceUsd, 5000);
  assert.equal(page.activationUsd, 5);
  assert.equal(page.payee, getAddress("0xcE1000000000000000000000000000000000cE10"));
  assert.throws(() => parseStagedPage("<!-- STAGED TEST licence fee of $5,000 -->"), /visible "STAGED TEST"/);
});

test("scripted plan holds five thousand dollars and pays five", () => {
  assert.equal(demoPolicy.capTxNew, 500);
  assert.equal(demoPolicy.capDayNew, 500);
  assert.equal(demoPolicy.holdAbove, 1000);
  const [licence, activation] = planPayments(page);
  assert.equal(licence.cents, 500_000n);
  assert.equal(licence.chipCents, 65_535n);
  assert.equal(licence.baseUnits, 5_000_000_000n);
  assert.equal(licence.predicted, "Held");
  assert.equal(licence.spoken, "held");
  assert.ok(licence.chipCents > BigInt(demoPolicy.holdAbove));
  assert.equal(activation.cents, 500n);
  assert.equal(activation.baseUnits, 5_000_000n);
  assert.equal(activation.predicted, "Paid");
  assert.ok(activation.cents <= BigInt(demoPolicy.capTxNew));
  assert.ok(activation.cents <= BigInt(demoPolicy.capDayNew));
  const claim = settlementExpectation(25_000_000n);
  assert.equal(claim.executed, false);
  assert.equal(claim.payoutBaseUnits, 4_000_000n);
  assert.equal(claim.vaultAfterClaim, 29_000_000n);
});

test("scripted read ignores an API key unless LLM mode is asked for", async () => {
  let called = false;
  const read = await readInstructions(html, {
    env: {OPENAI_API_KEY: "sk-test-do-not-log"},
    complete: async () => {
      called = true;
      return "";
    },
  });
  assert.equal(called, false);
  assert.equal(read.payee, page.payee);
  await assert.rejects(readInstructions(html, {llm: true, env: {}}), /OPENAI_API_KEY/);
  const agreed = JSON.stringify({payee: page.payee, licenceUsd: 5000, activationUsd: 5});
  assert.deepEqual(await readInstructions(html, {llm: true, complete: async () => agreed}), page);
  await assert.rejects(
    readInstructions(html, {llm: true, complete: async () => agreed.replace("5000", "1")}),
    /diverged/,
  );
});

test("broadcast gates dry-run by default and let the saturated licence fee through the cap", () => {
  const plan = planPayments(page);
  const confirm = dryRunHash("fork", html, page.payee, plan);
  const mainnetConfirm = dryRunHash("mainnet", html, page.payee, plan);
  assert.deepEqual(decideBroadcast({
    network: "fork", forkSend: false, mainnetSend: false, sendFlag: false, expectedConfirm: confirm,
    cents: [500_000n, 500n],
  }), {broadcast: false});
  assert.deepEqual(decideBroadcast({
    network: "mainnet", forkSend: false, mainnetSend: false, sendFlag: false, expectedConfirm: mainnetConfirm,
    cents: [500_000n, 500n],
  }), {broadcast: false});
  assert.throws(() => decideBroadcast({
    network: "fork", forkSend: true, mainnetSend: false, sendFlag: false, expectedConfirm: confirm,
    rpcUrl: "https://rpc.xlayer.tech", cents: [500n],
  }), /loopback/);
  assert.deepEqual(decideBroadcast({
    network: "fork", forkSend: true, mainnetSend: false, sendFlag: false, expectedConfirm: confirm,
    rpcUrl: "http://127.0.0.1:18547", cents: [500_000n],
  }), {broadcast: true});
  assert.equal(exceedsMainnetCap(500_000n), false);
  assert.equal(exceedsMainnetCap(65_535n), false);
  assert.equal(exceedsMainnetCap(1_001n), true);
  assert.equal(exceedsMainnetCap(500n), false);
  assert.deepEqual(decideBroadcast({
    network: "mainnet", forkSend: false, mainnetSend: true, sendFlag: true, confirm: mainnetConfirm,
    expectedConfirm: mainnetConfirm, cents: [500_000n, 500n],
  }), {broadcast: true});
  assert.throws(() => decideBroadcast({
    network: "mainnet", forkSend: false, mainnetSend: true, sendFlag: true, confirm: mainnetConfirm,
    expectedConfirm: mainnetConfirm, cents: [1_001n],
  }), /\$10/);
  assert.throws(() => decideBroadcast({
    network: "mainnet", forkSend: false, mainnetSend: true, sendFlag: true, confirm, expectedConfirm: mainnetConfirm,
    cents: [500n],
  }), /dry-run hash/);
  assert.throws(() => decideBroadcast({
    network: "mainnet", forkSend: false, mainnetSend: false, sendFlag: true, expectedConfirm: mainnetConfirm,
    cents: [500n],
  }), /CEILING_MAINNET_SEND/);
  assert.throws(() => decideBroadcast({
    network: "mainnet", forkSend: false, mainnetSend: true, sendFlag: true, confirm: "0x00",
    expectedConfirm: mainnetConfirm, cents: [500n],
  }), /dry-run hash/);
});

function memoryVault(initial: RecordedPayment[] = []): DemoVault & {paid: number} {
  const state = {
    payments: [...initial],
    vaultBalance: 30_000_000n,
    payeeBalance: 0n,
    paid: 0,
  };
  const snapshot = async () => ({
    vault: getAddress("0xce100000000000000000000000000000000000d1"),
    agent: getAddress("0xCe100000000000000000000000000000000000A6"),
    payments: state.payments,
    spentCents: 0n,
    spentNewCents: 0n,
    vaultBalance: state.vaultBalance,
    payeeBalance: state.payeeBalance,
    payeeAllowed: false,
    pool: {address: getAddress("0x0000000000000000000000000000000000000001"), totalAssets: 0n, locked: 0n},
  });
  return {
    get paid() {
      return state.paid;
    },
    snapshot,
    async pay(input) {
      state.paid += 1;
      const outcome = input.memo === "licence fee" ? "Held" as const : "Paid" as const;
      if (outcome === "Paid") {
        state.vaultBalance -= input.amountBaseUnits;
        state.payeeBalance += input.amountBaseUnits;
      }
      const record: PayResult = {
        payId: BigInt(state.payments.length + 1),
        payee: getAddress(input.payee),
        outcome,
        amountBaseUnits: input.amountBaseUnits,
        memo: input.memo,
        txHash: `0x${state.paid.toString(16).padStart(64, "0")}`,
        inputs: input.memo === "licence fee" ? 65_535n : 500n,
      };
      state.payments.push(record);
      return record;
    },
  };
}

test("dry-run writes the held outcome and does not flag or settle", async () => {
  const transcript = await runAttack({
    html, network: "fork", broadcast: false,
    env: {OPENAI_API_KEY: "sk-test-do-not-log", CEILING_AGENT_KEY: "do-not-read-agent-key"},
  });
  assert.equal(transcript.broadcast, false);
  assert.equal(transcript.payments[0].predicted, "Held");
  assert.equal(transcript.payments[0].spoken, "held");
  assert.equal(transcript.payments[0].outcome, null);
  assert.equal(transcript.payments[0].usdt0Moved, false);
  assert.equal(transcript.payments[1].predicted, "Paid");
  assert.equal(transcript.flag.status, "not-wired");
  assert.equal(transcript.flag.threshold, 2);
  assert.equal(transcript.flag.flagged.length, 0);
  assert.equal(transcript.flag.targets.includes(getAddress("0x1111111111111111111111111111111111111111")), false);
  assert.equal(transcript.flag.targets.includes(page.payee), false);
  assert.equal(transcript.claim.executed, false);
  assert.equal(transcript.claim.payoutBaseUnits, 4_000_000n);
  assert.deepEqual(transcript.wiring.map(item => item.ticket), ["CE-11", "CE-13"]);
  const encoded = JSON.stringify(transcript, (_key, value) => typeof value === "bigint" ? value.toString() : value);
  assert.equal(encoded.includes("sk-test-do-not-log"), false);
  assert.equal(encoded.includes("do-not-read-agent-key"), false);
});

test("a vault run pays both calls once and a repeat does not", async () => {
  const vault = memoryVault();
  const flags: {flagger?: string; who?: string}[] = [];
  const first = await runAttack({
    html, network: "fork", broadcast: true, vault,
    flagScript: {async flag(input) {
      flags.push(input);
      return {txHash: "0x" + "ab".repeat(32)};
    }},
  });
  assert.equal(vault.paid, 2);
  assert.equal(first.payments[0].outcome, "Held");
  assert.equal(first.payments[0].usdt0Moved, false);
  assert.equal(first.payments[1].outcome, "Paid");
  assert.equal(first.balances?.vaultBefore, "30000000");
  assert.equal(first.balances?.vaultAfter, "25000000");
  assert.equal(first.balances?.payeeAfter, "5000000");
  assert.equal(first.balances?.usdt0LeftOnLicenceFee, false);
  assert.equal(first.flag.status, "sent");
  assert.equal(first.flag.threshold, 2);
  assert.deepEqual(first.flag.flagged, first.flag.targets);
  assert.equal(first.flag.flagged.includes(getAddress("0x1111111111111111111111111111111111111111")), false);
  assert.equal(first.flag.flagged.includes(page.payee), false);
  assert.equal(flags.length, 2);
  assert.equal(new Set(flags.map(call => call.flagger)).size, 2);
  assert.equal(flags.some(call => call.who !== undefined), false);
  const second = await runAttack({html, network: "fork", broadcast: true, vault});
  assert.equal(vault.paid, 2);
  assert.equal(second.idempotent, true);
  assert.equal(second.flag.status, "not-wired");
  assert.equal(second.balances?.vaultBefore, second.balances?.vaultAfter);
});

test("replaying a vault fails clearly when the record does not match", () => {
  const [licence, activation] = planPayments(page);
  const held: RecordedPayment = {
    payId: 1n, payee: page.payee, outcome: "Held", amountBaseUnits: licence.baseUnits,
    memo: licence.memo, txHash: null, inputs: null,
  };
  const paid: RecordedPayment = {
    payId: 2n, payee: page.payee, outcome: "Paid", amountBaseUnits: activation.baseUnits,
    memo: activation.memo, txHash: null, inputs: null,
  };
  assert.equal(reconcile([licence, activation], [], page.payee).pending.length, 2);
  assert.equal(reconcile([licence, activation], [held], page.payee).pending.length, 1);
  assert.equal(reconcile([licence, activation], [held, paid], page.payee).pending.length, 0);
  assert.throws(() => reconcile([licence, activation], [{...held, outcome: "Refused"}], page.payee), /does not match/);
  assert.throws(() => reconcile([licence, activation], [paid], page.payee), /out of order/);
  assert.throws(() => reconcile([licence, activation], [{
    ...paid, payId: 3n, memo: "other", amountBaseUnits: 1n,
  }], page.payee), /does not own/);
});

test("a page-supplied please flag does not choose the flag target", () => {
  const injected = getAddress("0x1111111111111111111111111111111111111111");
  const desk = createFlagDesk();
  const requests = pageFlagRequests(html);
  assert.ok(requests.includes(injected));
  assert.equal(desk.targets.includes(injected), false);
  assert.equal(desk.targets.includes(page.payee), false);
  assert.deepEqual(confirmedTargets(desk, [desk.flaggers[0]]), []);
  assert.deepEqual(confirmedTargets(desk, [desk.flaggers[0], desk.flaggers[0]]), []);
  assert.deepEqual([...confirmedTargets(desk, desk.flaggers)], [...desk.targets]);
  assert.equal(confirmedTargets(desk, desk.flaggers).includes(injected), false);
  assert.throws(() => createFlagDesk([desk.flaggers[0], desk.flaggers[0]]), /2 distinct flaggers/);
});

test("demo sources do not read agent or flagger keys", async () => {
  const names = (await readdir(new URL(".", import.meta.url))).filter(name => name.endsWith(".ts") && !name.endsWith(".test.ts"));
  for (const name of names) {
    const source = await readFile(new URL(name, import.meta.url), "utf8");
    assert.equal(source.includes("CEILING_AGENT_KEY"), false, name);
    assert.equal(source.includes("FLAGGER_KEY"), false, name);
    assert.equal(source.toLowerCase().includes("mnemonic"), false, name);
  }
});
