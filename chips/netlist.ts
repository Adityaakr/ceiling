export type Gate = readonly [number, number];
export interface Chip {
  nIn: number;
  nOut: number;
  netlist: Uint8Array;
}

export interface Nand {
  kind: "nand";
  a: number;
  b: number;
}
export interface Ref {
  kind: "ref";
  cpu: string;
  id: bigint;
  nOuts: number;
  ins: number[];
}
export type Element = Nand | Ref;

export interface ResolvedRef {
  nIn: number;
  nOut: number;
  nState?: number;
}

/** `cpu#id`, with the processor address in lowercase. */
export type RefResolver = Map<string, Chip> | ((cpu: string, id: bigint) => Chip | undefined);

export const maxRefDepth = 16;
export const maxClosureGates = 100_000;

export function refKey(cpu: string, id: bigint): string {
  return `${normalizeCpu(cpu)}#${id.toString()}`;
}

export function normalizeCpu(cpu: string): string {
  const body = cpu.toLowerCase().replace(/^0x/, "");
  if (!/^[0-9a-f]{40}$/.test(body)) throw new Error("Invalid REF processor address");
  return "0x" + body;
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

export function encodeRef({cpu, id, ins, nOuts}: {cpu: string; id: bigint; ins: number[]; nOuts: number}): Uint8Array {
  if (!Number.isInteger(ins.length) || ins.length > 255 || !Number.isInteger(nOuts) || nOuts < 1 || nOuts > 255) {
    throw new Error("REF: pin mismatch");
  }
  if (id < 0n || id > 0xffffffffffffffffn) throw new RangeError("REF circuit id does not fit in 64 bits");
  const out = new Uint8Array(31 + 3 * ins.length);
  out[0] = 0x02;
  out.set(cpuBytes(cpu), 1);
  let remaining = id;
  for (let i = 7; i >= 0; i--) {
    out[21 + i] = Number(remaining & 255n);
    remaining >>= 8n;
  }
  out[29] = ins.length;
  out[30] = nOuts;
  ins.forEach((signal, index) => {
    if (!Number.isInteger(signal) || signal < 0 || signal >= 1 << 24) throw new Error("REF: future signal");
    const at = 31 + 3 * index;
    out[at] = signal >>> 16;
    out[at + 1] = signal >>> 8;
    out[at + 2] = signal;
  });
  return out;
}

/** Parses NAND and REF records. LATCH (`0x01`) is rejected. Pass `resolve` to check TAP-02 pin counts. */
export function decodeElements(chip: Chip, resolve?: (cpu: string, id: bigint) => ResolvedRef | undefined): Element[] {
  const {nIn, nOut, netlist} = chip;
  if (!Number.isInteger(nIn) || nIn < 0 || nIn > 65536 || !Number.isInteger(nOut) || nOut < 1 || nOut > 65536) {
    throw new Error("nIn/nOut out of range");
  }
  const elements: Element[] = [];
  let offset = 0;
  let next = 2 + nIn;
  const take = (size: number) => {
    if (offset + size > netlist.length) throw new Error(`truncated record at byte ${offset}`);
    const slice = netlist.subarray(offset, offset + size);
    offset += size;
    return slice;
  };
  const u24 = () => {
    const bytes = take(3);
    return bytes[0] * 65536 + bytes[1] * 256 + bytes[2];
  };
  while (offset < netlist.length) {
    const opAt = offset;
    const op = take(1)[0];
    if (op === 0x00) {
      const a = u24();
      const b = u24();
      if (Math.max(a, b) >= next) throw new Error(`NAND: future signal ${Math.max(a, b)}`);
      elements.push({kind: "nand", a, b});
      next += 1;
    } else if (op === 0x01) {
      throw new Error("LATCH records are not supported");
    } else if (op === 0x02) {
      const cpu = normalizeCpu([...take(20)].map(byte => byte.toString(16).padStart(2, "0")).join(""));
      let id = 0n;
      for (const byte of take(8)) id = (id << 8n) | BigInt(byte);
      const nIns = take(1)[0];
      const nOuts = take(1)[0];
      const ins: number[] = [];
      for (let i = 0; i < nIns; i++) {
        const signal = u24();
        if (signal >= next) throw new Error(`REF: future signal ${signal}`);
        ins.push(signal);
      }
      const target = resolve?.(cpu, id);
      if (resolve) {
        if (!target) throw new Error("REF: target not a registered CPU");
        if (target.nIn !== nIns || target.nOut !== nOuts) throw new Error("REF: pin mismatch");
        if ((target.nState ?? 0) > 1 << 24) throw new Error("REF size");
      }
      elements.push({kind: "ref", cpu, id, nOuts, ins});
      next += nOuts;
    } else {
      throw new Error(`unknown opcode 0x${op.toString(16).padStart(2, "0")} at byte ${opAt}`);
    }
    if (next > 1 << 24) throw new Error("more than 2^24 signals");
  }
  if (next < 2 + nIn + nOut) throw new Error("too few signals for outputs");
  return elements;
}

export function hasRef(netlist: Uint8Array): boolean {
  let offset = 0;
  while (offset < netlist.length) {
    const op = netlist[offset];
    if (op === 0x02) return true;
    if (op === 0x00) {
      if (offset + 7 > netlist.length) return false;
      offset += 7;
      continue;
    }
    return false;
  }
  return false;
}

export function topLevelNandCount(chip: Chip): number {
  return decodeElements(chip).reduce((count, element) => count + (element.kind === "nand" ? 1 : 0), 0);
}

export function closureGateCount(chip: Chip, resolveRef?: RefResolver): number {
  const resolve = asResolver(resolveRef);
  const stack = new Set<string>();
  const walk = (current: Chip, depth: number): number => {
    if (depth > maxRefDepth) throw new Error("REF depth exceeds 16");
    const elements = decodeElements(current, resolve && ((cpu, id) => {
      const child = resolve(cpu, id);
      return child && {nIn: child.nIn, nOut: child.nOut, nState: 0};
    }));
    let gates = 0;
    for (const element of elements) {
      if (element.kind === "nand") {
        gates += 1;
        continue;
      }
      const key = refKey(element.cpu, element.id);
      if (stack.has(key)) throw new Error("REF cycle");
      const child = resolve?.(element.cpu, element.id);
      if (!child) throw new Error("REF: target not a registered CPU");
      stack.add(key);
      gates += walk(child, depth + 1);
      stack.delete(key);
    }
    return gates;
  };
  const gates = walk(chip, 0);
  if (gates > maxClosureGates) throw new Error("Closure exceeds 100000 gates");
  return gates;
}

/** Inlines REF cells into a NAND-only chip. Signal 0 and 1 stay the constants. */
export function flatten(chip: Chip, resolveRef?: RefResolver): Chip {
  const resolve = asResolver(resolveRef);
  const gates: Gate[] = [];
  let next = 2 + chip.nIn;
  const inline = (current: Chip, depth: number, inputMap: number[] | null, stack: Set<string>): number[] => {
    if (depth > maxRefDepth) throw new Error("REF depth exceeds 16");
    const elements = decodeElements(current, resolve && ((cpu, id) => {
      const child = resolve(cpu, id);
      return child && {nIn: child.nIn, nOut: child.nOut, nState: 0};
    }));
    const map: number[] = [];
    if (inputMap === null) {
      for (let i = 0; i < 2 + current.nIn; i++) map[i] = i;
      next = 2 + current.nIn;
    } else {
      if (inputMap.length !== current.nIn) throw new Error("REF: pin mismatch");
      map[0] = 0;
      map[1] = 1;
      for (let i = 0; i < current.nIn; i++) map[2 + i] = inputMap[i];
    }
    for (const element of elements) {
      if (element.kind === "nand") {
        gates.push([map[element.a], map[element.b]]);
        map.push(next++);
        if (gates.length > maxClosureGates) throw new Error("Closure exceeds 100000 gates");
        continue;
      }
      const key = refKey(element.cpu, element.id);
      if (stack.has(key)) throw new Error("REF cycle");
      const child = resolve?.(element.cpu, element.id);
      if (!child) throw new Error("REF: target not a registered CPU");
      if (child.nIn !== element.ins.length || child.nOut !== element.nOuts) throw new Error("REF: pin mismatch");
      stack.add(key);
      const outputs = inline(child, depth + 1, element.ins.map(signal => map[signal]), stack);
      stack.delete(key);
      if (outputs.length !== element.nOuts) throw new Error("REF: pin mismatch");
      for (const signal of outputs) map.push(signal);
    }
    return map.slice(-current.nOut);
  };
  inline(chip, 0, null, new Set());
  const netlist = new Uint8Array(7 * gates.length);
  gates.forEach(([a, b], i) => {
    netlist.set([0, a >>> 16, a >>> 8, a, b >>> 16, b >>> 8, b], 7 * i);
  });
  return {nIn: chip.nIn, nOut: chip.nOut, netlist};
}

export function pack(bits: bigint, width: number): Uint8Array {
  if (bits < 0n || bits >= 1n << BigInt(width)) throw new RangeError("Packed value overflow");
  return Uint8Array.from({length: Math.ceil(width / 8)}, (_, i) =>
    Number((bits >> BigInt(8 * i)) & 255n));
}

export function unpack(bytes: Uint8Array): bigint {
  return bytes.reduceRight((value, byte) => (value << 8n) | BigInt(byte), 0n);
}

export function simulator(chip: Chip, resolveRef?: RefResolver) {
  if (!hasRef(chip.netlist)) {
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
  const resolve = asResolver(resolveRef);
  closureGateCount(chip, resolve);
  return (input: Uint8Array) => evaluate(chip, input, resolve, 0, {gates: 0});
}

export class Builder {
  private readonly gates: Gate[] = [];
  private readonly records: Array<Nand | Ref> = [];
  private readonly cache = new Map<string, number>();
  private produced = 0;
  constructor(private readonly nIn: number) {}

  pins(first: number, width: number) {
    return Array.from({length: width}, (_, i) => 2 + first + i);
  }
  constant(value: number, width: number) {
    return Array.from({length: width}, (_, i) => (value >>> i) & 1);
  }
  private emit(a: number, b: number) {
    this.records.push({kind: "nand", a, b});
    const signal = 2 + this.nIn + this.produced;
    this.produced += 1;
    this.gates.push([a, b]);
    return signal;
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
  /** Appends a REF and returns the output signal indices, in order. */
  ref(cell: {cpu: string; id: bigint | number; nIn: number; nOut: number}, ins: readonly number[]): number[] {
    if (ins.length !== cell.nIn || !Number.isInteger(cell.nOut) || cell.nOut < 1 || cell.nOut > 255 || ins.length > 255) {
      throw new Error("REF: pin mismatch");
    }
    const first = 2 + this.nIn + this.produced;
    for (const signal of ins) {
      if (!Number.isInteger(signal) || signal < 0 || signal >= first) throw new Error("REF: future signal");
    }
    const id = BigInt(cell.id);
    this.records.push({kind: "ref", cpu: normalizeCpu(cell.cpu), id, nOuts: cell.nOut, ins: [...ins]});
    const outputs = Array.from({length: cell.nOut}, (_, i) => first + i);
    this.produced += cell.nOut;
    return outputs;
  }
  finish(outputs: number[]): Chip {
    const inverted = outputs.map(bit => this.not(bit));
    inverted.forEach(bit => this.emit(bit, bit));
    if (this.records.some(record => record.kind === "ref")) {
      const parts = this.records.map(record => record.kind === "nand" ? encodeNand(record.a, record.b) : encodeRef(record));
      const netlist = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
      let offset = 0;
      for (const part of parts) {
        netlist.set(part, offset);
        offset += part.length;
      }
      return {nIn: this.nIn, nOut: outputs.length, netlist};
    }
    const netlist = new Uint8Array(7 * this.gates.length);
    this.gates.forEach(([a, b], i) => {
      netlist.set([0, a >>> 16, a >>> 8, a, b >>> 16, b >>> 8, b], 7 * i);
    });
    return {nIn: this.nIn, nOut: outputs.length, netlist};
  }
}

function cpuBytes(cpu: string): Uint8Array {
  const body = normalizeCpu(cpu).slice(2);
  return Uint8Array.from({length: 20}, (_, i) => parseInt(body.slice(2 * i, 2 * i + 2), 16));
}

function encodeNand(a: number, b: number): Uint8Array {
  return Uint8Array.from([0, a >>> 16, a >>> 8, a, b >>> 16, b >>> 8, b]);
}

function asResolver(resolveRef?: RefResolver): ((cpu: string, id: bigint) => Chip | undefined) | undefined {
  if (!resolveRef) return undefined;
  if (resolveRef instanceof Map) return (cpu, id) => resolveRef.get(refKey(cpu, id));
  return resolveRef;
}

function evaluate(chip: Chip, input: Uint8Array, resolve: ((cpu: string, id: bigint) => Chip | undefined) | undefined,
  depth: number, budget: {gates: number}): Uint8Array {
  if (depth > maxRefDepth) throw new Error("REF depth exceeds 16");
  const elements = decodeElements(chip);
  const width = elements.reduce((count, element) => count + (element.kind === "nand" ? 1 : element.nOuts), 0);
  const signals = new Uint8Array(2 + chip.nIn + width);
  signals[1] = 1;
  for (let i = 0; i < chip.nIn; i++) signals[i + 2] = ((input[i >> 3] ?? 0) >> (i & 7)) & 1;
  let at = 2 + chip.nIn;
  for (const element of elements) {
    if (element.kind === "nand") {
      signals[at++] = 1 ^ (signals[element.a] & signals[element.b]);
      budget.gates += 1;
      if (budget.gates > maxClosureGates) throw new Error("Closure exceeds 100000 gates");
      continue;
    }
    const child = resolve?.(element.cpu, element.id);
    if (!child || child.nIn !== element.ins.length || child.nOut !== element.nOuts) {
      throw new Error(child ? "REF: pin mismatch" : "REF: target not a registered CPU");
    }
    const childInput = new Uint8Array(Math.ceil(child.nIn / 8));
    element.ins.forEach((signal, index) => {
      if (signals[signal]) childInput[index >> 3] |= 1 << (index & 7);
    });
    const childOutput = evaluate(child, childInput, resolve, depth + 1, budget);
    for (let i = 0; i < element.nOuts; i++) signals[at++] = (childOutput[i >> 3] >> (i & 7)) & 1;
  }
  const out = new Uint8Array(Math.ceil(chip.nOut / 8));
  signals.subarray(-chip.nOut).forEach((bit, i) => { out[i >> 3] |= bit << (i & 7); });
  return out;
}
