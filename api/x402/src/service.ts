import {getAddress, isHexString} from "ethers";
import {paymentProblems} from "./facilitator.js";
import type {Logger} from "./log.js";
import {NETWORK, SCHEME, X402_VERSION, toBaseUnits} from "./money.js";
import {HttpError, type CoverChain, type Facilitator, type PaymentPayload, type PaymentRequirements} from "./types.js";

export interface CoverInput {
  vault: string;
  certId: string;
  limit: number;
}

export interface ServiceResult {
  status: number;
  body: unknown;
  headers?: Record<string, string>;
}

interface Stored {
  status: number;
  body: unknown;
  headers?: Record<string, string>;
}

interface Assessed {
  input: CoverInput;
  premiumCents: bigint;
  premiumBase: bigint;
  requirements: PaymentRequirements;
}

export interface CoverServiceOptions {
  chain: CoverChain;
  facilitator: Facilitator;
  asset: {address: string; name: string; version: string};
  resourceUrl: string;
  maxPremiumCents: bigint;
  dailySpendCents: bigint;
  payerLimit: number;
  payerWindowMs: number;
  maxTimeoutSeconds: number;
  log: Logger;
  now?: () => Date;
}

export class CoverService {
  private readonly tail: {current: Promise<void>} = {current: Promise.resolve()};
  private readonly payments = new Map<string, Stored>();
  private readonly payers = new Map<string, number[]>();
  private spentDay = "";
  private spentCents = 0n;

  constructor(private readonly options: CoverServiceOptions) {}

  async health(): Promise<ServiceResult> {
    const chainId = await this.options.chain.chainId();
    const ok = chainId === 196n;
    return {
      status: ok ? 200 : 503,
      body: {
        ok,
        network: NETWORK,
        scheme: SCHEME,
        chainId: chainId.toString(),
        asset: this.options.asset.address,
        payTo: this.options.chain.operator(),
        facilitator: this.options.facilitator.kind,
      },
    };
  }

  async quote(query: Record<string, string | undefined>): Promise<ServiceResult> {
    try {
      const assessed = await this.assess(parseCoverInput(query), false);
      return {status: 200, body: this.quoteBody(assessed)};
    } catch (error) {
      return this.failure(error);
    }
  }

  async cover(body: unknown, paymentHeader: string | undefined): Promise<ServiceResult> {
    try {
      const input = parseCoverInput(asRecord(body));
      if (!paymentHeader) {
        const assessed = await this.assess(input, false);
        return this.challenge(assessed);
      }
      const payload = decodePayment(paymentHeader);
      const nonce = payload.payload.authorization?.nonce.toLowerCase();
      if (nonce) {
        const stored = this.payments.get(nonce);
        if (stored) return stored;
      }
      return await this.exclusive(() => this.paid(input, payload));
    } catch (error) {
      return this.failure(error);
    }
  }

  private async paid(input: CoverInput, payload: PaymentPayload): Promise<ServiceResult> {
    const earlyNonce = payload.payload?.authorization?.nonce?.toLowerCase();
    if (earlyNonce) {
      const stored = this.payments.get(earlyNonce);
      if (stored) return stored;
    }
    const assessed = await this.assess(input, true);
    const now = Math.floor(this.now().getTime() / 1000);
    const problem = paymentProblems(payload, assessed.requirements, now);
    if (problem) throw new HttpError(400, problem, "bad_payment");
    const nonce = payload.payload.authorization!.nonce.toLowerCase();
    const stored = this.payments.get(nonce);
    if (stored) return stored;

    const verified = await this.options.facilitator.verify(payload, assessed.requirements);
    if (!verified.isValid || !verified.payer) {
      throw new HttpError(402, verified.invalidReason ?? "Payment verification failed", "verify_failed");
    }
    const payer = getAddress(verified.payer);
    if (getAddress(payload.payload.authorization!.from) !== payer) {
      throw new HttpError(400, "Verified payer does not match the authorization", "payer_mismatch");
    }
    this.spendSlot(payer);

    let settled;
    try {
      settled = await this.options.facilitator.settle(payload, assessed.requirements);
    } catch (error) {
      if (error instanceof HttpError) throw error;
      this.options.log.error("settlement failed", {payer, detail: error instanceof Error ? error.message : "error"});
      throw new HttpError(502, "Settlement failed before cover was bought", "settle_failed");
    }
    if (!settled.success || !settled.transaction) {
      const status = settled.status === "timeout" ? "settlement_unconfirmed" : "settle_failed";
      const result = this.result(502, {
        error: status === "settlement_unconfirmed"
          ? "Settlement was not confirmed, so cover was not bought"
          : "Settlement failed, so cover was not bought",
        code: status,
      });
      if (status === "settlement_unconfirmed") this.payments.set(nonce, result);
      return result;
    }

    this.options.log.info("settled premium", {payer, settlementTx: settled.transaction, maxPremium: assessed.premiumBase.toString()});
    try {
      const freshCents = await this.options.chain.quoteCents(input.certId, input.limit);
      if (toBaseUnits(freshCents) > assessed.premiumBase) {
        throw new Error("Premium exceeds maxPremium");
      }
      const bought = await this.options.chain.buy(input.vault, input.certId, input.limit, assessed.premiumBase);
      this.addSpend(assessed.premiumCents);
      const body = {
        policyId: bought.policyId.toString(),
        txHash: bought.txHash,
        settlementTx: settled.transaction,
        payer,
        premiumCents: assessed.premiumCents.toString(),
        premiumBaseUnits: assessed.premiumBase.toString(),
      };
      const result = this.result(200, body, {
        "payment-response": Buffer.from(JSON.stringify({
          success: true,
          network: NETWORK,
          transaction: settled.transaction,
          payer,
          policyId: body.policyId,
          buyTransaction: bought.txHash,
        })).toString("base64"),
      });
      this.payments.set(nonce, result);
      this.options.log.info("bought cover", {policyId: body.policyId, txHash: bought.txHash, vault: input.vault});
      return result;
    } catch (error) {
      this.options.log.error("buy failed after settlement", {
        payer, settlementTx: settled.transaction, detail: error instanceof Error ? error.message : "error",
      });
      return this.refund(nonce, payer, assessed.premiumBase, error);
    }
  }

