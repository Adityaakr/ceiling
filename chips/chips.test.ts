import assert from "node:assert/strict";
import {test} from "node:test";
import {compileClaims, compilePolicy, compilePricing, demoPolicy, simulator, pack, unpack,
  packPolicy, policySpec, pricingSpec, claimsSpec} from "./index.js";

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
