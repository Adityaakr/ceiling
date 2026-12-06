import { hexlify } from "ethers";
import { init, type BitVec as BitVector } from "z3-solver";
import { decode, flatten, hasRef, pack, policyParams, type Chip, type Policy, type RefResolver } from "../chips/index.js";

export const propertyNames = ["P1", "P2", "P3", "P4", "P5", "P6"] as const;
let z3: ReturnType<typeof init> | undefined;

export async function prove(chip: Chip, params: Policy, resolveRef?: RefResolver) {
  const p = policyParams(params);
  if (chip.nIn !== 54 || chip.nOut !== 2) throw new Error("Expected Ceiling policy pins");
  const ref = hasRef(chip.netlist);
  const gates = decode(ref ? flatten(chip, resolveRef) : chip);
  const { Context, getVersionString } = await (z3 ??= init());
  const { Bool, BitVec, If, And, Not, Or, Solver } = new Context("ceiling");
  const solver = new Solver();
  solver.set("timeout", ref ? 60_000 : 10_000);
  const inputs = Array.from({length: 54}, (_, i) => Bool.const(`i${i}`));
  const signals = [Bool.val(false), Bool.val(true), ...inputs];
  for (const [a, b] of gates) {
    const gate = Bool.const(`s${signals.length}`);
    solver.add(gate.eq(Not(And(signals[a], signals[b]))));
    signals.push(gate);
  }
  const [pay, hold] = signals.slice(-2);
  const number = (start: number, bits: number, width = bits) =>
    inputs.slice(start, start + bits).reduce<BitVector<number, "ceiling">>((sum, bit, i) =>
      sum.or(If(bit, BitVec.val(1 << i, width), BitVec.val(0, width))), BitVec.val(0, width));
  const amount = number(0, 16, 17);
  const spent = number(16, 16, 17);
  const spentNew = number(32, 16, 17);
  const hour = number(49, 5);
  const unapproved = Not(inputs[48]);
  const violations = [
    And(pay, amount.ugt(p.capTx)),
    And(pay, spent.add(amount).ugt(p.capDay)),
    And(pay, unapproved, spentNew.add(amount).ugt(p.capDayNew)),
    And(pay, unapproved, amount.ugt(p.capTxNew)),
    And(pay, Or(hour.ult(p.hourStart), hour.uge(p.hourEnd))),
    And(pay, hold),
  ];
  const properties = {} as Record<typeof propertyNames[number], "proven" | "unknown" | {counterexample: string}>;
  for (const [i, name] of propertyNames.entries()) {
    const result = await solver.check(violations[i]);
    if (result !== "sat") {
      properties[name] = result === "unsat" ? "proven" : "unknown";
      continue;
    }
    const model = solver.model();
    const packed = inputs.reduce((value, bit, index) =>
      model.eval(bit, true).sexpr() === "true" ? value | (1n << BigInt(index)) : value, 0n);
    properties[name] = {counterexample: hexlify(pack(packed, 54))};
  }
  return {properties, solver: `z3 ${getVersionString()}`};
}
