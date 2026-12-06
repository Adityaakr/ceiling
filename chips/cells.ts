import { Builder, type Chip } from "./netlist.js";

function combinational(nIn: number, build: (builder: Builder) => number[]): Chip {
  const builder = new Builder(nIn);
  return builder.finish(build(builder));
}

/** 16-bit adder. Inputs are two 16-bit words; outputs are the 16-bit sum and the carry. */
export const adder16: Chip = combinational(32, builder =>
  builder.add(builder.pins(0, 16), builder.pins(16, 16)));

/** Unsigned `<=` of two 16-bit words. One output bit. */
export const le16: Chip = combinational(32, builder =>
  [builder.le(builder.pins(0, 16), builder.pins(16, 16))]);

/** Unsigned `<=` of two 5-bit words. Used for the hour window. */
export const le5: Chip = combinational(10, builder =>
  [builder.le(builder.pins(0, 5), builder.pins(5, 5))]);

export const cellShapes = {
  adder16: {nIn: 32, nOut: 17},
  le16: {nIn: 32, nOut: 1},
  le5: {nIn: 10, nOut: 1},
} as const;

export function adder16Spec(left: number, right: number): number {
  return (left + right) & 0x1ffff;
}

export function le16Spec(left: number, right: number): boolean {
  return (left & 0xffff) <= (right & 0xffff);
}

export function le5Spec(left: number, right: number): boolean {
  return (left & 31) <= (right & 31);
}
