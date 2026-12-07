import assert from "node:assert/strict";
import {randomBytes} from "node:crypto";
import {test} from "node:test";
import {Interface, getAddress} from "ethers";
import {configFromEnv} from "../src/config.js";
import {COVER_DESK_ABI, buyArguments} from "../src/cover-desk.js";
import {OkxFacilitator, createFacilitator, okxSign} from "../src/facilitator.js";
import {createLogger} from "../src/log.js";
import {USDT0} from "../src/money.js";
import {CoverService, encodePayment, type CoverInput} from "../src/service.js";
import {startCoverServer} from "../src/server.js";
import type {CoverChain, Facilitator, PaymentPayload, PaymentRequirements} from "../src/types.js";

const operator = getAddress("0x70997970C51812dc3A010C7d01b50e0d17dc79C8");
const payer = getAddress("0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC");
const vault = getAddress("0x00000000000000000000000000000000000000aa");
const cert = "0x" + "11".repeat(32);
const operatorKey = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d";
const canary = "okx-canary-secret-do-not-log";
const quoted = 1_090_000n;

class FakeChain implements CoverChain {
  free = 200_000_000n;
  premium = 109n;
  quotes = 0;
  raiseOnQuote = 0;
  buys: {limit: number; maxPremium: bigint}[] = [];
  refunds: bigint[] = [];
  failBuy: Error | undefined;
  operator() { return operator; }
  async chainId() { return 196n; }
  async asset() { return {address: USDT0, name: "USD₮0", version: "1"}; }
  async isFactoryVault(next: string) { return getAddress(next) === vault; }
  async isValidCertificate(id: string) { return id.toLowerCase() === cert; }
  async quoteCents() {
    this.quotes += 1;
    return this.raiseOnQuote !== 0 && this.quotes >= this.raiseOnQuote ? this.premium + 50n : this.premium;
  }
  async freeCapital() { return this.free; }
  async buy(_vault: string, _certId: string, limit: number, maxPremium: bigint) {
    this.buys.push({limit, maxPremium});
    if (this.failBuy) throw this.failBuy;
    return {policyId: BigInt(this.buys.length), txHash: "0x" + "12".repeat(32)};
  }
  async refund(_payer: string, amount: bigint) {
    this.refunds.push(amount);
    return "0x" + "34".repeat(32);
  }
}

class Scripted implements Facilitator {
  readonly kind = "mock" as const;
  verifies = 0;
  settles = 0;
  async verify(payload: PaymentPayload) {
    this.verifies += 1;
    return {isValid: true, payer: getAddress(payload.payload.authorization!.from)};
  }
  async settle(payload: PaymentPayload) {
    this.settles += 1;
    return {
      success: true,
      status: "success",
      transaction: "0x" + "ab".repeat(32),
      payer: getAddress(payload.payload.authorization!.from),
    };
  }
}

function requirements(amount = quoted.toString()): PaymentRequirements {
  return {
    scheme: "exact", network: "eip155:196", amount, asset: USDT0, payTo: operator,
    maxTimeoutSeconds: 300, extra: {name: "USD₮0", version: "1", assetTransferMethod: "eip3009"},
  };
}

function payment(amount = quoted.toString(), nonce = randomBytes(32)): string {
  const accepted = requirements(amount);
  const payload: PaymentPayload = {
    x402Version: 2,
    accepted,
    payload: {
      signature: "0x" + "cd".repeat(65),
      authorization: {
        from: payer, to: operator, value: amount, validAfter: "0",
        validBefore: String(Math.floor(Date.now() / 1000) + 120),
        nonce: "0x" + Buffer.from(nonce).toString("hex"),
      },
    },
  };
  return encodePayment(payload);
}

const body: CoverInput = {vault, certId: cert, limit: 14000};

async function boot(options?: {maxPremiumCents?: bigint; dailySpendCents?: bigint; payerLimit?: number}) {
  const chain = new FakeChain();
  const facilitator = new Scripted();
  const lines: string[] = [];
  const service = new CoverService({
    chain, facilitator,
    asset: {address: USDT0, name: "USD₮0", version: "1"},
    resourceUrl: "http://127.0.0.1/cover",
    maxPremiumCents: options?.maxPremiumCents ?? 2_000n,
    dailySpendCents: options?.dailySpendCents ?? 10_000n,
    payerLimit: options?.payerLimit ?? 5,
    payerWindowMs: 3_600_000,
    maxTimeoutSeconds: 300,
    log: createLogger([operatorKey, canary], line => lines.push(line)),
  });
  const server = await startCoverServer(service, 0);
  return {chain, facilitator, lines, url: server.url, close: server.close};
}

