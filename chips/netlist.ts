export type Gate = readonly [number, number];
export interface Chip {
  nIn: number;
  nOut: number;
  netlist: Uint8Array;
}

export function decode({nIn, nOut, netlist}: Chip): Gate[] {
  const count = netlist.length / 7;
  if (!Number.isInteger(nIn) || nIn < 0 || nIn > 65536 ||
      !Number.isInteger(nOut) || nOut < 1 || nOut > 65536 ||
      !Number.isInteger(count) || count < nOut || count > 100_000) {
    throw new Error("Invalid or oversized NAND netlist");
  }
  const read = (i: number) => netlist[i] * 65536 + netlist[i + 1] * 256 + netlist[i + 2];
  return Array.from({length: count}, (_, i) => {
    const offset = 7 * i;
    const a = read(offset + 1);
    const b = read(offset + 4);
    if (netlist[offset] !== 0 || Math.max(a, b) >= 2 + nIn + i) {
      throw new Error(`Invalid NAND record ${i}`);
    }
    return [a, b];
  });
}

export function pack(bits: bigint, width: number): Uint8Array {
  if (bits < 0n || bits >= 1n << BigInt(width)) throw new RangeError("Packed value overflow");
  return Uint8Array.from({length: Math.ceil(width / 8)}, (_, i) =>
    Number((bits >> BigInt(8 * i)) & 255n));
}

export function unpack(bytes: Uint8Array): bigint {
  return bytes.reduceRight((value, byte) => (value << 8n) | BigInt(byte), 0n);
}

export function simulator(chip: Chip) {
  const gates = decode(chip);
  return (input: Uint8Array) => {
    const signals = new Uint8Array(2 + chip.nIn + gates.length);
    signals[1] = 1;
    for (let i = 0; i < chip.nIn; i++) signals[i + 2] = ((input[i >> 3] ?? 0) >> (i & 7)) & 1;
    gates.forEach(([a, b], i) => { signals[2 + chip.nIn + i] = 1 ^ (signals[a] & signals[b]); });
    const out = new Uint8Array(Math.ceil(chip.nOut / 8));
    signals.subarray(-chip.nOut).forEach((bit, i) => { out[i >> 3] |= bit << (i & 7); });
    return out;
  };
}

export class Builder {
  private readonly gates: Gate[] = [];
  private readonly cache = new Map<string, number>();
  constructor(private readonly nIn: number) {}

  pins(first: number, width: number) {
    return Array.from({length: width}, (_, i) => 2 + first + i);
  }
  constant(value: number, width: number) {
    return Array.from({length: width}, (_, i) => (value >>> i) & 1);
  }
  private emit(a: number, b: number) {
    return this.nIn + 1 + this.gates.push([a, b]);
  }
  nand(a: number, b: number): number {
    if (a === 0 || b === 0) return 1;
    if (a === 1 && b === 1) return 0;
    if (a === 1) a = b;
    if (b === 1) b = a;
    const key = `${Math.min(a, b)},${Math.max(a, b)}`;
    const existing = this.cache.get(key);
    if (existing !== undefined) return existing;
    const signal = this.emit(a, b);
    this.cache.set(key, signal);
    return signal;
  }
  not(a: number) { return this.nand(a, a); }
  and(a: number, b: number) {
    if (a === 0 || b === 0) return 0;
    if (a === 1 || a === b) return b;
    if (b === 1) return a;
    return this.not(this.nand(a, b));
  }
  or(a: number, b: number) {
    if (a === 1 || b === 1) return 1;
    if (a === 0 || a === b) return b;
    if (b === 0) return a;
    return this.nand(this.not(a), this.not(b));
  }
  xor(a: number, b: number) {
    if (a === b) return 0;
    if (a === 0) return b;
    if (b === 0) return a;
    if (a === 1) return this.not(b);
    if (b === 1) return this.not(a);
    const shared = this.nand(a, b);
    return this.nand(this.nand(a, shared), this.nand(b, shared));
  }
  select(test: number, yes: number, no: number) {
    if (test === 0) return no;
    if (test === 1 || yes === no) return yes;
    if (yes === 0) return this.and(this.not(test), no);
    if (no === 0) return this.and(test, yes);
    if (yes === 1) return this.or(test, no);
    if (no === 1) return this.or(this.not(test), yes);
    return this.nand(this.nand(test, yes), this.nand(this.not(test), no));
  }
  add(a: number[], b: number[], carry = 0) {
    const sum = a.map((bit, i) => {
      const other = b[i] ?? 0;
      const different = this.xor(bit, other);
      const result = this.xor(different, carry);
      carry = this.nand(this.nand(bit, other), this.nand(different, carry));
      return result;
    });
    return [...sum, carry];
  }
  le(a: number[], b: number[]) {
    // Each more significant differing bit supersedes the lower bits.
    return a.reduce((le, bit, i) => this.select(this.xor(bit, b[i]), b[i], le), 1);
  }
  finish(outputs: number[]): Chip {
    const inverted = outputs.map(bit => this.not(bit));
    inverted.forEach(bit => this.emit(bit, bit));
    const netlist = new Uint8Array(7 * this.gates.length);
    this.gates.forEach(([a, b], i) => {
      netlist.set([0, a >>> 16, a >>> 8, a, b >>> 16, b >>> 8, b], 7 * i);
    });
    return {nIn: this.nIn, nOut: outputs.length, netlist};
  }
}
