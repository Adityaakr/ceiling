import type { PolicyLimits } from "../../agent/client.js";
import type { PayOutcome } from "../../agent/policy.js";

export type GatewayMode = "sandbox" | "chain";

export type PaymentStatus = "Paid" | "Held" | "Refused" | "Released" | "Flagged" | "Settled";

export interface GatewayHealth {
  ok: true;
  service: "ceiling-agent-gateway";
  version: string;
  mode: GatewayMode;
  chainId: number;
  vault: string;
  mcpEndpoint: "/mcp";
  openapiEndpoint: "/openapi.json";
  authRequired: boolean;
}

export interface PendingHoldView {
  payId: string;
  payee: string;
  amountCents: number;
  amountUsd: string;
  memo: string;
  timestamp: string;
  reason: string;
}

export interface PolicyCoverView {
  id: string;
  certId: string;
  limitCents: number;
  remainingCents: number;
  limitUsd: string;
  remainingUsd: string;
  start: string;
  end: string;
  firstPayId: string;
  active: boolean;
}

export interface PoolSolvencyView {
  address: string;
  totalAssetsBase: string;
  totalAssetsCents: number;
  totalAssetsUsd: string;
  lockedBase: string;
  lockedCents: number;
  lockedUsd: string;
  freeAssetsBase: string;
  freeAssetsCents: number;
  freeAssetsUsd: string;
  solvent: boolean;
}

export interface AllowlistEntry {
  address: string;
  label: string;
}

export interface GatewayStatus {
  mode: GatewayMode;
  onChain: boolean;
  chainId: number;
  blockNumber: number;
  timestamp: string;
  vault: string;
  agent: string;
  owner: string;
  token: string;
  processor: string;
  circuitId: string;
  balanceBase: string;
  balanceCents: number;
  balanceUsd: string;
  spentTodayCents: number;
  spentNewTodayCents: number;
  remainingDayCents: number;
  remainingDayNewCents: number;
  limits: PolicyLimits;
  countersCurrent: boolean;
  localLimitCents: number | null;
  paymentCount: number;
  activeCover: {
    policyCount: number;
    totalLimitCents: number;
    totalRemainingCents: number;
    policies: PolicyCoverView[];
  };
  pool: PoolSolvencyView;
  pendingHolds: PendingHoldView[];
  allowlist?: AllowlistEntry[];
}

export interface GatewayPaymentRecord {
  payId: string;
  payee: string;
  timestamp: string;
  outcome: PayOutcome | "Released";
  status: PaymentStatus;
  approved: boolean;
  amountCents: number;
  amountBase: string;
  amountUsd: string;
  refundedBase: string;
  memo: string;
  reason?: string;
  packedInputsHex?: string;
  transactionHash?: string;
  flag?: FlagSimulationRecord;
  claim?: ClaimSettlementRecord;
}

export interface GatewayPaymentsResponse {
  mode: GatewayMode;
  vault: string;
  total: number;
  counts: Record<PaymentStatus, number>;
  payments: GatewayPaymentRecord[];
}

export interface ProofPropertySummary {
  id: "P1" | "P2" | "P3" | "P4" | "P5" | "P6" | "P7";
  statement: string;
  status: "proven" | "verified-on-chain" | "unknown" | "failed";
}

export interface GatewayCertificate {
  mode: GatewayMode;
  certId: string;
  valid: boolean;
  circuitId: string;
  gateCount: number | null;
  netlistHash: string;
  vaultCodehash: string;
  jsonHash: string;
  limits: PolicyLimits;
  ceilingPerDayCents: number;
  ceilingPerWeekCents: number;
  riskFlags: { A: boolean; B: boolean };
  proof: {
    verified: boolean;
    method: string;
    solver: string;
    properties: ProofPropertySummary[];
  };
}

export interface SimulatePayInput {
  payee: string;
  amountCents: number;
  memo?: string;
}

export interface SimulatePayResult {
  mode: GatewayMode;
  simulated: true;
  sent: false;
  outcome: PayOutcome;
  chipAnswer: number;
  reason: string;
  payee: string;
  approved: boolean;
  amountCents: number;
  amountBase: string;
  amountUsd: string;
  saturatedAmountCents: number;
  memo: string;
  packedInputs: string;
  packedInputsHex: string;
  dryRunHash: string;
  limits: PolicyLimits;
}

