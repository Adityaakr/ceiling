import assert from "node:assert/strict";
import {test} from "node:test";
import {getBytes, ZeroAddress, ZeroHash} from "ethers";
import {compilePolicy, demoPolicy, simulator, unpack} from "../chips/index.js";
import {certify, verify} from "./certificate.js";
import {prove} from "./proof.js";

test("certificate rechecks and rejects forged metadata and changed bytes", async () => {
  const chip = compilePolicy(demoPolicy);
  const source = {chip, nState: 0, gates: chip.netlist.length / 7, chainId: 0, block: 0,
    circuitId: 0, processor: ZeroAddress, circuitImplementation: ZeroAddress};
  const cert = await certify(source, demoPolicy, ZeroHash);
  await verify(cert, source, ZeroHash);
  await assert.rejects(verify({...cert, ceilingPerDay: 1}, source, ZeroHash), /does not match/);
  const changed = compilePolicy({...demoPolicy, holdAbove: 999});
  await assert.rejects(verify(cert, {...source, chip: changed, gates: changed.netlist.length / 7},
    ZeroHash), /does not match/);
  await assert.rejects(certify({...source, nState: 1}, demoPolicy, ZeroHash), /metadata/);
  const malformed = {...chip, netlist: chip.netlist.slice()};
  malformed.netlist[0] = 1;
  await assert.rejects(prove(malformed, demoPolicy), /Invalid NAND/);
});

test("P2 returns a concrete input for an overstated guarantee", async () => {
  const chip = compilePolicy({...demoPolicy, capDay: 2400});
  const {properties} = await prove(chip, demoPolicy);
  assert.equal(typeof properties.P2, "object");
  if (typeof properties.P2 !== "object") throw new Error("Expected counterexample");
  const input = getBytes(properties.P2.counterexample);
  const bits = unpack(input);
  assert.ok(Number(bits & 65535n) + Number((bits >> 16n) & 65535n) > demoPolicy.capDay);
  assert.ok(simulator(chip)(input)[0] & 1);
});
