import { decode, pack, policyParams, simulator, type Chip, type Policy } from "../../chips/index.js";

export const PROPERTY_IDS = ["P1", "P2", "P3", "P4", "P5", "P6", "P7"] as const;
export type PropertyId = (typeof PROPERTY_IDS)[number];

export interface Counterexample {
  hex: string;
  packed: bigint;
  amount: number;
  spent: number;
  spentNew: number;
  approved: boolean;
  hour: number;
  pay: boolean;
  hold: boolean;
}

export interface PropertyCheckResult {
  id: PropertyId;
  label: string;
  status: "proven" | "counterexample" | "unknown";
  ms: number;
  conflicts: number;
  counterexample?: Counterexample;
}

export interface RecheckReport {
  ok: boolean;
  solver: string;
  gates: number;
  totalMs: number;
  properties: Record<PropertyId, PropertyCheckResult>;
}

export const PROPERTY_LABELS: Record<PropertyId, string> = {
  P1: "pay ⇒ amount ≤ capTx",
  P2: "pay ⇒ spent + amount ≤ capDay",
  P3: "pay ∧ ¬approved ⇒ spentNew + amount ≤ capDayNew",
  P4: "pay ∧ ¬approved ⇒ amount ≤ capTxNew",
  P5: "pay ⇒ hourStart ≤ hour < hourEnd",
  P6: "¬(pay ∧ hold)",
  P7: "pay ⇒ amount ≤ holdAbove",
};

// Literal encoding: var v >= 1 -> pos = (v << 1), neg = (v << 1) | 1.
const pos = (v: number) => v << 1;
const neg = (v: number) => (v << 1) | 1;
const not = (lit: number) => lit ^ 1;
const varOf = (lit: number) => lit >> 1;

class Cnf {
  numVars = 0;
  readonly clauses: number[][] = [];
  readonly zero: number;
  readonly one: number;

  constructor() {
    this.zero = this.fresh();
    this.one = this.fresh();
    this.add([not(this.zero)]);
    this.add([this.one]);
  }

  fresh(): number {
    return pos(++this.numVars);
  }

  add(lits: number[]) {
    this.clauses.push(lits);
  }

  // out <=> !(a & b)
  nand(a: number, b: number): number {
    if (a === this.zero || b === this.zero) return this.one;
    if (a === this.one) return not(b);
    if (b === this.one) return not(a);
    if (a === b) return not(a);
    if (a === not(b)) return this.one;
    const out = this.fresh();
    this.add([not(a), not(b), not(out)]);
    this.add([a, out]);
    this.add([b, out]);
    return out;
  }

  and(a: number, b: number): number {
    if (a === this.zero || b === this.zero) return this.zero;
    if (a === this.one) return b;
    if (b === this.one) return a;
    if (a === b) return a;
    if (a === not(b)) return this.zero;
    const out = this.fresh();
    this.add([not(out), a]);
    this.add([not(out), b]);
    this.add([not(a), not(b), out]);
    return out;
  }

  or(a: number, b: number): number {
    if (a === this.one || b === this.one) return this.one;
    if (a === this.zero) return b;
    if (b === this.zero) return a;
    if (a === b) return a;
    if (a === not(b)) return this.one;
    const out = this.fresh();
    this.add([out, not(a)]);
    this.add([out, not(b)]);
    this.add([a, b, not(out)]);
    return out;
  }

  xor(a: number, b: number): number {
    if (a === this.zero) return b;
    if (b === this.zero) return a;
    if (a === this.one) return not(b);
    if (b === this.one) return not(a);
    if (a === b) return this.zero;
    if (a === not(b)) return this.one;
    const out = this.fresh();
    this.add([not(a), not(b), not(out)]);
    this.add([a, b, not(out)]);
    this.add([a, not(b), out]);
    this.add([not(a), b, out]);
    return out;
  }

