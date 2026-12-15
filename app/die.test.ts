import assert from "node:assert/strict";
import test from "node:test";
import { compilePolicy, packPolicy, simulator } from "../chips/index.js";
import { dieModel, layout, signals } from "./src/die.js";

const chip = compilePolicy({capTx: 200, capTxNew: 125, capDay: 200, capDayNew: 125, holdAbove: 175, hourStart: 0, hourEnd: 24});
const model = dieModel(chip);

test("the gates the landing page lights are the gates the chip computes", () => {
  const run = simulator(chip);
  for (const amount of [1, 125, 126, 175, 176, 200, 201, 65_535]) for (const spent of [0, 75, 125, 200]) for (const approved of [false, true]) {
    const input = packPolicy(amount, spent, approved ? 0 : spent, approved, 14);
    const values = signals(model, input);
    assert.equal(values.at(-2)! | (values.at(-1)! << 1), run(input)[0] & 3, `amount ${amount}, spent ${spent}, approved ${approved}`);
  }
});

test("every gate and pin gets a cell inside the die, wide or tall", () => {
  for (const [w, h] of [[1312, 560], [350, 585]]) {
    const {boxes, outs} = layout(model, w, h);
    const placed = [...boxes.slice(2), ...outs];
    assert.equal(placed.length, chip.nIn + model.gates.length + chip.nOut);
    for (const [x, y, bw, bh] of placed) assert.ok(x >= 0 && y >= 0 && x + bw <= w && y + bh <= h);
  }
});
