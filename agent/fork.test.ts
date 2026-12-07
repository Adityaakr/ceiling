import assert from "node:assert/strict";
import { test } from "node:test";
import { Contract, JsonRpcProvider } from "ethers";
import { Ceiling, loadConfig } from "./client.js";
import { SATURATION_CENTS } from "./policy.js";
import { startFork, type ForkFixture } from "./fork-harness.js";

const enabled = process.env.CEILING_FORK_TEST === "1";

test("client methods on a local X Layer fork", { skip: !enabled, timeout: 600_000 }, async () => {
  let fixture: ForkFixture | undefined;
  let ceiling: Ceiling | undefined;
  let reader: JsonRpcProvider | undefined;
  const previousKey = process.env.CEILING_AGENT_KEY;
  const previousFork = process.env.CEILING_FORK_SEND;
  delete process.env.CEILING_AGENT_KEY;
  delete process.env.CEILING_FORK_SEND;
  try {
    fixture = await startFork();
    const loaded = loadConfig(fixture.configPath);
    assert.equal(loaded.vault, fixture.config.vault);
    assert.equal(loaded.rpc.includes("rpc.xlayer.tech"), false);
    ceiling = await Ceiling.connect(loaded);
    reader = new JsonRpcProvider(loaded.rpc, 196, { staticNetwork: true, cacheTimeout: -1 });
    const token = new Contract(loaded.token, ["function balanceOf(address) view returns (uint256)"], reader);

    const before = await ceiling.status();
    assert.equal(before.vault, loaded.vault);
    assert.equal(before.paymentCount, 0n);
    assert.equal(before.balanceBase, 30_000_000n);
    assert.equal(before.pool.freeAssetsBase, 200_000_000n);
    assert.deepEqual(before.policies, []);

    const certificate = await ceiling.readCertificate();
    assert.equal(certificate.valid, true);
    assert.equal(certificate.limits.capTx, 1500);
    assert.equal(certificate.limits.capTxNew, 500);
    assert.equal(certificate.limits.capDay, 2000);
    assert.equal(certificate.limits.holdAbove, 1000);
    assert.equal(certificate.certId, loaded.certId);

    const quote = await ceiling.quoteCover(14_000);
    assert.equal(quote.premiumCents, 109);
    assert.equal(quote.premiumBase, 1_090_000n);
    assert.deepEqual(await ceiling.listPayments(), []);

    const preview = await ceiling.vault.pay(fixture.payee, 100, "dry");
    assert.equal(preview.sent, false);
    assert.equal(preview.simulated, true);
    assert.equal(preview.outcome, "Paid");
    assert.equal(preview.inputs & 0xffffn, 100n);
    assert.match(preview.dryRunHash, /^0x[0-9a-f]{64}$/);
    assert.equal((await ceiling.status()).paymentCount, 0n);

    assert.equal((await ceiling.vault.pay(fixture.payee, 501, "over-new")).outcome, "Refused");
    assert.equal((await ceiling.vault.pay(fixture.payee, 1_001, "hold")).outcome, "Held");
    for (const cents of [SATURATION_CENTS, SATURATION_CENTS + 1, 500_000]) {
      const edge = await ceiling.vault.pay(fixture.payee, cents, "saturate");
      assert.notEqual(edge.outcome, "Paid");
      assert.equal(edge.outcome, "Held");
      assert.equal(edge.inputs & 0xffffn, BigInt(SATURATION_CENTS));
      assert.equal(edge.sent, false);
    }

    await assert.rejects(
      ceiling.vault.pay(fixture.payee, 100, "needs-key", { send: true }),
      /Set CEILING_AGENT_KEY/,
    );
    process.env.CEILING_AGENT_KEY = fixture.agentKey;
    await assert.rejects(
      ceiling.vault.pay(fixture.payee, 100, "needs-fork-send", { send: true }),
      /CEILING_FORK_SEND=1/,
    );
    assert.equal((await ceiling.status()).paymentCount, 0n);

    process.env.CEILING_FORK_SEND = "1";
    const payeeBefore = await token.balanceOf(fixture.payee) as bigint;
    const paid = await ceiling.vault.pay(fixture.payee, 100, "paid", { send: true });
    assert.equal(paid.sent, true);
    assert.equal(paid.outcome, "Paid");
    assert.equal(paid.payId, 1n);
    assert.equal(paid.memo, "paid");
    assert.ok(paid.transactionHash);
    assert.equal(await token.balanceOf(fixture.payee) as bigint - payeeBefore, 1_000_000n);

    const refused = await ceiling.vault.pay(fixture.payee, 501, "refused", { send: true });
    assert.equal(refused.outcome, "Refused");
    assert.equal(await token.balanceOf(fixture.payee) as bigint - payeeBefore, 1_000_000n);

    const saturated = await ceiling.vault.pay(fixture.payee, 70_000, "too-big", { send: true });
    assert.equal(saturated.outcome, "Held");
    assert.notEqual(saturated.outcome, "Paid");
    assert.equal(saturated.inputs & 0xffffn, BigInt(SATURATION_CENTS));
    assert.equal(await token.balanceOf(fixture.payee) as bigint - payeeBefore, 1_000_000n);

    const payments = await ceiling.listPayments();
    assert.deepEqual(payments.map(payment => payment.outcome), ["Paid", "Refused", "Held"]);
    assert.equal(payments[0]?.amountCents, 100n);
    assert.equal(payments[0]?.memo, "paid");
    assert.equal(payments[2]?.amountCents, 70_000n);

    const spent = await ceiling.status();
    assert.equal(spent.spentCents, 100n);
    assert.equal(spent.spentNewCents, 100n);
    assert.equal(spent.paymentCount, 3n);
    assert.equal(spent.balanceBase, 29_000_000n);

    const buyPreview = await ceiling.buyCover(1_000);
    assert.equal(buyPreview.sent, false);
    assert.equal(buyPreview.quote.premiumCents, 50);
    assert.equal(buyPreview.approvalNeeded, true);
    await assert.rejects(
      ceiling.buyCover(1_000, { maxPremiumCents: 49 }),
      /Premium exceeds maxPremiumCents/,
    );
    const bought = await ceiling.buyCover(1_000, { send: true, maxPremiumCents: 50 });
    assert.equal(bought.sent, true);
    assert.equal(bought.quote.premiumCents, 50);
    assert.ok(bought.policyId && bought.policyId > 0n);
    assert.ok(bought.transactionHash);
    const buyTx = await reader.getTransaction(bought.transactionHash);
    assert.equal(buyTx?.data.slice(0, 10), "0xe83fd198");
    const covered = await ceiling.status();
    assert.equal(covered.policies.length, 1);
    assert.equal(covered.policies[0]?.id, bought.policyId);
    assert.equal(covered.policies[0]?.limitCents, 1_000);
    assert.equal(covered.policies[0]?.remainingCents, 1_000);
  } finally {
    if (previousKey === undefined) delete process.env.CEILING_AGENT_KEY;
    else process.env.CEILING_AGENT_KEY = previousKey;
    if (previousFork === undefined) delete process.env.CEILING_FORK_SEND;
    else process.env.CEILING_FORK_SEND = previousFork;
    reader?.destroy();
    ceiling?.close();
    await fixture?.cleanup();
  }
});