  private async refund(nonce: string, payer: string, amount: bigint, cause: unknown): Promise<ServiceResult> {
    const failure = buyFailure(cause);
    try {
      const refundTx = await this.options.chain.refund(payer, amount);
      const result = this.result(502, {
        error: failure.error,
        code: "refunded",
        reason: failure.reason,
        refundTx,
        payer,
      });
      this.payments.set(nonce, result);
      this.options.log.info("refunded premium", {payer, refundTx});
      return result;
    } catch (error) {
      const result = this.result(500, {
        error: "Cover purchase failed and the refund did not complete",
        code: "refund_failed",
        payer,
      });
      this.payments.set(nonce, result);
      this.options.log.error("refund failed", {payer, detail: error instanceof Error ? error.message : "error"});
      return result;
    }
  }

  private async assess(input: CoverInput, locked: boolean): Promise<Assessed> {
    const run = async () => {
      if (!await this.options.chain.isFactoryVault(input.vault)) {
        throw new HttpError(400, "Vault was not created by the factory", "invalid_vault");
      }
      if (!await this.options.chain.isValidCertificate(input.certId)) {
        throw new HttpError(400, "Certificate is not valid", "invalid_certificate");
      }
      let premiumCents: bigint;
      try {
        premiumCents = await this.options.chain.quoteCents(input.certId, input.limit);
      } catch {
        throw new HttpError(400, "Cover desk rejected the quote", "invalid_quote");
      }
      if (premiumCents <= 0n) throw new HttpError(400, "Cover desk rejected the quote", "invalid_quote");
      if (premiumCents > this.options.maxPremiumCents) {
        throw new HttpError(403, "Per-request premium cap exceeded", "premium_cap");
      }
      this.rollDay();
      if (this.spentCents + premiumCents > this.options.dailySpendCents) {
        throw new HttpError(403, "Daily spend cap exceeded", "daily_cap");
      }
      const reserve = toBaseUnits(BigInt(input.limit));
      const free = await this.options.chain.freeCapital();
      if (free < reserve) throw new HttpError(409, "Pool free capital is below the cover limit", "insufficient_capital");
      return {
        input,
        premiumCents,
        premiumBase: toBaseUnits(premiumCents),
        requirements: this.requirements(toBaseUnits(premiumCents)),
      };
    };
    return locked ? run() : this.exclusive(run);
  }

  private requirements(amount: bigint): PaymentRequirements {
    return {
      scheme: SCHEME,
      network: NETWORK,
      amount: amount.toString(),
      asset: this.options.asset.address,
      payTo: this.options.chain.operator(),
      maxTimeoutSeconds: this.options.maxTimeoutSeconds,
      extra: {
        name: this.options.asset.name,
        version: this.options.asset.version,
        assetTransferMethod: "eip3009",
      },
    };
  }