async function post(url: string, payload?: string) {
  const response = await fetch(`${url}/cover`, {
    method: "POST",
    headers: {"content-type": "application/json", ...(payload ? {"x-payment": payload} : {})},
    body: JSON.stringify(body),
  });
  return {status: response.status, json: await response.json() as Record<string, unknown>};
}

test("buy uses hardened 4-arg selector 0xe83fd198 and forwards the quoted premium", () => {
  const fn = new Interface(COVER_DESK_ABI).getFunction("buy")!;
  assert.equal(fn.selector, "0xe83fd198");
  assert.equal(fn.inputs.length, 4);
  const live = buyArguments(vault, cert, 14000, quoted);
  assert.deepEqual(live, [vault, cert, 14000, quoted]);
  assert.equal(COVER_DESK_ABI.filter(line => line.startsWith("function buy")).length, 1);
});

test("402 then a paid retry buys once and a replay does not", async () => {
  const app = await boot();
  try {
    const challenge = await post(app.url);
    assert.equal(challenge.status, 402);
    const accepts = (challenge.json.accepts as PaymentRequirements[])[0];
    assert.equal(accepts.scheme, "exact");
    assert.equal(accepts.network, "eip155:196");
    assert.equal(getAddress(accepts.asset), USDT0);
    assert.equal(getAddress(accepts.payTo), operator);
    assert.equal(accepts.amount, quoted.toString());
    const header = payment();
    const paid = await post(app.url, header);
    assert.equal(paid.status, 200);
    assert.equal(paid.json.policyId, "1");
    assert.equal(app.chain.buys[0].maxPremium, quoted);
    assert.equal(app.facilitator.settles, 1);
    const replay = await post(app.url, header);
    assert.equal(replay.status, 200);
    assert.equal(replay.json.policyId, "1");
    assert.equal(app.chain.buys.length, 1);
    assert.equal(app.facilitator.settles, 1);
  } finally {
    await app.close();
  }
});

test("a higher re-quote and a guardian pause both refund the quoted premium", async () => {
  const raised = await boot();
  try {
    raised.chain.raiseOnQuote = 2;
    const header = payment();
    const slipped = await post(raised.url, header);
    assert.equal(slipped.status, 502);
    assert.equal(slipped.json.reason, "max_premium");
    assert.equal(raised.chain.buys.length, 0);
    assert.equal(raised.chain.refunds[0], quoted);
    const again = await post(raised.url, header);
    assert.equal(again.status, 502);
    assert.equal(raised.facilitator.settles, 1);
  } finally {
    await raised.close();
  }

  const paused = await boot();
  try {
    paused.chain.failBuy = new Error(`Payouts paused ${operatorKey} ${canary}`);
    const response = await post(paused.url, payment());
    assert.equal(response.status, 502);
    assert.equal(response.json.reason, "paused");
    assert.equal(response.json.refundTx, "0x" + "34".repeat(32));
    assert.equal(paused.chain.refunds[0], quoted);
    const blob = JSON.stringify(response.json) + "\n" + paused.lines.join("\n");
    assert.equal(blob.includes(operatorKey), false);
    assert.equal(blob.includes(operatorKey.slice(2)), false);
    assert.equal(blob.includes(canary), false);
  } finally {
    await paused.close();
  }
});

test("caps, free capital, vault checks and the payer limit refuse before a second buy", async () => {
  const capped = await boot({maxPremiumCents: 50n});
  try {
    const response = await post(capped.url);
    assert.equal(response.status, 403);
    assert.equal(response.json.code, "premium_cap");
    assert.equal(capped.facilitator.settles, 0);
  } finally {
    await capped.close();
  }

  const poor = await boot();
  try {
    poor.chain.free = 1n;
    const response = await post(poor.url);
    assert.equal(response.status, 409);
    assert.equal(response.json.code, "insufficient_capital");
  } finally {
    await poor.close();
  }

  const foreign = await boot();
  try {
    const response = await fetch(`${foreign.url}/cover`, {
      method: "POST", headers: {"content-type": "application/json"},
      body: JSON.stringify({...body, vault: payer}),
    });
    assert.equal(response.status, 400);
    assert.equal((await response.json()).code, "invalid_vault");
  } finally {
    await foreign.close();
  }

  const daily = await boot({dailySpendCents: 109n});
  try {
    assert.equal((await post(daily.url, payment())).status, 200);
    const second = await post(daily.url, payment());
    assert.equal(second.status, 403);
    assert.equal(second.json.code, "daily_cap");
    assert.equal(daily.chain.buys.length, 1);
  } finally {
    await daily.close();
  }

  const limited = await boot({payerLimit: 1});
  try {
    assert.equal((await post(limited.url, payment())).status, 200);
    const second = await post(limited.url, payment());
    assert.equal(second.status, 429);
    assert.equal(second.json.code, "rate_limit");
    assert.equal(limited.facilitator.settles, 1);
  } finally {
    await limited.close();
  }
});

