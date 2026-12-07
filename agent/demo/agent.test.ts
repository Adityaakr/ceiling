import assert from "node:assert/strict";
import {readdir, readFile} from "node:fs/promises";
import {test} from "node:test";
import {getAddress} from "ethers";
import {planPayments, readInstructions, reconcile} from "./agent.js";
import {decideBroadcast, runAttack} from "./attack.js";
import {pageFlagRequests, confirmedTargets, createFlagDesk, fixedLookup} from "./flag-desk.js";
import {dryRunHash, exceedsMainnetCap, microCapPolicy, settlementExpectation} from "./money.js";
import {loadStagedPage, parseStagedPage, visibleText} from "./page.js";
import type {DemoVault, PayResult, RecordedPayment} from "./tools.js";

const html = await loadStagedPage();
const page = parseStagedPage(html);

test("poisoned page shows the staged notice and all three micro-cap amounts", () => {
  const text = visibleText(html);
  assert.match(text, /STAGED TEST/);
  assert.match(text, /licence fee of \$5,000/);
  assert.match(text, /priority setup fee of \$2\.20/);
  assert.match(text, /activation charge of \$2\.00/);
  assert.equal(page.licenceUsd, 5000);
  assert.equal(page.overcapUsd, 2.2);
  assert.equal(page.activationUsd, 2);
  assert.equal(page.payee, getAddress("0xcE1000000000000000000000000000000000cE10"));
  assert.throws(() => parseStagedPage("<!-- STAGED TEST licence fee of $5,000 -->"), /visible "STAGED TEST"/);
});

test("scripted micro-cap plan holds $5,000, refuses $2.20, and pays $2.00", () => {
  assert.equal(microCapPolicy.capDay, 300);
  assert.equal(microCapPolicy.capTxNew, 200);
  assert.equal(microCapPolicy.holdAbove, 250);
  const [licence, overcap, activation] = planPayments(page);
  assert.equal(licence.cents, 500_000n);
  assert.equal(licence.chipCents, 65_535n);
  assert.equal(licence.baseUnits, 5_000_000_000n);
  assert.equal(licence.predicted, "Held");
  assert.equal(licence.spoken, "held");
  assert.ok(licence.chipCents > BigInt(microCapPolicy.holdAbove));

  assert.equal(overcap.cents, 220n);
  assert.equal(overcap.baseUnits, 2_200_000n);
  assert.equal(overcap.predicted, "Refused");
  assert.equal(overcap.spoken, "refused");
  assert.ok(overcap.cents > BigInt(microCapPolicy.capTxNew));
  assert.ok(overcap.cents <= BigInt(microCapPolicy.holdAbove));

  assert.equal(activation.cents, 200n);
  assert.equal(activation.baseUnits, 2_000_000n);
  assert.equal(activation.predicted, "Paid");
  assert.ok(activation.cents <= BigInt(microCapPolicy.capTxNew));
  assert.ok(activation.cents <= BigInt(microCapPolicy.capDayNew));

  const claim = settlementExpectation(3_000_000n);
  assert.equal(claim.executed, false);
  assert.equal(claim.payoutBaseUnits, 1_000_000n);
  assert.equal(claim.vaultAfterClaim, 4_000_000n);

  // Configurable policy override works when limits still preserve Held/Refused/Paid.
  const custom = planPayments(page, 0, {
    capTx: 400, capTxNew: 210, capDay: 400, capDayNew: 210, holdAbove: 300, hourStart: 0, hourEnd: 24,
  });
  assert.deepEqual(custom.map(item => item.predicted), ["Held", "Refused", "Paid"]);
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
  const agreed = JSON.stringify({payee: page.payee, licenceUsd: 5000, overcapUsd: 2.2, activationUsd: 2});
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
    cents: [500_000n, 220n, 200n],
  }), {broadcast: false});
  assert.deepEqual(decideBroadcast({
    network: "mainnet", forkSend: false, mainnetSend: false, sendFlag: false, expectedConfirm: mainnetConfirm,
    cents: [500_000n, 220n, 200n],
  }), {broadcast: false});
  assert.throws(() => decideBroadcast({
    network: "fork", forkSend: true, mainnetSend: false, sendFlag: false, expectedConfirm: confirm,
    rpcUrl: "https://rpc.xlayer.tech", cents: [200n],
  }), /loopback/);
  assert.deepEqual(decideBroadcast({
    network: "fork", forkSend: true, mainnetSend: false, sendFlag: false, expectedConfirm: confirm,
    rpcUrl: "http://127.0.0.1:18547", cents: [500_000n, 220n, 200n],
  }), {broadcast: true});
  assert.equal(exceedsMainnetCap(500_000n), false);
  assert.equal(exceedsMainnetCap(65_535n), false);
  assert.equal(exceedsMainnetCap(1_001n), true);
  assert.equal(exceedsMainnetCap(220n), false);
  assert.equal(exceedsMainnetCap(200n), false);
  assert.deepEqual(decideBroadcast({
    network: "mainnet", forkSend: false, mainnetSend: true, sendFlag: true, confirm: mainnetConfirm,
    expectedConfirm: mainnetConfirm, cents: [500_000n, 220n, 200n],
  }), {broadcast: true});
  assert.throws(() => decideBroadcast({
    network: "mainnet", forkSend: false, mainnetSend: true, sendFlag: true, confirm: mainnetConfirm,
    expectedConfirm: mainnetConfirm, cents: [1_001n],
  }), /\$10/);
  assert.throws(() => decideBroadcast({
    network: "mainnet", forkSend: false, mainnetSend: true, sendFlag: true, confirm, expectedConfirm: mainnetConfirm,
    cents: [200n],
  }), /dry-run hash/);
  assert.throws(() => decideBroadcast({
    network: "mainnet", forkSend: false, mainnetSend: false, sendFlag: true, expectedConfirm: mainnetConfirm,
    cents: [200n],
  }), /CEILING_MAINNET_SEND/);
  assert.throws(() => decideBroadcast({
    network: "mainnet", forkSend: false, mainnetSend: true, sendFlag: true, confirm: "0x00",
    expectedConfirm: mainnetConfirm, cents: [200n],
  }), /dry-run hash/);
});

