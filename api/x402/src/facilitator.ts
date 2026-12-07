import {createHmac} from "node:crypto";
import {Contract, JsonRpcSigner, getAddress, type JsonRpcProvider} from "ethers";
import type {OkxCreds} from "./config.js";
import {CHAIN_ID, NETWORK, SCHEME, X402_VERSION} from "./money.js";
import type {Facilitator, PaymentPayload, PaymentRequirements, SettleResult, VerifyResult} from "./types.js";
import {HttpError} from "./types.js";

const erc20 = [
  "function transfer(address to, uint256 amount) returns (bool)",
  "function balanceOf(address account) view returns (uint256)",
];

export function okxSign(secret: string, timestamp: string, method: string, path: string, body: string): string {
  return createHmac("sha256", secret).update(`${timestamp}${method}${path}${body}`).digest("base64");
}

function sameAddress(left: string, right: string): boolean {
  try {
    return getAddress(left) === getAddress(right);
  } catch {
    return false;
  }
}

/** Structural checks shared by the service and the mock. OKX repeats them cryptographically. */
export function paymentProblems(payload: PaymentPayload, requirements: PaymentRequirements, nowSeconds: number): string | undefined {
  if (payload.x402Version !== X402_VERSION) return "Unsupported x402 version";
  if (payload.payload.permit2Authorization) return "Permit2 payments are not accepted";
  const accepted = payload.accepted;
  if (!accepted || accepted.scheme !== SCHEME || accepted.network !== NETWORK) return "Payment does not match the exact X Layer requirement";
  if (accepted.amount !== requirements.amount) return "Payment amount does not match the quote";
  if (!sameAddress(accepted.asset, requirements.asset) || !sameAddress(accepted.payTo, requirements.payTo)) {
    return "Payment asset or recipient does not match the requirement";
  }
  if (accepted.extra?.assetTransferMethod && accepted.extra.assetTransferMethod !== "eip3009") {
    return "Only EIP-3009 exact payments are accepted";
  }
  const authorization = payload.payload.authorization;
  if (!authorization) return "Missing EIP-3009 authorization";
  if (!/^0x[0-9a-fA-F]{130}$/.test(payload.payload.signature)) return "Missing EIP-3009 signature";
  if (!/^0x[0-9a-fA-F]{64}$/.test(authorization.nonce)) return "Payment nonce must be 32 bytes";
  if (!sameAddress(authorization.to, requirements.payTo)) return "Authorization recipient does not match payTo";
  if (authorization.value !== requirements.amount) return "Authorization value does not match the quote";
  let validAfter: bigint;
  let validBefore: bigint;
  try {
    validAfter = BigInt(authorization.validAfter);
    validBefore = BigInt(authorization.validBefore);
  } catch {
    return "Authorization window is not a unix timestamp";
  }
  const now = BigInt(nowSeconds);
  if (validAfter > now) return "Authorization is not valid yet";
  if (validBefore <= now) return "Authorization has expired";
  if (validBefore > now + BigInt(requirements.maxTimeoutSeconds)) return "Authorization window is too long";
  try {
    getAddress(authorization.from);
  } catch {
    return "Authorization payer is not an address";
  }
  return undefined;
}

export class MockFacilitator implements Facilitator {
  readonly kind = "mock" as const;
  /** Test hook. Runs after the USDT0 transfer and before settle returns. */
  afterSettle?: () => Promise<void>;
  private readonly used = new Set<string>();

  constructor(private readonly provider: JsonRpcProvider, private readonly asset: string) {}

  async verify(payload: PaymentPayload, requirements: PaymentRequirements): Promise<VerifyResult> {
    const problem = paymentProblems(payload, requirements, Math.floor(Date.now() / 1000));
    if (problem) return {isValid: false, invalidReason: problem};
    return {isValid: true, payer: getAddress(payload.payload.authorization!.from)};
  }