test("health and quote stay on loopback and hide secrets", async () => {
  const app = await boot();
  try {
    const health = await fetch(`${app.url}/health`);
    const json = await health.json() as {ok: boolean; facilitator: string; payTo: string};
    assert.equal(health.status, 200);
    assert.equal(json.ok, true);
    assert.equal(json.facilitator, "mock");
    assert.equal(getAddress(json.payTo), operator);
    assert.equal(JSON.stringify(json).includes(operatorKey), false);
    const quote = await fetch(`${app.url}/quote?vault=${vault}&certId=${cert}&limit=14000`);
    const priced = await quote.json() as {premiumCents: string; premiumBaseUnits: string};
    assert.equal(quote.status, 200);
    assert.equal(priced.premiumCents, "109");
    assert.equal(priced.premiumBaseUnits, quoted.toString());
  } finally {
    await app.close();
  }
});

test("facilitator selection and OKX settle stay off the logs", async () => {
  const desk = getAddress("0x00000000000000000000000000000000000000bb");
  const base = {COVER_OPERATOR_KEY: operatorKey, COVER_DESK: desk, XLAYER_RPC_URL: "http://127.0.0.1:8545"};
  assert.throws(() => configFromEnv({...base, XLAYER_RPC_URL: "https://rpc.xlayer.tech"}), /non-loopback/);
  assert.equal(configFromEnv({...base, OKX_API_SECRET: canary}).okx, undefined);
  assert.throws(() => configFromEnv({...base, OKX_API_KEY: "key-id", OKX_API_SECRET: canary}), /PASSPHRASE/);
  const configured = configFromEnv({
    ...base, OKX_API_KEY: "key-id", OKX_SECRET_KEY: canary, OKX_API_PASSPHRASE: "phrase-canary",
  });
  assert.equal(configured.host, "127.0.0.1");
  assert.equal(configured.port, 8787);
  assert.equal(configured.publicUrl, undefined);
  const hosted = configFromEnv({
    ...base,
    CEILING_X402_HOST: "0.0.0.0",
    PORT: "8080",
    CEILING_X402_PUBLIC_URL: "https://cover.example.com/",
  });
  assert.equal(hosted.host, "0.0.0.0");
  assert.equal(hosted.port, 8080);
  assert.equal(hosted.publicUrl, "https://cover.example.com");
  assert.equal(configFromEnv({...base, CEILING_X402_PORT: "4020"}).port, 4020);
  assert.throws(() => configFromEnv({...base, CEILING_X402_PUBLIC_URL: "http://cover.example.com"}), /https/);
  assert.equal(configured.okx?.baseUrl, "https://web3.okx.com");
  assert.equal(createFacilitator(undefined, {} as never, USDT0).kind, "mock");
  assert.equal(createFacilitator(configured.okx, {} as never, USDT0).kind, "okx");

  let signed = "";
  const lines: string[] = [];
  const log = createLogger([canary, "phrase-canary"], line => lines.push(line));
  const facilitator = new OkxFacilitator({
    apiKey: "key-id", secret: canary, passphrase: "phrase-canary", baseUrl: "https://web3.okx.com",
  }, async (url, init) => {
    const headers = init?.headers as Record<string, string>;
    signed = headers["OK-ACCESS-SIGN"];
    const expected = okxSign(canary, headers["OK-ACCESS-TIMESTAMP"], "POST", "/api/v6/pay/x402/settle", String(init?.body));
    assert.equal(signed, expected);
    assert.equal(JSON.parse(String(init?.body)).syncSettle, true);
    assert.equal(String(url), "https://web3.okx.com/api/v6/pay/x402/settle");
    log.info("settled", {url: String(url)});
    return new Response(JSON.stringify({
      code: "0",
      data: {success: true, status: "success", transaction: "0x" + "ab".repeat(32), payer, network: "eip155:196"},
    }));
  });
  const settled = await facilitator.settle(JSON.parse(Buffer.from(payment(), "base64").toString()) as PaymentPayload, requirements());
  assert.equal(settled.success, true);
  const blob = lines.join("\n") + signed;
  assert.equal(blob.includes(canary), false);
  assert.equal(blob.includes("phrase-canary"), false);
});

