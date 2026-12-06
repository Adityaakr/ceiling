import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {test} from "node:test";
import {keccak256} from "ethers";
import {compileClaims, compilePolicy, compilePolicyRef, compilePricing, demoPolicy, simulator, pack, unpack,
  packPolicy, policySpec, pricingSpec, claimsSpec, adder16, le16, le5, adder16Spec, le16Spec, le5Spec,
  decodeElements, encodeRef, flatten, closureGateCount, topLevelNandCount, refKey, type Chip, type Policy,
  type PolicyCells} from "./index.js";

let seed = 0x2acfc3;
function random(n: number) {
  seed ^= seed << 13;
  seed ^= seed >>> 17;
  seed ^= seed << 5;
  return (seed >>> 0) % n;
}

test("policy matches spec on 10,000 random inputs and boundaries", () => {
  const policy = {...demoPolicy, hourStart: 7, hourEnd: 22};
  const run = simulator(compilePolicy(policy));
  function check(amount: number, spent: number, spentNew: number, approved: boolean, hour: number) {
    assert.equal(run(packPolicy(amount, spent, spentNew, approved, hour))[0],
      policySpec(policy, amount, spent, spentNew, approved, hour));
  }
  for (let i = 0; i < 10000; i++) {
    const range = i % 2 ? 65536 : 2200;
    check(random(range), random(range), random(range), !!random(2), random(32));
  }
  for (const amount of [0, 499, 500, 501, 999, 1000, 1001, 1500, 65535]) {
    for (const spent of [0, 1000, 1999, 2000, 65535]) {
      for (const hour of [6, 7, 21, 22, 24, 31]) {
        check(amount, spent, 0, false, hour);
        check(amount, spent, 0, true, hour);
      }
    }
  }
  assert.deepEqual(packPolicy(65536, 999999, 65535, false, 7), packPolicy(65535, 65535, 65535, false, 7));
});

test("pricing matches spec on 10,000 random inputs and boundaries", () => {
  const run = simulator(compilePricing());
  function check(limit: number, a: boolean, b: boolean) {
    const input = BigInt(limit) | BigInt(a) << 20n | BigInt(b) << 21n;
    assert.equal(Number(unpack(run(pack(input, 22)))), pricingSpec(limit, a, b));
  }
  for (let i = 0; i < 10000; i++) check(random(2 ** 20), !!random(2), !!random(2));
  for (const limit of [0, 127, 128, 255, 256, 6399, 6400, 2 ** 20 - 1]) {
    for (const a of [false, true]) for (const b of [false, true]) check(limit, a, b);
  }
});

test("flat chip netlists stay at their certificate hashes", () => {
  assert.equal(keccak256(compilePolicy(demoPolicy).netlist),
    "0xb15e91c317bddbc5171904d8d7fadf1cbe444fa70ae88781f12e2ab4849866a7");
  assert.equal(keccak256(compilePricing().netlist),
    "0x13e8ba13aa83f14b36282755a28b23cc4aaff4dea8ab1c2e7572cc38e45e0a42");
  assert.equal(keccak256(compileClaims().netlist),
    "0xbae9f9d173ebff0a327cad171de411bcc36992cf40634be4e860f0eb5331d9fd");
});

test("REF records round-trip and TAP-02 ill-formed vectors are rejected", () => {
  const cpu = "0x00000000000000000000000000000000000000aa";
  const encoded = encodeRef({cpu, id: 42n, ins: [1, 2, 3], nOuts: 2});
  const [element] = decodeElements({nIn: 2, nOut: 2, netlist: encoded});
  assert.equal(element.kind, "ref");
  if (element.kind !== "ref") throw new Error("Expected a REF record");
  assert.equal(element.cpu, cpu);
  assert.equal(element.id, 42n);
  assert.deepEqual(element.ins, [1, 2, 3]);
  assert.deepEqual(encodeRef(element), encoded);

  const vectors = JSON.parse(readFileSync(new URL("./fixtures/tap-02-vectors.json", import.meta.url), "utf8"));
  assert.equal(vectors.format, "tap-netlist-vectors/1");
  const refs = new Map<string, {nIn: number; nOut: number; nState: number}>(
    vectors.illFormed[0].refs.map((item: {cpu: string; id: number; nIn: number; nOut: number}) =>
      [`${item.cpu.toLowerCase()}#${item.id}`, {nIn: item.nIn, nOut: item.nOut, nState: 1}]));
  const resolve = (address: string, id: bigint) => refs.get(`${address.toLowerCase()}#${id.toString()}`);
  for (const vector of vectors.illFormed) {
    const chip = {nIn: vector.nIn, nOut: vector.nOut, netlist: hexBytes(vector.netlist)};
    assert.throws(() => decodeElements(chip, resolve), Error, vector.name);
  }
  const stateful = vectors.valid.find((vector: {name: string}) => vector.name === "ref_with_state");
  assert.throws(() => decodeElements({
    nIn: stateful.nIn, nOut: stateful.nOut, netlist: hexBytes(stateful.netlist),
  }), /LATCH records are not supported/);
});