  private challenge(assessed: Assessed): ServiceResult {
    const body = {
      x402Version: X402_VERSION,
      error: "Payment required",
      resource: {
        url: this.options.resourceUrl,
        description: "Buy Ceiling cover for an agent vault",
        mimeType: "application/json",
      },
      ...this.quoteBody(assessed),
    };
    return this.result(402, body, {
      "payment-required": Buffer.from(JSON.stringify({
        x402Version: X402_VERSION,
        error: body.error,
        resource: body.resource,
        accepts: body.accepts,
      })).toString("base64"),
    });
  }

  private quoteBody(assessed: Assessed) {
    return {
      vault: assessed.input.vault,
      certId: assessed.input.certId,
      limitCents: assessed.input.limit,
      premiumCents: assessed.premiumCents.toString(),
      premiumBaseUnits: assessed.premiumBase.toString(),
      accepts: [assessed.requirements],
    };
  }

  private spendSlot(payer: string) {
    const now = this.now().getTime();
    const recent = (this.payers.get(payer) ?? []).filter(at => now - at < this.options.payerWindowMs);
    if (recent.length >= this.options.payerLimit) {
      this.payers.set(payer, recent);
      throw new HttpError(429, "Payer rate limit exceeded", "rate_limit");
    }
    recent.push(now);
    this.payers.set(payer, recent);
  }

  private rollDay() {
    const day = this.now().toISOString().slice(0, 10);
    if (day !== this.spentDay) {
      this.spentDay = day;
      this.spentCents = 0n;
    }
  }

  private addSpend(cents: bigint) {
    this.rollDay();
    this.spentCents += cents;
  }

  private now(): Date {
    return this.options.now?.() ?? new Date();
  }

  private exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.tail.current.then(fn, fn);
    this.tail.current = run.then(() => undefined, () => undefined);
    return run;
  }

  private result(status: number, body: unknown, headers?: Record<string, string>): ServiceResult {
    return {status, body, headers};
  }

  private failure(error: unknown): ServiceResult {
    if (error instanceof HttpError) return this.result(error.status, {error: error.message, code: error.code});
    this.options.log.error("cover request failed", {detail: error instanceof Error ? error.message : "error"});
    return this.result(500, {error: "Cover request failed", code: "internal"});
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new HttpError(400, "Expected a JSON object", "bad_request");
  }
  return value as Record<string, unknown>;
}

export function parseCoverInput(value: Record<string, unknown> | Record<string, string | undefined>): CoverInput {
  const vault = stringField(value, "vault");
  const certId = stringField(value, "certId");
  const limitRaw = value.limit;
  if (!vault || !certId || limitRaw === undefined || limitRaw === "") {
    throw new HttpError(400, "vault, certId and limit are required", "bad_request");
  }
  let parsedVault: string;
  try {
    parsedVault = getAddress(vault);
  } catch {
    throw new HttpError(400, "vault is not an address", "bad_request");
  }
  if (!isHexString(certId, 32)) throw new HttpError(400, "certId is not a bytes32", "bad_request");
  const limit = typeof limitRaw === "number" ? limitRaw : Number(limitRaw);
  if (!Number.isSafeInteger(limit) || limit <= 0 || limit > 0xffffffff) {
    throw new HttpError(400, "limit must be a cover amount in USDT cents", "bad_request");
  }
  return {vault: parsedVault, certId: certId.toLowerCase(), limit};
}

function stringField(value: Record<string, unknown> | Record<string, string | undefined>, key: string): string | undefined {
  const field = value[key];
  return typeof field === "string" ? field.trim() : undefined;
}

export function decodePayment(header: string): PaymentPayload {
  let text: string;
  try {
    text = Buffer.from(header, "base64").toString("utf8");
  } catch {
    throw new HttpError(400, "Payment header is not base64", "bad_payment");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new HttpError(400, "Payment header is not JSON", "bad_payment");
  }
  if (!parsed || typeof parsed !== "object") throw new HttpError(400, "Payment header is not JSON", "bad_payment");
  const payload = parsed as PaymentPayload;
  if (!payload.payload || typeof payload.payload !== "object") {
    throw new HttpError(400, "Payment header is missing a payload", "bad_payment");
  }
  return payload;
}

export function encodePayment(payload: PaymentPayload): string {
  return Buffer.from(JSON.stringify(payload)).toString("base64");
}

function buyFailure(cause: unknown): {reason: string; error: string} {
  const detail = cause instanceof Error ? cause.message : "";
  if (/pause/i.test(detail)) {
    return {reason: "paused", error: "Cover desk is paused; the premium was refunded"};
  }
  if (/maxpremium|premium exceeds/i.test(detail)) {
    return {reason: "max_premium", error: "Premium exceeded the quoted price; the payment was refunded"};
  }
  return {reason: "buy_failed", error: "Cover purchase failed after settlement; the premium was refunded"};
}
