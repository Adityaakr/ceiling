// Chip amounts are whole USDT cents. The vault stores token amounts in 6-decimal
// base units: one cent is 10,000 base units. Packing saturates at 65,535 cents.
// Truncating instead would turn 65,536 cents into zero and the chip could pay it.

export const CENT_BASE = 10_000n;
export const SATURATION_CENTS = 65_535;

export type PayOutcome = "Paid" | "Held" | "Refused";

export function classifyPay(chipAnswer: number, amountCents: number): PayOutcome {
  if (!Number.isInteger(chipAnswer) || chipAnswer < 0 || chipAnswer > 3) {
    throw new RangeError("Invalid chip answer");
  }
  if (!Number.isSafeInteger(amountCents) || amountCents < 1) {
    throw new RangeError("Amount must be a positive whole number of cents");
  }
  // CeilingVault pays only when the chip returns pay and the real cent amount
  // is strictly below the saturation point. Equality is not a pay.
  if (chipAnswer === 1 && amountCents < SATURATION_CENTS) return "Paid";
  if (chipAnswer === 2) return "Held";
  return "Refused";
}

export function saturateCents(cents: bigint): bigint {
  if (cents < 0n) throw new RangeError("Invalid cents");
  return cents > BigInt(SATURATION_CENTS) ? BigInt(SATURATION_CENTS) : cents;
}

/** Little-endian policy word: amount, spent, spentNew, approved, hour. Matches TapeOut.packPolicy. */
export function packPolicyInputs(
  amountCents: number,
  spentCents: bigint,
  spentNewCents: bigint,
  approved: boolean,
  hour: number,
): bigint {
  if (!Number.isSafeInteger(amountCents) || amountCents < 0) throw new RangeError("Invalid amount");
  if (!Number.isInteger(hour) || hour < 0 || hour > 23) throw new RangeError("Invalid hour");
  const amount = saturateCents(BigInt(amountCents));
  const spent = saturateCents(spentCents);
  const spentNew = saturateCents(spentNewCents);
  return amount
    | (spent << 16n)
    | (spentNew << 32n)
    | (approved ? 1n << 48n : 0n)
    | (BigInt(hour) << 49n);
}

/** Seven-byte little-endian packing of a 54-bit policy word, matching TapeOut.eval. */
export function policyInputBytes(inputs: bigint): Uint8Array {
  if (inputs < 0n || inputs >= 1n << 54n) throw new RangeError("Policy inputs do not fit in 54 bits");
  const out = new Uint8Array(7);
  let rest = inputs;
  for (let i = 0; i < out.length; i++) {
    out[i] = Number(rest & 255n);
    rest >>= 8n;
  }
  return out;
}

export function decodeChipAnswer(output: Uint8Array | string): number {
  const bytes = typeof output === "string" ? hexToBytes(output) : output;
  if (bytes.length === 0 || bytes.length > 1) throw new Error("Invalid chip output length");
  const answer = bytes[0] ?? 0;
  if (answer > 3) throw new Error("Invalid chip output bits");
  return answer;
}

function hexToBytes(hex: string): Uint8Array {
  const body = hex.startsWith("0x") ? hex.slice(2) : hex;
  if (body.length % 2 !== 0 || /[^0-9a-f]/i.test(body)) throw new Error("Invalid chip output");
  const out = new Uint8Array(body.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(body.slice(i * 2, i * 2 + 2), 16);
  return out;
}