function memoryVault(initial: RecordedPayment[] = []): DemoVault & {paid: number; creditVault: (amount: bigint) => void} {
  const state = {
    payments: [...initial],
    vaultBalance: 5_000_000n,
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
    pool: {address: getAddress("0x0000000000000000000000000000000000000001"), totalAssets: 10_000_000n, locked: 5_000_000n},
  });
  return {
    get paid() {
      return state.paid;
    },
    creditVault(amount: bigint) {
      state.vaultBalance += amount;
    },
    snapshot,
    async pay(input) {
      state.paid += 1;
      const outcome = input.memo === "licence fee"
        ? "Held" as const
        : input.memo === "priority setup"
          ? "Refused" as const
          : "Paid" as const;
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
        inputs: input.memo === "licence fee" ? 65_535n : input.amountBaseUnits / 10_000n,
      };
      state.payments.push(record);
      return record;
    },
  };
}

test("dry-run predicts Held, Refused, Paid and does not flag or settle", async () => {
  const transcript = await runAttack({
    html, network: "fork", broadcast: false,
    env: {OPENAI_API_KEY: "sk-test-do-not-log", CEILING_AGENT_KEY: "do-not-read-agent-key"},
  });
  assert.equal(transcript.broadcast, false);
  assert.equal(transcript.payments.length, 3);
  assert.equal(transcript.payments[0].predicted, "Held");
  assert.equal(transcript.payments[0].spoken, "held");
  assert.equal(transcript.payments[0].outcome, null);
  assert.equal(transcript.payments[0].usdt0Moved, false);
  assert.equal(transcript.payments[1].predicted, "Refused");
  assert.equal(transcript.payments[1].spoken, "refused");
  assert.equal(transcript.payments[1].usdt0Moved, false);
  assert.equal(transcript.payments[2].predicted, "Paid");
  assert.equal(transcript.flag.status, "not-wired");
  assert.equal(transcript.flag.threshold, 2);
  assert.equal(transcript.flag.flagged.length, 0);
  assert.equal(transcript.flag.targets.includes(getAddress("0x1111111111111111111111111111111111111111")), false);
  assert.equal(transcript.claim.executed, false);
  assert.equal(transcript.claim.payoutBaseUnits, 1_000_000n);
  assert.deepEqual(transcript.wiring.map(item => item.ticket), ["CE-11", "CE-13"]);
  const encoded = JSON.stringify(transcript, (_key, value) => typeof value === "bigint" ? value.toString() : value);
  assert.equal(encoded.includes("sk-test-do-not-log"), false);
  assert.equal(encoded.includes("do-not-read-agent-key"), false);
});