test("generic cells match their specs and the verified NAND counts", () => {
  assert.equal(adder16.netlist.length / 7, 174);
  assert.equal(adder16.nIn, 32);
  assert.equal(adder16.nOut, 17);
  assert.equal(le16.netlist.length / 7, 130);
  assert.equal(le5.netlist.length / 7, 42);
  const add = simulator(adder16);
  const leWord = simulator(le16);
  const leHour = simulator(le5);
  let seed = 0x51f15e;
  const random = (n: number) => {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return (seed >>> 0) % n;
  };
  for (let i = 0; i < 2000; i++) {
    const left = random(65536);
    const right = random(65536);
    assert.equal(Number(unpack(add(pack(BigInt(left) | BigInt(right) << 16n, 32)))), adder16Spec(left, right));
    assert.equal(Number(unpack(leWord(pack(BigInt(left) | BigInt(right) << 16n, 32)))), Number(le16Spec(left, right)));
    const hourLeft = random(32);
    const hourRight = random(32);
    assert.equal(Number(unpack(leHour(pack(BigInt(hourLeft) | BigInt(hourRight) << 5n, 10)))),
      Number(le5Spec(hourLeft, hourRight)));
  }
  assert.equal(adder16Spec(65535, 1), 65536);
  assert.equal(le16Spec(65535, 65534), false);
  assert.equal(le5Spec(23, 23), true);
  assert.equal(le5Spec(24, 23), false);
});

test("a REF-only XOR matches the flat 4-NAND cell on every input", () => {
  const cpu = "0x00000000000000000000000000000000000000aa";
  const xor = nandChip([[2, 3], [2, 4], [3, 4], [5, 6]], 2, 1);
  const top = {
    nIn: 2,
    nOut: 1,
    netlist: concat(encodeRef({cpu, id: 1n, ins: [2, 3], nOuts: 1}), encodeRef({cpu, id: 1n, ins: [4, 0], nOuts: 1})),
  };
  const cells = new Map([[refKey(cpu, 1n), xor]]);
  assert.equal(topLevelNandCount(top), 0);
  assert.equal(closureGateCount(top, cells), 8);
  const flat = simulator(xor);
  const composed = simulator(top, cells);
  for (let input = 0; input < 4; input++) {
    const packed = pack(BigInt(input), 2);
    assert.deepEqual(composed(packed), flat(packed));
  }
  assert.deepEqual(simulator(flatten(top, cells))(pack(1n, 2)), flat(pack(1n, 2)));
});

test("REF policy matches the flat policy and the spec on 20,000 inputs", () => {
  const cpu = "0x00000000000000000000000000000000000000c1";
  const cells = policyCells(cpu);
  const policies: Policy[] = [
    {...demoPolicy, hourStart: 7, hourEnd: 22},
    demoPolicy,
    {...demoPolicy, hourStart: 0, hourEnd: 0},
    {...demoPolicy, capTx: 0, capTxNew: 0, capDay: 0, capDayNew: 0, holdAbove: 0, hourStart: 24, hourEnd: 24},
  ];
  let seed = 0x6ac1e;
  const random = (n: number) => {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return (seed >>> 0) % n;
  };
  for (const policy of policies) {
    const refChip = compilePolicyRef(policy, cells.refs);
    const flatChip = compilePolicy(policy);
    const runRef = simulator(refChip, cells.resolver);
    const runFlat = simulator(flatten(refChip, cells.resolver));
    const runPolicy = simulator(flatChip);
    const check = (amount: number, spent: number, spentNew: number, approved: boolean, hour: number) => {
      const input = packPolicy(amount, spent, spentNew, approved, hour);
      const expected = policySpec(policy, amount, spent, spentNew, approved, hour);
      assert.equal(runPolicy(input)[0], expected);
      assert.equal(runRef(input)[0], expected);
      assert.equal(runFlat(input)[0], expected);
    };
    for (let i = 0; i < 20000; i++) {
      const range = i % 2 ? 65536 : 2200;
      check(random(range), random(range), random(range), !!random(2), random(32));
    }
    const caps = [policy.capTx, policy.capTxNew, policy.capDay, policy.capDayNew, policy.holdAbove];
    const around = [0, 65535, ...caps.flatMap(cap => [cap - 1, cap, cap + 1])].filter(value => value >= 0 && value <= 65535);
    for (const amount of around) {
      for (const hour of [0, 23, 24]) {
        check(amount, 0, 0, false, hour);
        check(amount, amount, amount, true, hour);
      }
    }
  }
  const demoRef = compilePolicyRef(demoPolicy, cells.refs);
  const glue = topLevelNandCount(demoRef);
  assert.equal(closureGateCount(demoRef, cells.resolver), 1082 + glue);
  assert.ok(glue > 0 && glue < 80, `unexpected glue gate count ${glue}`);
});

