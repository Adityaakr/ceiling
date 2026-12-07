import assert from "node:assert/strict";
import { test } from "node:test";
import { Builder, compilePolicy, demoPolicy, policySpec, simulator, type Policy } from "../chips/index.js";
import { PROPERTY_IDS, proveInBrowser } from "./src/sat.js";

const MICRO_CAP: Policy = {
  capTx: 300, capTxNew: 200, capDay: 300, capDayNew: 200, holdAbove: 250, hourStart: 0, hourEnd: 24,
};

const API_BUYER: Policy = {
  capTx: 2000, capTxNew: 500, capDay: 2000, capDayNew: 500, holdAbove: 1000, hourStart: 0, hourEnd: 24,
};

const SOCIAL_TIPPER: Policy = {
  capTx: 1000, capTxNew: 1000, capDay: 1000, capDayNew: 1000, holdAbove: 500, hourStart: 0, hourEnd: 24,
};

const SHOPPER: Policy = {
  capTx: 10000, capTxNew: 5000, capDay: 10000, capDayNew: 5000, holdAbove: 65534, hourStart: 0, hourEnd: 24,
};

test("in-browser CDCL SAT solver proves P1–P7 on all valid policy chips", () => {
  const cases: Array<[string, Policy]> = [
    ["demoPolicy", demoPolicy],
    ["micro-cap", MICRO_CAP],
    ["api-buyer", API_BUYER],
    ["social-tipper", SOCIAL_TIPPER],
    ["shopper", SHOPPER],
    ["active-hours", {...API_BUYER, hourStart: 8, hourEnd: 20}],
    ["closed-hours", {...MICRO_CAP, hourStart: 0, hourEnd: 0}],
  ];
  for (const [label, params] of cases) {
    const chip = compilePolicy(params);
    const report = proveInBrowser(chip, params);
    assert.equal(report.ok, true, `${label} should prove all P1–P7: ${JSON.stringify(report.properties)}`);
    assert.equal(report.gates, chip.netlist.length / 7);
    for (const id of PROPERTY_IDS) {
      assert.equal(report.properties[id].status, "proven", `${label} ${id} should be proven`);
    }
    assert.ok(report.totalMs < 4000, `${label} took too long: ${report.totalMs}ms`);
  }
});

test("in-browser SAT solver catches tampered caps and emits valid counterexamples for P1–P7", () => {
  // P1: chip compiled with higher capTx (and holdAbove above capTx so pay can assert)
  const p1Base: Policy = {...SHOPPER, capTx: 1000, capDay: 10000, holdAbove: 5000};
  const p1Report = proveInBrowser(compilePolicy({...p1Base, capTx: 1001}), p1Base);
  assert.equal(p1Report.ok, false);
  assert.equal(p1Report.properties.P1.status, "counterexample");
  assert.ok(p1Report.properties.P1.counterexample!.amount > p1Base.capTx);

  // P2: chip compiled with $120 daily cap certified at $100 (from PLAN.md)
  const p2Base: Policy = {
    capTx: 5000, capTxNew: 1000, capDay: 10000, capDayNew: 2500, holdAbove: 4000, hourStart: 0, hourEnd: 24,
  };
  const p2Chip = compilePolicy({...p2Base, capDay: 12000});
  const p2Report = proveInBrowser(p2Chip, p2Base);
  assert.equal(p2Report.ok, false);
  assert.equal(p2Report.properties.P2.status, "counterexample");
  const cx2 = p2Report.properties.P2.counterexample!;
  assert.equal(cx2.pay, true);
  assert.ok(cx2.spent + cx2.amount > p2Base.capDay);
  assert.equal(policySpec({...p2Base, capDay: 12000}, cx2.amount, cx2.spent, cx2.spentNew, cx2.approved, cx2.hour), 1);

  // P3: chip compiled with larger capDayNew
  const p3Report = proveInBrowser(compilePolicy({...MICRO_CAP, capDayNew: 210}), MICRO_CAP);
  assert.equal(p3Report.ok, false);
  assert.equal(p3Report.properties.P3.status, "counterexample");
  const cx3 = p3Report.properties.P3.counterexample!;
  assert.equal(cx3.approved, false);
  assert.ok(cx3.spentNew + cx3.amount > MICRO_CAP.capDayNew);

  // P4: chip compiled with larger capTxNew
  const p4Base: Policy = {...MICRO_CAP, capTxNew: 150, capDayNew: 250};
  const p4Report = proveInBrowser(compilePolicy({...p4Base, capTxNew: 180}), p4Base);
  assert.equal(p4Report.ok, false);
  assert.equal(p4Report.properties.P4.status, "counterexample");
  const cx4 = p4Report.properties.P4.counterexample!;
  assert.equal(cx4.approved, false);
  assert.ok(cx4.amount > p4Base.capTxNew);

  // P5: chip compiled with wider active hours
  const p5Base: Policy = {...MICRO_CAP, hourStart: 9, hourEnd: 17};
  const p5Report = proveInBrowser(compilePolicy({...p5Base, hourEnd: 18}), p5Base);
  assert.equal(p5Report.ok, false);
  assert.equal(p5Report.properties.P5.status, "counterexample");
  const cx5 = p5Report.properties.P5.counterexample!;
  assert.ok(cx5.hour < p5Base.hourStart || cx5.hour >= p5Base.hourEnd);

  // P6: malicious chip asserting both pay=1 and hold=1
  const b = new Builder(54);
  const brokenP6 = b.finish([1, 1]);
  const p6Report = proveInBrowser(brokenP6, MICRO_CAP);
  assert.equal(p6Report.ok, false);
  assert.equal(p6Report.properties.P6.status, "counterexample");
  const cx6 = p6Report.properties.P6.counterexample!;
  assert.equal(cx6.pay, true);
  assert.equal(cx6.hold, true);
  assert.equal(simulator(brokenP6)(new Uint8Array(7))[0], 3);

  // P7: chip compiled with higher holdAbove
  const p7Report = proveInBrowser(compilePolicy({...MICRO_CAP, holdAbove: 260}), MICRO_CAP);
  assert.equal(p7Report.ok, false);
  assert.equal(p7Report.properties.P7.status, "counterexample");
  const cx7 = p7Report.properties.P7.counterexample!;
  assert.equal(cx7.pay, true);
  assert.ok(cx7.amount > MICRO_CAP.holdAbove);
});