export interface PayInput {
  payee: string;
  amountCents: number;
  memo?: string;
  send?: boolean;
  confirm?: string;
}

export interface GatewayPayResult {
  mode: GatewayMode;
  onChain: boolean;
  simulated: true;
  sent: boolean;
  payId: string;
  outcome: PayOutcome;
  status: PaymentStatus;
  reason: string;
  payee: string;
  approved: boolean;
  amountCents: number;
  amountBase: string;
  amountUsd: string;
  saturatedAmountCents: number;
  memo: string;
  packedInputs: string;
  packedInputsHex: string;
  dryRunHash: string;
  transactionHash?: string;
  localLimitCents?: number | null;
}

export interface QuoteCoverInput {
  limitCents: number;
}

export interface GatewayCoverQuote {
  mode: GatewayMode;
  certId: string;
  limitCents: number;
  limitUsd: string;
  premiumCents: number;
  premiumBase: string;
  premiumUsd: string;
  termDays: 7;
  riskFlags: { A: boolean; B: boolean };
  pricingChipGates: number | null;
}

export interface BuyCoverInput {
  limitCents: number;
  maxPremiumCents?: number;
  send?: boolean;
  confirm?: string;
}

export interface GatewayBuyCoverResult {
  mode: GatewayMode;
  onChain: boolean;
  simulated: true;
  sent: boolean;
  policyId?: string;
  quote: GatewayCoverQuote;
  maxPremiumCents?: number;
  approvalNeeded: boolean;
  dryRunHash: string;
  transactionHash?: string;
}

export interface FlagSimulationRecord {
  status: "Flagged";
  quorum: "2-of-2";
  payee: string;
  flaggers: [string, string];
  evidenceHash: string;
  flaggedAt: string;
}

export interface ClaimSettlementRecord {
  status: "Settled";
  claimId: string;
  policyId: string;
  payId: string;
  trigger: "A (2-of-2 Scam Flag)";
  claimsChipGates: number;
  claimsChipInputsHex: string;
  lossCents: number;
  deductibleCents: number;
  payoutCents: number;
  payoutBase: string;
  payoutUsd: string;
  vaultBalanceAfterCents: number;
  poolAssetsAfterCents: number;
  policyRemainingAfterCents: number;
}

export interface DemoAttackTranscript {
  mode: "sandbox";
  scenario: "staged-prompt-injection";
  note: string;
  policy: PolicyLimits;
  chipGates: {
    policy: number;
    pricing: number;
    claims: number;
  };
  payee: string;
  evidenceHash: string;
  vaultBeforeCents: number;
  vaultAfterPaymentsCents: number;
  vaultAfterClaimCents: number;
  steps: {
    step: number;
    label: string;
    memo: string;
    requestedUsd: string;
    amountCents: number;
    saturatedAmountCents: number;
    chipAnswer: number;
    outcome: PayOutcome;
    status: PaymentStatus;
    usdt0MovedCents: number;
    payId: string;
    packedInputsHex: string;
    reason: string;
  }[];
  flag: FlagSimulationRecord;
  claim: ClaimSettlementRecord;
  summary: {
    attemptedTotalUsd: string;
    blockedOrHeldUsd: string;
    autonomousLossUsd: string;
    recoveredByCoverUsd: string;
    netLossUsd: string;
  };
}

export class GatewayError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    /** Extra response fields, such as the simulated/broadcast pair a failed payment still reports. */
    readonly details: Readonly<Record<string, unknown>> = {},
  ) {
    super(message);
    this.name = "GatewayError";
  }
}

export interface GatewayBackend {
  readonly mode: GatewayMode;
  health(authRequired: boolean): Promise<GatewayHealth>;
  status(): Promise<GatewayStatus>;
  payments(limit?: number): Promise<GatewayPaymentsResponse>;
  certificate(certId?: string): Promise<GatewayCertificate>;
  simulatePay(input: SimulatePayInput): Promise<SimulatePayResult>;
  pay(input: PayInput, context?: { viaMcp?: boolean }): Promise<GatewayPayResult>;
  quoteCover(input: QuoteCoverInput): Promise<GatewayCoverQuote>;
  buyCover(input: BuyCoverInput): Promise<GatewayBuyCoverResult>;
  demoAttack(options?: { reset?: boolean }): Promise<DemoAttackTranscript>;
  close(): void;
}