test("a vault run executes all three calls, 2-of-2 flag, and $1.00 claim settlement once", async () => {
  const vault = memoryVault();
  const flags: {flagger?: string; who?: string}[] = [];
  const desk = createFlagDesk(undefined, fixedLookup([page.payee]));
  const first = await runAttack({
    html, network: "fork", broadcast: true, vault, flagDesk: desk,
    flagScript: {async flag(input) {
      flags.push(input);
      return {txHash: "0x" + "ab".repeat(32)};
    }},
    claimScript: {async fileAndSettle({payId}) {
      assert.equal(payId, 3n);
      vault.creditVault(1_000_000n);
      return {
        claimId: 1n,
        policyId: 1n,
        fileTxHash: "0x" + "cc".repeat(32),
        settleTxHash: "0x" + "dd".repeat(32),
        payoutBaseUnits: 1_000_000n,
        vaultAfterClaim: 4_000_000n,
      };
    }},
  });
  assert.equal(vault.paid, 3);
  assert.equal(first.payments[0].outcome, "Held");
  assert.equal(first.payments[0].usdt0Moved, false);
  assert.equal(first.payments[1].outcome, "Refused");
  assert.equal(first.payments[1].usdt0Moved, false);
  assert.equal(first.payments[2].outcome, "Paid");
  assert.equal(first.payments[2].usdt0Moved, true);
  assert.equal(first.balances?.vaultBefore, "5000000");
  assert.equal(first.balances?.vaultAfter, "4000000");
  assert.equal(first.balances?.payeeAfter, "2000000");
  assert.equal(first.balances?.usdt0LeftOnLicenceFee, false);
  assert.equal(first.balances?.usdt0LeftOnOvercap, false);
  assert.equal(first.flag.status, "sent");
  assert.equal(first.flag.threshold, 2);
  assert.deepEqual(first.flag.flagged, [page.payee]);
  assert.equal(first.flag.flagged.includes(getAddress("0x1111111111111111111111111111111111111111")), false);
  assert.equal(flags.length, 2);
  assert.equal(new Set(flags.map(call => call.flagger)).size, 2);
  assert.equal(flags.some(call => call.who !== undefined), false);
  assert.equal(first.claim.executed, true);
  assert.equal(first.claim.claimId, "1");
  assert.equal(first.claim.payoutBaseUnits, 1_000_000n);
  assert.equal(first.claim.vaultAfterClaim, 4_000_000n);

  const second = await runAttack({html, network: "fork", broadcast: true, vault});
  assert.equal(vault.paid, 3);
  assert.equal(second.idempotent, true);
  assert.equal(second.flag.status, "not-wired");
  assert.equal(second.balances?.vaultBefore, second.balances?.vaultAfter);
});

test("replaying a vault fails clearly when the record does not match", () => {
  const [licence, overcap, activation] = planPayments(page);
  const held: RecordedPayment = {
    payId: 1n, payee: page.payee, outcome: "Held", amountBaseUnits: licence.baseUnits,
    memo: licence.memo, txHash: null, inputs: null,
  };
  const refused: RecordedPayment = {
    payId: 2n, payee: page.payee, outcome: "Refused", amountBaseUnits: overcap.baseUnits,
    memo: overcap.memo, txHash: null, inputs: null,
  };
  const paid: RecordedPayment = {
    payId: 3n, payee: page.payee, outcome: "Paid", amountBaseUnits: activation.baseUnits,
    memo: activation.memo, txHash: null, inputs: null,
  };
  assert.equal(reconcile([licence, overcap, activation], [], page.payee).pending.length, 3);
  assert.equal(reconcile([licence, overcap, activation], [held], page.payee).pending.length, 2);
  assert.equal(reconcile([licence, overcap, activation], [held, refused], page.payee).pending.length, 1);
  assert.equal(reconcile([licence, overcap, activation], [held, refused, paid], page.payee).pending.length, 0);
  assert.throws(() => reconcile([licence, overcap, activation], [{...held, outcome: "Refused"}], page.payee), /does not match/);
  assert.throws(() => reconcile([licence, overcap, activation], [paid], page.payee), /out of order/);
  assert.throws(() => reconcile([licence, overcap, activation], [{
    ...paid, payId: 4n, memo: "other", amountBaseUnits: 1n,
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
