export interface PaymentRequirements {
  scheme: string;
  network: string;
  amount: string;
  asset: string;
  payTo: string;
  maxTimeoutSeconds: number;
  extra: {
    name: string;
    version: string;
    assetTransferMethod: "eip3009";
  };
}

export interface Authorization {
  from: string;
  to: string;
  value: string;
  validAfter: string;
  validBefore: string;
  nonce: string;
}

export interface PaymentPayload {
  x402Version: number;
  accepted: PaymentRequirements;
  payload: {
    signature: string;
    authorization?: Authorization;
    permit2Authorization?: unknown;
  };
}

export interface Challenge {
  x402Version: 2;
  error: string;
  resource: {url: string; description: string; mimeType: string};
  accepts: PaymentRequirements[];
}

export interface VerifyResult {
  isValid: boolean;
  payer?: string;
  invalidReason?: string;
}

export interface SettleResult {
  success: boolean;
  transaction?: string;
  payer?: string;
  status?: string;
  error?: string;
}

export interface Facilitator {
  readonly kind: "mock" | "okx";
  verify(payload: PaymentPayload, requirements: PaymentRequirements): Promise<VerifyResult>;
  settle(payload: PaymentPayload, requirements: PaymentRequirements): Promise<SettleResult>;
}

export interface AssetInfo {
  address: string;
  name: string;
  version: string;
}

export interface CoverChain {
  operator(): string;
  chainId(): Promise<bigint>;
  asset(): Promise<AssetInfo>;
  isFactoryVault(vault: string): Promise<boolean>;
  isValidCertificate(certId: string): Promise<boolean>;
  quoteCents(certId: string, limit: number): Promise<bigint>;
  freeCapital(): Promise<bigint>;
  /**
   * Approve CoverDesk, then buy. `maxPremium` is the premium quoted to the payer,
   * in USDT0 base units. A higher on-chain premium or an active guardian pause reverts.
   */
  buy(vault: string, certId: string, limit: number, maxPremium: bigint): Promise<{policyId: bigint; txHash: string}>;
  refund(payer: string, amount: bigint): Promise<string>;
}

export class HttpError extends Error {
  constructor(readonly status: number, message: string, readonly code: string) {
    super(message);
    this.name = "HttpError";
  }
}
