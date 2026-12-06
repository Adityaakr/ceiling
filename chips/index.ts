import { Builder, pack, type Chip } from "./netlist.js";
import { cellShapes } from "./cells.js";
export * from "./netlist.js";
export * from "./cells.js";

export interface CellRef {
  cpu: string;
  id: bigint;
  nIn: number;
  nOut: number;
}

export interface PolicyCells {
  adder16: CellRef;
  le16: CellRef;
  le5: CellRef;
}

export interface Policy {
  capTx: number;
  capTxNew: number;
  capDay: number;
  capDayNew: number;
  holdAbove: number;
  hourStart: number;
  hourEnd: number;
}

export const demoPolicy: Policy = {
  capTx: 1500, capTxNew: 500, capDay: 2000, capDayNew: 500,
  holdAbove: 1000, hourStart: 0, hourEnd: 24,
};

export function policyParams(value: Policy): Policy {
  const {capTx, capTxNew, capDay, capDayNew, holdAbove, hourStart, hourEnd} = value;
  for (const cap of [capTx, capTxNew, capDay, capDayNew, holdAbove]) {
    if (!Number.isInteger(cap) || cap < 0 || cap >= 65535) throw new RangeError("Invalid policy cap");
  }
  if (!Number.isInteger(hourStart) || !Number.isInteger(hourEnd) ||
      hourStart < 0 || hourEnd > 24 || hourStart > hourEnd) throw new RangeError("Invalid hours");
  return {capTx, capTxNew, capDay, capDayNew, holdAbove, hourStart, hourEnd};
}

export function compilePolicy(params: Policy) {
  const p = policyParams(params);
  const b = new Builder(54);
  const amount = b.pins(0, 16);
  const spent = b.pins(16, 16);
  const spentNew = b.pins(32, 16);
  const [approved] = b.pins(48, 1);
  const hour = b.pins(49, 5);
  const le = (bits: number[], cap: number) => b.le(bits, b.constant(cap, bits.length));
  const newOk = b.and(le(amount, p.capTxNew), le(b.add(spentNew, amount), p.capDayNew));
  const capOk = b.and(b.and(le(amount, p.capTx), le(b.add(spent, amount), p.capDay)),
    b.or(approved, newOk));
  const active = p.hourEnd === 0 ? 0 :
    b.and(b.le(b.constant(p.hourStart, 5), hour), le(hour, p.hourEnd - 1));
  const belowHold = le(amount, p.holdAbove);
  return b.finish([b.and(active, b.and(capOk, belowHold)), b.and(active, b.not(belowHold))]);
}

/** Same function as `compilePolicy`, with each adder and comparator called through REF. Caps are constant signals. */
export function compilePolicyRef(params: Policy, cells: PolicyCells): Chip {
  const p = policyParams(params);
  const expect = (cell: CellRef, shape: {nIn: number; nOut: number}, name: string) => {
    if (cell.nIn !== shape.nIn || cell.nOut !== shape.nOut) throw new Error(`Unexpected ${name} shape`);
  };
  expect(cells.adder16, cellShapes.adder16, "adder16");
  expect(cells.le16, cellShapes.le16, "le16");
  expect(cells.le5, cellShapes.le5, "le5");
  const b = new Builder(54);
  const amount = b.pins(0, 16);
  const spent = b.pins(16, 16);
  const spentNew = b.pins(32, 16);
  const [approved] = b.pins(48, 1);
  const hour = b.pins(49, 5);
  const le16 = (left: number[], right: number[]) => b.ref(cells.le16, [...left, ...right])[0];
  const le5 = (left: number[], right: number[]) => b.ref(cells.le5, [...left, ...right])[0];
  const add16 = (left: number[], right: number[]) => b.ref(cells.adder16, [...left, ...right]);
  const under = (bits: number[], cap: number) => le16(bits, b.constant(cap, 16));
  // The adder's 17th bit is the carry. A cap fits in 16 bits, so a carry means the sum is above it.
  const sumUnder = (left: number[], right: number[], cap: number) => {
    const sum = add16(left, right);
    return b.and(b.not(sum[16]), le16(sum.slice(0, 16), b.constant(cap, 16)));
  };
  const newOk = b.and(under(amount, p.capTxNew), sumUnder(spentNew, amount, p.capDayNew));
  const capOk = b.and(b.and(under(amount, p.capTx), sumUnder(spent, amount, p.capDay)),
    b.or(approved, newOk));
  const active = p.hourEnd === 0 ? 0 :
    b.and(le5(b.constant(p.hourStart, 5), hour), le5(hour, b.constant(p.hourEnd - 1, 5)));
  const belowHold = under(amount, p.holdAbove);
  return b.finish([b.and(active, b.and(capOk, belowHold)), b.and(active, b.not(belowHold))]);
}