  // Exact 3-input majority gate for ripple-adder carry propagation.
  maj(a: number, b: number, c: number): number {
    if (c === this.zero) return this.and(a, b);
    if (c === this.one) return this.or(a, b);
    const out = this.fresh();
    this.add([not(a), not(b), out]);
    this.add([not(a), not(c), out]);
    this.add([not(b), not(c), out]);
    this.add([a, b, not(out)]);
    this.add([a, c, not(out)]);
    this.add([b, c, not(out)]);
    return out;
  }

  // Unsigned 16-bit + 16-bit -> 17-bit ripple adder.
  addVec(a: number[], b: number[]): number[] {
    let carry = this.zero;
    const out: number[] = [];
    for (let i = 0; i < a.length; i++) {
      const t = this.xor(a[i], b[i]);
      out.push(this.xor(t, carry));
      carry = this.maj(a[i], b[i], carry);
    }
    out.push(carry);
    return out;
  }

  // Unsigned strict greater-than against a non-negative integer constant: x > cap.
  ugtConst(bits: number[], cap: number): number {
    const maxVal = (1 << bits.length) - 1;
    if (cap >= maxVal) return this.zero;
    let gt = this.zero;
    for (let i = 0; i < bits.length; i++) {
      const capBit = (cap >>> i) & 1;
      gt = capBit === 0 ? this.or(bits[i], gt) : this.and(bits[i], gt);
    }
    return gt;
  }

  // Unsigned strict less-than against a non-negative integer constant: x < bound.
  ultConst(bits: number[], bound: number): number {
    if (bound <= 0) return this.zero;
    if (bound >= (1 << bits.length)) return this.one;
    return not(this.ugtConst(bits, bound - 1));
  }

  // Unsigned greater-or-equal against a non-negative integer constant: x >= bound.
  ugeConst(bits: number[], bound: number): number {
    if (bound <= 0) return this.one;
    if (bound >= (1 << bits.length)) return this.zero;
    return this.ugtConst(bits, bound - 1);
  }
}

function luby(i: number): number {
  let size = 1;
  let seq = 0;
  while (size < i + 1) {
    seq++;
    size = 2 * size + 1;
  }
  while (size - 1 !== i) {
    size = (size - 1) >> 1;
    seq--;
    i = i % size;
  }
  return 1 << seq;
}

interface SolveResult {
  status: "sat" | "unsat" | "unknown";
  model?: Int8Array;
  conflicts: number;
}

class CdclSolver {
  private readonly n: number;
  private readonly clauses: Int32Array[] = [];
  private readonly watches: number[][];
  private readonly assign: Int8Array; // 0 unassigned, 1 true, -1 false
  private readonly level: Int32Array;
  private readonly reason: Int32Array;
  private readonly saved: Int8Array;
  private readonly activity: Float64Array;
  private readonly seen: Uint8Array;
  private readonly trail: Int32Array;
  private readonly trailLim: number[] = [];
  private trailTop = 0;
  private qhead = 0;
  private varInc = 1;
  private unsat = false;

  constructor(numVars: number, rawClauses: number[][]) {
    this.n = numVars;
    this.watches = Array.from({length: (numVars + 1) * 2}, () => []);
    this.assign = new Int8Array(numVars + 1);
    this.level = new Int32Array(numVars + 1);
    this.reason = new Int32Array(numVars + 1).fill(-1);
    this.saved = new Int8Array(numVars + 1);
    this.activity = new Float64Array(numVars + 1);
    this.seen = new Uint8Array(numVars + 1);
    this.trail = new Int32Array(numVars + 1);

    for (const raw of rawClauses) {
      if (this.unsat) break;
      const clause = this.simplifyClause(raw);
      if (clause === null) continue; // tautology or already satisfied
      if (clause.length === 0) {
        this.unsat = true;
        break;
      }
      if (clause.length === 1) {
        if (!this.enqueue(clause[0], -1)) {
          this.unsat = true;
          break;
        }
      } else {
        const arr = Int32Array.from(clause);
        const idx = this.clauses.push(arr) - 1;
        this.watches[arr[0]].push(idx);
        this.watches[arr[1]].push(idx);
      }
    }
  }

