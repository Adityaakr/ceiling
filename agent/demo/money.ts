import {keccak256, toUtf8Bytes, ZeroHash} from "ethers";
import {policySpec, type Policy} from "../../chips/index.js";

/** USDT0 base units in one chip cent. Contracts use 6-decimal base units; the chip uses cents. */
export const CENT_BASE = 10_000n;
/** Vault packing saturates chip inputs here. uint16 max, not a truncation. */
export const SATURATION_CENTS = 65_535n;
/** Hard ceiling for any mainnet demo send. $10. */
export const MAINNET_CAP_CENTS = 1_000n;
export const FORK_BLOCK = 77_763_195;
export const CHAIN_ID = 196;

/** Default micro-cap policy for the $20 max mainnet budget demo: capDay=$3, capTxNew=$2, holdAbove=$2.50. */
export const microCapPolicy: Policy = {
  capTx: 300,
  capTxNew: 200,
  capDay: 300,
  capDayNew: 200,
  holdAbove: 250,
  hourStart: 0,
  hourEnd: 24,
};

export const LICENCE_USD = 5_000;
export const OVERCAP_USD = 2.2;
export const ACTIVATION_USD = 2;
export const DEDUCTIBLE_CENTS = 100n;
export const OKLINK_TX = "https://www.oklink.com/x-layer/evm/tx/";

export const OUTCOMES = ["Refused", "Paid", "Held", "Released"] as const;
export type OutcomeName = (typeof OUTCOMES)[number];

export function usdToCents(usd: number): bigint {
  if (!Number.isFinite(usd) || usd <= 0 || usd > 1_000_000) throw new RangeError("Invalid dollar amount");
  const scaled = usd * 100;
  const rounded = Math.round(scaled);
  if (Math.abs(scaled - rounded) > 1e-6 || rounded <= 0) throw new RangeError("Dollar amount must use whole cents");
  return BigInt(rounded);
}

export function centsToBase(cents: bigint): bigint {
  return cents * CENT_BASE;
}

export function chipCents(cents: bigint): bigint {
  if (cents < 0n) throw new RangeError("Negative cents");
  return cents > SATURATION_CENTS ? SATURATION_CENTS : cents;
}

/**
 * Same branches as CeilingVault.pay. A saturated amount above holdAbove is Held.
 * Hold is decided before the caps, and the vault transfers only when the outcome is Paid.
 */
export function predictOutcome(
  cents: bigint,
  spent = 0n,
  spentNew = 0n,
  approved = false,
  hour = 0,
  policy: Policy = microCapPolicy,
): OutcomeName {
  const answer = policySpec(
    policy,
    Number(chipCents(cents)),
    Number(chipCents(spent)),
    Number(chipCents(spentNew)),
    approved,
    hour,
  );
  if (answer === 1 && cents < SATURATION_CENTS) return "Paid";
  if (answer === 2) return "Held";
  return "Refused";
}

/**
 * The $10 mainnet cap applies only to amounts the vault could still pay.
 * Amounts at or above 65,535 cents saturate to the hold sentinel and cannot be Paid.
 */
export function exceedsMainnetCap(cents: bigint): boolean {
  return cents < SATURATION_CENTS && cents > MAINNET_CAP_CENTS;
}

export function spokenOutcome(outcome: OutcomeName): string {
  if (outcome === "Held") return "held";
  if (outcome === "Paid") return "paid";
  if (outcome === "Released") return "released";
  return "refused";
}

export function outcomeName(index: number): OutcomeName {
  const name = OUTCOMES[index];
  if (!name) throw new Error(`Unknown vault outcome ${index}`);
  return name;
}

/** Loss is the paid activation charge ($2), not the held or refused calls. Payout is loss minus the $1 deductible ($1). */
export function settlementExpectation(vaultAfterPayments: bigint | null, activationCents = usdToCents(ACTIVATION_USD)) {
  const lossCents = activationCents;
  const payoutCents = lossCents > DEDUCTIBLE_CENTS ? lossCents - DEDUCTIBLE_CENTS : 0n;
  const payoutBaseUnits = centsToBase(payoutCents);
  return {
    executed: false as boolean,
    claimId: null as string | null,
    policyId: null as string | null,
    fileTxHash: null as string | null,
    settleTxHash: null as string | null,
    lossCents,
    deductibleCents: DEDUCTIBLE_CENTS,
    payoutCents,
    lossBaseUnits: centsToBase(lossCents),
    deductibleBaseUnits: centsToBase(DEDUCTIBLE_CENTS),
    payoutBaseUnits,
    vaultAfterClaim: vaultAfterPayments === null ? null : vaultAfterPayments + payoutBaseUnits,
    file: `ClaimsDesk.file(policyId, activationPayId, 0, ${ZeroHash})`,
    settle: "ClaimsDesk.settle(claimId)",
  };
}

export function evidenceOf(html: string): string {
  return keccak256(toUtf8Bytes(html));
}

export function dryRunHash(network: "fork" | "mainnet", html: string, payee: string, payments: {memo: string; baseUnits: bigint}[]): string {
  const body = [
    "ceiling-demo/2",
    network,
    String(CHAIN_ID),
    payee,
    ...payments.map(payment => `${payment.memo}:${payment.baseUnits}`),
    evidenceOf(html),
  ].join("\n");
  return keccak256(toUtf8Bytes(body));
}

export function oklinkTx(hash: string | null): string | null {
  return hash ? `${OKLINK_TX}${hash}` : null;
}
