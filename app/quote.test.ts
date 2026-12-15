import assert from "node:assert/strict";
import test from "node:test";
import {PARTS, quoteView} from "./src/quote.js";

const base = {capTx: 1000, capTxNew: 500, capDay: 2000, capDayNew: 500, holdAbove: 900, hourStart: 0, hourEnd: 24};

test("the quote readout prices the typed cover with the pricing chip", () => {
  const most = quoteView(base, "");
  assert.deepEqual([most.coverCents, most.premiumCents], [14_000, 109]);
  assert.ok(most.parts > 0.99 && most.parts <= 1);
  assert.equal(quoteView(base, "100").premiumCents, 78);
  assert.match(quoteView(base, "100").why, /One square in 128\. /);
});

test("the quote readout explains the minimum, loose limits and too much cover", () => {
  const small = quoteView(base, "10");
  assert.equal(small.premiumCents, 50);
  assert.match(small.why, /minimum/);
  const loose = quoteView({...base, capDayNew: 2000, holdAbove: 2000}, "140");
  assert.equal(loose.premiumCents, 109 + 2 * 54);
  assert.match(loose.why, /half a square each/);
  const over = quoteView(base, "141");
  assert.equal(over.coverCents, 14_000);
  assert.match(over.why, /\$140 of cover at most/);
  assert.ok(quoteView(base, "0.01").parts <= PARTS);
});