  async settle(payload: PaymentPayload, requirements: PaymentRequirements): Promise<SettleResult> {
    const problem = paymentProblems(payload, requirements, Math.floor(Date.now() / 1000));
    const authorization = payload.payload.authorization;
    if (problem || !authorization) return {success: false, status: "failed", error: problem ?? "invalid_payment"};
    const nonce = authorization.nonce.toLowerCase();
    if (this.used.has(nonce)) return {success: false, status: "failed", error: "nonce_already_settled"};
    const payer = getAddress(authorization.from);
    const payTo = getAddress(requirements.payTo);
    try {
      await this.provider.send("anvil_impersonateAccount", [payer]);
      await this.provider.send("anvil_setBalance", [payer, "0x3635c9adc5dea0000"]);
      const signer = new JsonRpcSigner(this.provider, payer);
      const token = new Contract(this.asset, erc20, signer);
      const tx = await token.transfer(payTo, BigInt(authorization.value));
      const receipt = await tx.wait();
      if (!receipt || receipt.status !== 1) return {success: false, status: "failed", payer, error: "transfer_failed"};
      this.used.add(nonce);
      if (this.afterSettle) await this.afterSettle();
      return {success: true, status: "success", transaction: receipt.hash, payer};
    } catch {
      return {success: false, status: "failed", payer, error: "transfer_failed"};
    } finally {
      await this.provider.send("anvil_stopImpersonatingAccount", [payer]).catch(() => undefined);
    }
  }
}

interface OkxEnvelope {
  code?: string | number;
  data?: {
    isValid?: boolean;
    payer?: string;
    invalidReason?: string | null;
    success?: boolean;
    transaction?: string | null;
    status?: string;
    errorReason?: string | null;
    network?: string;
  };
}

export class OkxFacilitator implements Facilitator {
  readonly kind = "okx" as const;

  constructor(
    private readonly creds: {apiKey: string; secret: string; passphrase: string; baseUrl: string},
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async verify(payload: PaymentPayload, requirements: PaymentRequirements): Promise<VerifyResult> {
    const data = await this.post("/api/v6/pay/x402/verify", {
      x402Version: X402_VERSION,
      paymentPayload: payload,
      paymentRequirements: requirements,
    });
    return {
      isValid: data.isValid === true,
      payer: data.payer,
      invalidReason: data.invalidReason ?? undefined,
    };
  }

  async settle(payload: PaymentPayload, requirements: PaymentRequirements): Promise<SettleResult> {
    const data = await this.post("/api/v6/pay/x402/settle", {
      x402Version: X402_VERSION,
      paymentPayload: payload,
      paymentRequirements: requirements,
      syncSettle: true,
    });
    const confirmed = data.success === true && data.status === "success" && typeof data.transaction === "string"
      && data.transaction.startsWith("0x");
    return {
      success: confirmed,
      transaction: data.transaction ?? undefined,
      payer: data.payer,
      status: data.status,
      error: data.errorReason ?? undefined,
    };
  }

  private async post(path: string, body: unknown) {
    const payload = JSON.stringify(body);
    const timestamp = new Date().toISOString();
    const response = await this.fetchImpl(`${this.creds.baseUrl}${path}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "OK-ACCESS-KEY": this.creds.apiKey,
        "OK-ACCESS-SIGN": okxSign(this.creds.secret, timestamp, "POST", path, payload),
        "OK-ACCESS-PASSPHRASE": this.creds.passphrase,
        "OK-ACCESS-TIMESTAMP": timestamp,
      },
      body: payload,
    });
    const text = await response.text();
    let parsed: OkxEnvelope;
    try {
      parsed = JSON.parse(text) as OkxEnvelope;
    } catch {
      throw new HttpError(502, "OKX facilitator returned an unreadable response", "facilitator_error");
    }
    if (!response.ok || String(parsed.code) !== "0" || !parsed.data) {
      throw new HttpError(502, "OKX facilitator rejected the request", "facilitator_error");
    }
    if (parsed.data.network && parsed.data.network !== NETWORK) {
      throw new HttpError(502, "OKX facilitator settled on an unexpected network", "facilitator_error");
    }
    return parsed.data;
  }
}

export function createFacilitator(okx: OkxCreds | undefined, provider: JsonRpcProvider, asset: string): Facilitator {
  if (okx) return new OkxFacilitator(okx);
  return new MockFacilitator(provider, asset);
}

export function assertChain(chainId: bigint) {
  if (chainId !== BigInt(CHAIN_ID)) throw new HttpError(503, "Cover service is bound to X Layer (eip155:196)", "wrong_network");
}