export function policySpec(p: Policy, amount: number, spent: number, spentNew: number,
  approved: boolean, hour: number) {
  if (hour < p.hourStart || hour >= p.hourEnd) return 0;
  if (amount > p.holdAbove) return 2;
  return Number(amount <= p.capTx && amount + spent <= p.capDay &&
    (approved || (amount <= p.capTxNew && amount + spentNew <= p.capDayNew)));
}

export function packPolicy(amount: number, spent: number, spentNew: number, approved: boolean, hour: number) {
  const money = (value: number) => {
    if (!Number.isSafeInteger(value) || value < 0) throw new RangeError("Invalid cents");
    return BigInt(Math.min(value, 65535));
  };
  if (!Number.isInteger(hour) || hour < 0 || hour > 31) throw new RangeError("Invalid hour bits");
  return pack(money(amount) | money(spent) << 16n | money(spentNew) << 32n |
    BigInt(approved) << 48n | BigInt(hour) << 49n, 54);
}

export function pricingSpec(limit: number, a: boolean, b: boolean) {
  return Math.max(50, (limit >>> 7) + (Number(a) + Number(b)) * (limit >>> 8));
}

export function compilePricing() {
  const b = new Builder(22);
  const base = [...b.pins(7, 13), 0];
  const surcharge = b.pins(8, 12);
  const [a, premiumB] = b.pins(20, 2);
  const subtotal = b.add(base, surcharge.map(bit => b.and(a, bit))).slice(0, 14);
  const total = b.add(subtotal, surcharge.map(bit => b.and(premiumB, bit))).slice(0, 14);
  const minimum = b.constant(50, 14);
  const useMinimum = b.le(total, minimum);
  return b.finish([...total.map((bit, i) => b.select(useMinimum, minimum[i], bit)), 0, 0]);
}

export function claimsSpec(loss: number, trigger: boolean, remaining: number, facts: number) {
  const eligible = (facts & 3) === 3 && (trigger ? (facts & 120) === 120 : (facts & 4) !== 0);
  const base = trigger ? loss >>> 1 : loss;
  return eligible ? Math.min(Math.max(base - 100, 0), remaining) : 0;
}

export function compileClaims() {
  const b = new Builder(44);
  const loss = b.pins(0, 16);
  const [trigger] = b.pins(16, 1);
  const remaining = b.pins(17, 20);
  const [paid, inTerm, flagged, ...review] = b.pins(37, 7);
  const eligible = b.and(b.and(paid, inTerm),
    b.select(trigger, review.reduce((ok, fact) => b.and(ok, fact), 1), flagged));
  const base = loss.map((bit, i) => b.select(trigger, loss[i + 1] ?? 0, bit));
  const deduction = b.add(base, b.constant(65536 - 100, 16));
  const useLoss = b.le([...deduction.slice(0, 16), 0, 0, 0, 0], remaining);
  const pay = b.and(eligible, deduction[16]);
  return b.finish(loss.map((_, i) => b.and(pay, b.select(useLoss, deduction[i], remaining[i]))));
}