  private evalLit(lit: number): number {
    const val = this.assign[lit >> 1];
    if (val === 0) return 0;
    return (lit & 1) === 0 ? val : -val;
  }

  private simplifyClause(raw: number[]): number[] | null {
    const out: number[] = [];
    for (let i = 0; i < raw.length; i++) {
      const lit = raw[i];
      const v = this.evalLit(lit);
      if (v === 1) return null;
      if (v === -1) continue;
      let dup = false;
      for (let j = 0; j < out.length; j++) {
        if (out[j] === lit) { dup = true; break; }
        if (out[j] === (lit ^ 1)) return null;
      }
      if (!dup) out.push(lit);
    }
    return out;
  }

  private decisionLevel(): number {
    return this.trailLim.length;
  }

  private enqueue(lit: number, reasonIdx: number): boolean {
    const val = this.evalLit(lit);
    if (val !== 0) return val === 1;
    const v = lit >> 1;
    this.assign[v] = (lit & 1) === 0 ? 1 : -1;
    this.level[v] = this.decisionLevel();
    this.reason[v] = reasonIdx;
    this.trail[this.trailTop++] = lit;
    return true;
  }

  private propagate(): number {
    while (this.qhead < this.trailTop) {
      const p = this.trail[this.qhead++];
      const falseLit = p ^ 1;
      const ws = this.watches[falseLit];
      let i = 0;
      let j = 0;
      let confl = -1;
      while (i < ws.length) {
        const cIdx = ws[i++];
        const c = this.clauses[cIdx];
        if (c[0] === falseLit) {
          c[0] = c[1];
          c[1] = falseLit;
        }
        const first = c[0];
        if (this.evalLit(first) === 1) {
          ws[j++] = cIdx;
          continue;
        }
        let moved = false;
        for (let k = 2; k < c.length; k++) {
          if (this.evalLit(c[k]) !== -1) {
            c[1] = c[k];
            c[k] = falseLit;
            this.watches[c[1]].push(cIdx);
            moved = true;
            break;
          }
        }
        if (moved) continue;
        ws[j++] = cIdx;
        if (this.evalLit(first) === -1) {
          confl = cIdx;
          while (i < ws.length) ws[j++] = ws[i++];
          break;
        }
        this.enqueue(first, cIdx);
      }
      ws.length = j;
      if (confl !== -1) {
        this.qhead = this.trailTop;
        return confl;
      }
    }
    return -1;
  }

  private bump(v: number) {
    this.activity[v] += this.varInc;
    if (this.activity[v] > 1e100) {
      for (let i = 1; i <= this.n; i++) this.activity[i] *= 1e-100;
      this.varInc *= 1e-100;
    }
  }

  private cancelUntil(targetLevel: number) {
    if (this.decisionLevel() <= targetLevel) return;
    const stop = this.trailLim[targetLevel];
    for (let i = this.trailTop - 1; i >= stop; i--) {
      const v = this.trail[i] >> 1;
      this.saved[v] = this.assign[v];
      this.assign[v] = 0;
      this.reason[v] = -1;
    }
    this.trailTop = stop;
    this.qhead = stop;
    this.trailLim.length = targetLevel;
  }

