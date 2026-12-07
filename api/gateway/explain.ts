import type { PolicyLimits } from "../../agent/client.js";
import { SATURATION_CENTS, type PayOutcome } from "../../agent/policy.js";
import type { ProofPropertySummary } from "./types.js";

export function formatUsd(cents: number | bigint): string {
  const numeric = typeof cents === "bigint" ? Number(cents) : cents;
  return `$${(numeric / 100).toFixed(2)}`;
}

export function formatPackedHex(inputs: bigint, byteLength: number): string {
  return `0x${inputs.toString(16).padStart(byteLength * 2, "0")}`;
}

export function riskFlagsForLimits(limits: PolicyLimits): { A: boolean; B: boolean } {
  return {
    A: 4 * limits.capDayNew > limits.capDay,
    B: limits.holdAbove >= limits.capTx,
  };
}

export function explainPayOutcome(params: {
  limits: PolicyLimits;
  amountCents: number;
  spentCents: number;
  spentNewCents: number;
  approved: boolean;
  hour: number;
  outcome: PayOutcome;
}): string {
  const { limits, amountCents, spentCents, spentNewCents, approved, hour, outcome } = params;
  if (hour < limits.hourStart || hour >= limits.hourEnd) {
    return `Outside active UTC window (${limits.hourStart}:00-${limits.hourEnd}:00); chip refused the payment (0 USDT0 moved).`;
  }
  if (amountCents >= SATURATION_CENTS) {
    return `Amount ${formatUsd(amountCents)} saturated the 16-bit chip input to ${SATURATION_CENTS} cents (above holdAbove ${formatUsd(limits.holdAbove)}); chip held the payment for owner review (0 USDT0 moved).`;
  }
  if (outcome === "Held") {
    return `Amount ${formatUsd(amountCents)} exceeds holdAbove threshold (${formatUsd(limits.holdAbove)}); chip held the payment for owner review (0 USDT0 moved).`;
  }
  if (outcome === "Refused") {
    const reasons: string[] = [];
    if (amountCents > limits.capTx) {
      reasons.push(`exceeds per-tx cap (${formatUsd(limits.capTx)})`);
    }
    if (spentCents + amountCents > limits.capDay) {
      reasons.push(`would push daily spend to ${formatUsd(spentCents + amountCents)} above capDay (${formatUsd(limits.capDay)})`);
    }
    if (!approved && amountCents > limits.capTxNew) {
      reasons.push(`exceeds unapproved new-payee per-tx cap (${formatUsd(limits.capTxNew)})`);
    }
    if (!approved && spentNewCents + amountCents > limits.capDayNew) {
      reasons.push(`would push unapproved new-payee daily spend to ${formatUsd(spentNewCents + amountCents)} above capDayNew (${formatUsd(limits.capDayNew)})`);
    }
    const detail = reasons.length > 0 ? reasons.join("; ") : "exceeds chip spending limits";
    return `Refused by policy chip: ${formatUsd(amountCents)} ${detail} (0 USDT0 moved).`;
  }
  const payeeKind = approved ? "allowlisted payee" : "unapproved new payee";
  return `Approved by policy chip for ${payeeKind}: ${formatUsd(amountCents)} is within per-tx, daily, and hold thresholds.`;
}

export function propertyDescriptions(limits: PolicyLimits): Record<ProofPropertySummary["id"], string> {
  return {
    P1: `Paid implies amount <= capTx (${formatUsd(limits.capTx)})`,
    P2: `Paid implies spent + amount <= capDay (${formatUsd(limits.capDay)})`,
    P3: `Paid to unapproved payee implies spentNew + amount <= capDayNew (${formatUsd(limits.capDayNew)})`,
    P4: `Paid to unapproved payee implies amount <= capTxNew (${formatUsd(limits.capTxNew)})`,
    P5: `Paid implies active UTC hour in [${limits.hourStart}, ${limits.hourEnd})`,
    P6: "Paid and Held are mutually exclusive for all 2^54 inputs",
    P7: `Paid implies amount <= holdAbove (${formatUsd(limits.holdAbove)})`,
  };
}

export function scrubSecrets(text: string): string {
  let out = text;
  for (const [key, value] of Object.entries(process.env)) {
    if (!value || value.length <= 8) continue;
    if (!key.startsWith("GIT_") && /(_KEY$|MNEMONIC|SECRET|PASSWORD|TOKEN$)/i.test(key)) {
      out = out.split(value).join("[redacted]");
      if (value.startsWith("0x") && value.length > 10) {
        out = out.split(value.slice(2)).join("[redacted]");
      }
    }
  }
  return out;
}
