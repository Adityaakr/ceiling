import { hexlify } from "ethers";
import { adder16, compilePolicy, compilePolicyRef, demoPolicy, le16, le5, cellShapes, type CellRef } from "./index.js";

const [cpu, adderId, le16Id, le5Id] = process.argv.slice(2);
if (!cpu || !adderId || !le16Id || !le5Id) {
  throw new Error("Usage: export-ref.ts CPU ADDER_ID LE16_ID LE5_ID");
}
const cell = (id: string, shape: {nIn: number; nOut: number}): CellRef =>
  ({cpu, id: BigInt(id), nIn: shape.nIn, nOut: shape.nOut});
const cells = {
  adder16: cell(adderId, cellShapes.adder16),
  le16: cell(le16Id, cellShapes.le16),
  le5: cell(le5Id, cellShapes.le5),
};
const bad = {...demoPolicy, capTx: 65534, capTxNew: 65534, capDay: 65534, capDayNew: 65534, holdAbove: 65534};
process.stdout.write(JSON.stringify({
  adder16: hexlify(adder16.netlist),
  le16: hexlify(le16.netlist),
  le5: hexlify(le5.netlist),
  flat: hexlify(compilePolicy(demoPolicy).netlist),
  policy: hexlify(compilePolicyRef(demoPolicy, cells).netlist),
  bad: hexlify(compilePolicyRef(bad, cells).netlist),
}));
