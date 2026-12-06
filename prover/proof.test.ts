import assert from "node:assert/strict";
import {test} from "node:test";
import {getBytes, keccak256, ZeroAddress, ZeroHash} from "ethers";
import {adder16, closureGateCount, compilePolicy, compilePolicyRef, demoPolicy, le16, le5,
  refKey, simulator, unpack, type Chip, type PolicyCells} from "../chips/index.js";
import {certify, verify, type RefClosureRecord} from "./certificate.js";
import {prove} from "./proof.js";

test("certificate rechecks and rejects forged metadata and changed bytes", async () => {
  const chip = compilePolicy(demoPolicy);
  const source = {chip, nState: 0, gates: chip.netlist.length / 7, chainId: 0, block: 0,
    circuitId: 0, processor: ZeroAddress, circuitImplementation: ZeroAddress, beaconOwner: ZeroAddress};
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

test("REF certificate proves P1–P6 and fails when a cell hash changes", {timeout: 120_000}, async () => {
  const cpu = "0x00000000000000000000000000000000000000c1";
  const refs: PolicyCells = {
    adder16: {cpu, id: 1n, nIn: 32, nOut: 17},
    le16: {cpu, id: 2n, nIn: 32, nOut: 1},
    le5: {cpu, id: 3n, nIn: 10, nOut: 1},
  };
  const chips = new Map<string, Chip>([
    [refKey(cpu, 1n), adder16], [refKey(cpu, 2n), le16], [refKey(cpu, 3n), le5],
  ]);
  const chip = compilePolicyRef(demoPolicy, refs);
  const refClosure: RefClosureRecord[] = [
    {cpu, id: 2, ...shape(le16), gateCount: 130, chip: le16},
    {cpu, id: 1, ...shape(adder16), gateCount: 174, chip: adder16},
    {cpu, id: 3, ...shape(le5), gateCount: 42, chip: le5},
  ];
  const source = {chip, nState: 0, gates: closureGateCount(chip, chips), chainId: 0, block: 0, circuitId: 7,
    processor: cpu, circuitImplementation: ZeroAddress, beaconOwner: ZeroAddress, refClosure};
  const cert = await certify(source, demoPolicy, ZeroHash);
  assert.deepEqual(Object.values(cert.properties), ["proven", "proven", "proven", "proven", "proven", "proven"]);
  assert.equal(cert.gates, 1110);
  assert.equal(cert.beaconOwner, ZeroAddress);
  assert.deepEqual(cert.refClosure.map(entry => entry.gateCount), [130, 174, 42]);
  await verify(cert, source, ZeroHash);

  await assert.rejects(verify({
    ...cert,
    refClosure: cert.refClosure.map((entry, index) => index === 0 ? {...entry, netlistKeccak: ZeroHash} : entry),
  }, source, ZeroHash), /REF closure hash mismatch/);

  const tamperedNetlist = Uint8Array.from(le16.netlist);
  tamperedNetlist[3] ^= 1;
  const tampered = {...le16, netlist: tamperedNetlist};
  await assert.rejects(verify(cert, {...source, refClosure: refClosure.map((entry, index) =>
    index === 0 ? {...entry, chip: tampered} : entry)}, ZeroHash), /REF closure hash mismatch/);

  await assert.rejects(certify({...source, processor: ZeroAddress}, demoPolicy, ZeroHash),
    /REF target must be a circuit on this processor/);
});

function shape(chip: Chip) {
  return {netlistKeccak: keccak256(chip.netlist), nIn: chip.nIn, nOut: chip.nOut, nState: 0};
}
