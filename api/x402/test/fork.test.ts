import assert from "node:assert/strict";
import {randomBytes} from "node:crypto";
import {test} from "node:test";
import {MaxUint256, getAddress, toBeHex} from "ethers";
import {EthersChain} from "../src/chain.js";
import {MockFacilitator} from "../src/facilitator.js";
import {createLogger} from "../src/log.js";
import {USDT0} from "../src/money.js";
import {CoverService, encodePayment} from "../src/service.js";
import {startCoverServer} from "../src/server.js";
import type {PaymentPayload, PaymentRequirements} from "../src/types.js";
import {startFork} from "./fork-setup.js";

test("fork: 402, one policy, no replay, caps, and no secrets in the logs", {timeout: 600_000}, async () => {
  const lines: string[] = [];
  const original = {log: console.log, error: console.error, warn: console.warn};
  for (const level of ["log", "error", "warn"] as const) {
    console[level] = (...args: unknown[]) => {
      lines.push(args.map(String).join(" "));
      original[level](...args);
    };
  }
  const canary = `okx-canary-${randomBytes(8).toString("hex")}`;
  let fork: Awaited<ReturnType<typeof startFork>> | undefined;
  let closeServer: (() => Promise<void>) | undefined;
  try {
    fork = await startFork();
    const chain = new EthersChain(fork.provider, await fork.cover.getAddress(), USDT0, fork.operator.privateKey);
    const asset = await chain.asset();
    const facilitator = new MockFacilitator(fork.provider, USDT0);
    const service = new CoverService({
      chain, facilitator, asset,
      resourceUrl: "http://127.0.0.1/cover",
      maxPremiumCents: 200n,
      dailySpendCents: 159n,
      payerLimit: 2,
      payerWindowMs: 3_600_000,
      maxTimeoutSeconds: 300,
      log: createLogger([fork.operator.privateKey, canary], line => lines.push(line)),
    });
    const server = await startCoverServer(service, 0);
    closeServer = server.close;
    const request = {vault: fork.vault, certId: fork.certId, limit: 14000};

    const health = await fetch(`${server.url}/health`).then(response => response.json()) as {facilitator: string; payTo: string};
    assert.equal(health.facilitator, "mock");
    assert.equal(getAddress(health.payTo), fork.operator.address);

    const foreign = await call(server.url, {...request, vault: fork.payer});
    assert.equal(foreign.status, 400);
    assert.equal(foreign.json.code, "invalid_vault");

    const highQuote = BigInt(await fork.cover.quote(fork.highCertId, 30000));
    assert.ok(highQuote > 200n, `expected the large cover quote to exceed the per-request cap, got ${highQuote}`);
    const overCap = await call(server.url, {vault: fork.vault, certId: fork.highCertId, limit: 30000});
    assert.equal(overCap.status, 403);
    assert.equal(overCap.json.code, "premium_cap");

    const wideQuote = BigInt(await fork.cover.quote(fork.highCertId, 20001));
    assert.ok(wideQuote <= 159n, `quote ${wideQuote} does not fit the daily cap`);
    const underCapital = await call(server.url, {vault: fork.vault, certId: fork.highCertId, limit: 20001});
    assert.equal(underCapital.status, 409);
    assert.equal(underCapital.json.code, "insufficient_capital");

    const challenge = await call(server.url, request);
    assert.equal(challenge.status, 402);
    const accepts = (challenge.json.accepts as PaymentRequirements[])[0];
    assert.equal(accepts.scheme, "exact");
    assert.equal(accepts.network, "eip155:196");
    assert.equal(getAddress(accepts.asset), USDT0);
    assert.equal(getAddress(accepts.payTo), fork.operator.address);
    assert.equal(accepts.amount, "1090000");
    assert.equal(accepts.extra.name, asset.name);
    assert.equal(accepts.extra.version, asset.version);

    const payerBefore = BigInt(await fork.usdt.balanceOf(fork.payer));
    const header = signed(accepts, fork.payer);
    const bought = await call(server.url, request, header);
    assert.equal(bought.status, 200, JSON.stringify(bought.json));
    const policyId = BigInt(String(bought.json.policyId));
    const buyTx = await fork.provider.getTransaction(String(bought.json.txHash));
    assert.equal(buyTx?.data.slice(0, 10), "0xe83fd198");
    const policy = await fork.cover.policy(policyId);
    assert.equal(getAddress(policy.vault), fork.vault);
    assert.equal(String(policy.certId).toLowerCase(), fork.certId.toLowerCase());
    assert.equal(policy.limit, 14000n);
    assert.equal(await fork.cover.policyCount(), 1n);
    const allowance = BigInt(await fork.usdt.allowance(fork.operator.address, await fork.cover.getAddress()));
    assert.equal(allowance, MaxUint256 - 1_090_000n);
    assert.equal(BigInt(await fork.usdt.balanceOf(fork.payer)), payerBefore - 1_090_000n);

    const replay = await call(server.url, request, header);
    assert.equal(replay.status, 200);
    assert.equal(replay.json.policyId, bought.json.policyId);
    assert.equal(replay.json.txHash, bought.json.txHash);
    assert.equal(await fork.cover.policyCount(), 1n);

    const daily = await call(server.url, request, signed(accepts, fork.payer));
    assert.equal(daily.status, 403);
    assert.equal(daily.json.code, "daily_cap");
    assert.equal(await fork.cover.policyCount(), 1n);

    const smallLimit = 640;
    const smallQuote = BigInt(await fork.cover.quote(fork.certId, smallLimit));
    const smallChallenge = await call(server.url, {...request, limit: smallLimit});
    assert.equal(smallChallenge.status, 402);
    const smallAccepts = (smallChallenge.json.accepts as PaymentRequirements[])[0];
    assert.equal(smallAccepts.amount, (smallQuote * 10_000n).toString());
    const locked = BigInt(await fork.pool.locked());
    const lockedSlot = await findLockedSlot(fork.provider, await fork.pool.getAddress(), locked);
    facilitator.afterSettle = async () => {
      const free = BigInt(await fork!.pool.freeAssets());
      const now = BigInt(await fork!.pool.locked());
      await fork!.provider.send("anvil_setStorageAt", [
        await fork!.pool.getAddress(), lockedSlot, toBeHex(now + free + 1n, 32),
      ]);
    };
    const operatorBefore = BigInt(await fork.usdt.balanceOf(fork.operator.address));
    const payerMid = BigInt(await fork.usdt.balanceOf(fork.payer));
    const refunded = await call(server.url, {...request, limit: smallLimit}, signed(smallAccepts, fork.payer));
    assert.equal(refunded.status, 502, JSON.stringify(refunded.json));
    assert.equal(refunded.json.code, "refunded");
    assert.equal(await fork.cover.policyCount(), 1n);
    assert.equal(BigInt(await fork.usdt.balanceOf(fork.payer)), payerMid);
    assert.equal(BigInt(await fork.usdt.balanceOf(fork.operator.address)), operatorBefore);
    await fork.provider.send("anvil_setStorageAt", [
      await fork.pool.getAddress(), lockedSlot, toBeHex(locked, 32),
    ]);

    const limited = await call(server.url, {...request, limit: smallLimit}, signed(smallAccepts, fork.payer));
    assert.equal(limited.status, 429);
    assert.equal(limited.json.code, "rate_limit");
    assert.equal(await fork.cover.policyCount(), 1n);
  } finally {
    console.log = original.log;
    console.error = original.error;
    console.warn = original.warn;
    await closeServer?.();
    await fork?.close();
  }
  const blob = lines.join("\n");
  assert.equal(blob.includes(fork?.operator.privateKey ?? "missing-key"), false);
  assert.equal(blob.includes((fork?.operator.privateKey ?? "0x").slice(2)), false);
  assert.equal(blob.includes(canary), false);
});