  private analyze(conflIdx: number): {learnt: Int32Array; btLevel: number} {
    const dl = this.decisionLevel();
    const learnt: number[] = [0];
    const toClear: number[] = [];
    let pathC = 0;
    let p = -1;
    let idx = this.trailTop - 1;
    let cIdx = conflIdx;
    let btLevel = 0;

    do {
      const c = this.clauses[cIdx];
      const start = p === -1 ? 0 : 1;
      for (let i = start; i < c.length; i++) {
        const q = c[i];
        const v = q >> 1;
        if (!this.seen[v] && this.level[v] > 0) {
          this.seen[v] = 1;
          toClear.push(v);
          this.bump(v);
          if (this.level[v] >= dl) {
            pathC++;
          } else {
            learnt.push(q);
            if (this.level[v] > btLevel) btLevel = this.level[v];
          }
        }
      }
      while (!this.seen[this.trail[idx] >> 1]) idx--;
      p = this.trail[idx--];
      const pv = p >> 1;
      this.seen[pv] = 0;
      pathC--;
      cIdx = this.reason[pv];
    } while (pathC > 0);

    learnt[0] = p ^ 1;
    for (let i = 0; i < toClear.length; i++) this.seen[toClear[i]] = 0;

    if (learnt.length > 1) {
      let maxIdx = 1;
      let maxLv = this.level[learnt[1] >> 1];
      for (let i = 2; i < learnt.length; i++) {
        const lv = this.level[learnt[i] >> 1];
        if (lv > maxLv) {
          maxLv = lv;
          maxIdx = i;
        }
      }
      const tmp = learnt[1];
      learnt[1] = learnt[maxIdx];
      learnt[maxIdx] = tmp;
      btLevel = maxLv;
    }

    this.varInc /= 0.95;
    return {learnt: Int32Array.from(learnt), btLevel};
  }

  private pickBranchLit(): number {
    let bestVar = 0;
    let bestAct = -1;
    for (let v = 1; v <= this.n; v++) {
      if (this.assign[v] === 0 && this.activity[v] > bestAct) {
        bestAct = this.activity[v];
        bestVar = v;
      }
    }
    if (bestVar === 0) return -1;
    const sign = this.saved[bestVar] === 1 ? 0 : 1;
    return (bestVar << 1) | sign;
  }

  solve(maxConflicts = 150_000, maxMs = 4000): SolveResult {
    if (this.unsat) return {status: "unsat", conflicts: 0};
    const start = performance.now();
    let conflicts = 0;
    let restartSeq = 0;
    let nextRestart = 32 * luby(restartSeq);
    let sinceRestart = 0;

    for (;;) {
      const confl = this.propagate();
      if (confl !== -1) {
        conflicts++;
        sinceRestart++;
        if (this.decisionLevel() === 0) return {status: "unsat", conflicts};
        if (conflicts >= maxConflicts || ((conflicts & 255) === 0 && performance.now() - start > maxMs)) {
          return {status: "unknown", conflicts};
        }
        const {learnt, btLevel} = this.analyze(confl);
        this.cancelUntil(btLevel);
        if (learnt.length === 1) {
          this.enqueue(learnt[0], -1);
        } else {
          const idx = this.clauses.push(learnt) - 1;
          this.watches[learnt[0]].push(idx);
          this.watches[learnt[1]].push(idx);
          this.enqueue(learnt[0], idx);
        }
        if (sinceRestart >= nextRestart) {
          this.cancelUntil(0);
          restartSeq++;
          nextRestart = 32 * luby(restartSeq);
          sinceRestart = 0;
        }
      } else {
        const next = this.pickBranchLit();
        if (next === -1) return {status: "sat", model: this.assign.slice(), conflicts};
        this.trailLim.push(this.trailTop);
        this.enqueue(next, -1);
      }
    }
  }
}