test("REF evaluation rejects deep and oversized closures", () => {
  const cpu = "0x00000000000000000000000000000000000000aa";
  const leaf = nandChip([[0, 0]], 0, 1);
  const resolver = new Map<string, Chip>([[refKey(cpu, 99n), leaf]]);
  let cursor = leaf;
  for (let depth = 1; depth <= 16; depth++) {
    const id = BigInt(depth);
    cursor = {
      nIn: 0,
      nOut: 1,
      netlist: encodeRef({cpu, id: depth === 1 ? 99n : id - 1n, ins: [], nOuts: 1}),
    };
    resolver.set(refKey(cpu, id), cursor);
  }
  assert.equal(closureGateCount(cursor, resolver), 1);
  const tooDeep = {
    nIn: 0,
    nOut: 1,
    netlist: encodeRef({cpu, id: 16n, ins: [], nOuts: 1}),
  };
  assert.throws(() => closureGateCount(tooDeep, resolver), /REF depth exceeds 16/);

  const wide = nandChip(Array.from({length: 10_001}, () => [0, 0] as [number, number]), 0, 1);
  const wideMap = new Map([[refKey(cpu, 1n), wide]]);
  const parts: Uint8Array[] = [];
  for (let i = 0; i < 10; i++) parts.push(encodeRef({cpu, id: 1n, ins: [], nOuts: 1}));
  const huge = {nIn: 0, nOut: 1, netlist: concat(...parts)};
  assert.throws(() => simulator(huge, wideMap), /Closure exceeds 100000 gates/);
});

test("claims matches spec on 10,000 random inputs and boundaries", () => {
  const run = simulator(compileClaims());
  function check(loss: number, trigger: boolean, remaining: number, facts: number) {
    const input = BigInt(loss) | BigInt(trigger) << 16n | BigInt(remaining) << 17n | BigInt(facts) << 37n;
    assert.equal(Number(unpack(run(pack(input, 44)))), claimsSpec(loss, trigger, remaining, facts));
  }
  for (let i = 0; i < 10000; i++) check(random(65536), !!random(2), random(i % 2 ? 2 ** 20 : 65536), random(128));
  for (let facts = 0; facts < 128; facts++) {
    for (const loss of [0, 99, 100, 101, 199, 200, 201, 202, 65535]) {
      for (const remaining of [0, 1, 100, 65535, 65536, 2 ** 20 - 1]) {
        check(loss, false, remaining, facts);
        check(loss, true, remaining, facts);
      }
    }
  }
});

function policyCells(cpu: string): {refs: PolicyCells; resolver: Map<string, Chip>} {
  const refs: PolicyCells = {
    adder16: {cpu, id: 1n, nIn: 32, nOut: 17},
    le16: {cpu, id: 2n, nIn: 32, nOut: 1},
    le5: {cpu, id: 3n, nIn: 10, nOut: 1},
  };
  return {refs, resolver: new Map([
    [refKey(cpu, 1n), adder16],
    [refKey(cpu, 2n), le16],
    [refKey(cpu, 3n), le5],
  ])};
}

function hexBytes(hex: string): Uint8Array {
  const body = hex.replace(/^0x/, "");
  return Uint8Array.from({length: body.length / 2}, (_, i) => parseInt(body.slice(2 * i, 2 * i + 2), 16));
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function nandChip(gates: Array<[number, number]>, nIn: number, nOut: number): Chip {
  const netlist = new Uint8Array(7 * gates.length);
  gates.forEach(([a, b], index) => netlist.set([0, a >>> 16, a >>> 8, a, b >>> 16, b >>> 8, b], 7 * index));
  return {nIn, nOut, netlist};
}