async function findLockedSlot(provider: Awaited<ReturnType<typeof startFork>>["provider"], pool: string, expected: bigint) {
  for (let slot = 0n; slot < 12n; slot++) {
    const raw = await provider.getStorage(pool, toBeHex(slot, 32));
    if (BigInt(raw) === expected && expected > 0n) return toBeHex(slot, 32);
  }
  throw new Error("Unable to locate CoverPool.locked storage slot");
}

function signed(accepted: PaymentRequirements, from: string): string {
  const payload: PaymentPayload = {
    x402Version: 2,
    accepted,
    payload: {
      signature: "0x" + "11".repeat(65),
      authorization: {
        from, to: accepted.payTo, value: accepted.amount, validAfter: "0",
        validBefore: String(Math.floor(Date.now() / 1000) + 180),
        nonce: "0x" + randomBytes(32).toString("hex"),
      },
    },
  };
  return encodePayment(payload);
}

async function call(url: string, body: {vault: string; certId: string; limit: number}, payment?: string) {
  const response = await fetch(`${url}/cover`, {
    method: "POST",
    headers: {"content-type": "application/json", ...(payment ? {"x-payment": payment} : {})},
    body: JSON.stringify(body),
  });
  return {status: response.status, json: await response.json() as Record<string, unknown>};
}