function buildPropertyCnf(chip: Chip, params: Policy, id: PropertyId): {cnf: Cnf; inputVars: number[]} {
  const gates = decode(chip);
  const cnf = new Cnf();
  const inputs = Array.from({length: 54}, () => cnf.fresh());
  const signals: number[] = [cnf.zero, cnf.one, ...inputs];
  for (let i = 0; i < gates.length; i++) {
    const [a, b] = gates[i];
    signals.push(cnf.nand(signals[a], signals[b]));
  }
  const pay = signals[signals.length - 2];
  const hold = signals[signals.length - 1];

  const amount = inputs.slice(0, 16);
  const spent = inputs.slice(16, 32);
  const spentNew = inputs.slice(32, 48);
  const approved = inputs[48];
  const hour = inputs.slice(49, 54);

  cnf.add([pay]);
  switch (id) {
    case "P1": {
      cnf.add([cnf.ugtConst(amount, params.capTx)]);
      break;
    }
    case "P2": {
      const sum = cnf.addVec(spent, amount);
      cnf.add([cnf.ugtConst(sum, params.capDay)]);
      break;
    }
    case "P3": {
      cnf.add([not(approved)]);
      const sumNew = cnf.addVec(spentNew, amount);
      cnf.add([cnf.ugtConst(sumNew, params.capDayNew)]);
      break;
    }
    case "P4": {
      cnf.add([not(approved)]);
      cnf.add([cnf.ugtConst(amount, params.capTxNew)]);
      break;
    }
    case "P5": {
      const tooEarly = cnf.ultConst(hour, params.hourStart);
      const tooLate = cnf.ugeConst(hour, params.hourEnd);
      cnf.add([cnf.or(tooEarly, tooLate)]);
      break;
    }
    case "P6": {
      cnf.add([hold]);
      break;
    }
    case "P7": {
      cnf.add([cnf.ugtConst(amount, params.holdAbove)]);
      break;
    }
  }
  return {cnf, inputVars: inputs.map(varOf)};
}

function bytesToHex(bytes: Uint8Array): string {
  return "0x" + Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
}

function decodeCounterexample(chip: Chip, model: Int8Array, inputVars: number[]): Counterexample {
  let packed = 0n;
  for (let i = 0; i < 54; i++) {
    if (model[inputVars[i]] === 1) packed |= 1n << BigInt(i);
  }
  const bytes = pack(packed, 54);
  const out = simulator(chip)(bytes)[0];
  const amount = Number(packed & 0xffffn);
  const spent = Number((packed >> 16n) & 0xffffn);
  const spentNew = Number((packed >> 32n) & 0xffffn);
  const approved = ((packed >> 48n) & 1n) === 1n;
  const hour = Number((packed >> 49n) & 0x1fn);
  return {
    hex: bytesToHex(bytes),
    packed,
    amount,
    spent,
    spentNew,
    approved,
    hour,
    pay: (out & 1) !== 0,
    hold: (out & 2) !== 0,
  };
}

export function proveInBrowser(chip: Chip, params: Policy): RecheckReport {
  const p = policyParams(params);
  if (chip.nIn !== 54 || chip.nOut !== 2) throw new Error("Expected Ceiling policy pins (54 inputs, 2 outputs).");
  const gates = decode(chip).length;
  const startAll = performance.now();
  const properties = {} as Record<PropertyId, PropertyCheckResult>;
  let allProven = true;

  for (const id of PROPERTY_IDS) {
    const start = performance.now();
    const {cnf, inputVars} = buildPropertyCnf(chip, p, id);
    const solver = new CdclSolver(cnf.numVars, cnf.clauses);
    const res = solver.solve();
    const ms = Math.max(0.1, Math.round((performance.now() - start) * 10) / 10);
    if (res.status === "unsat") {
      properties[id] = {id, label: PROPERTY_LABELS[id], status: "proven", ms, conflicts: res.conflicts};
    } else if (res.status === "sat" && res.model) {
      allProven = false;
      const cx = decodeCounterexample(chip, res.model, inputVars);
      if (!cx.pay) throw new Error(`Internal solver mismatch on ${id}: counterexample did not assert pay`);
      properties[id] = {
        id, label: PROPERTY_LABELS[id], status: "counterexample", ms, conflicts: res.conflicts,
        counterexample: cx,
      };
    } else {
      allProven = false;
      properties[id] = {id, label: PROPERTY_LABELS[id], status: "unknown", ms, conflicts: res.conflicts};
    }
  }

  return {
    ok: allProven,
    solver: "ceiling-cdcl/1 (in-browser SAT)",
    gates,
    totalMs: Math.max(0.1, Math.round((performance.now() - startAll) * 10) / 10),
    properties,
  };
}
