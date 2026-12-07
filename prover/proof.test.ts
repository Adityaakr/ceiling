import assert from "node:assert/strict";
import {execFile} from "node:child_process";
import {mkdtemp, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {test} from "node:test";
import {fileURLToPath} from "node:url";
import {promisify} from "node:util";
import {getBytes, ZeroAddress, ZeroHash} from "ethers";
import {compileClaims, compilePolicy, compilePricing, demoPolicy, simulator, unpack} from "../chips/index.js";
import {certify, verify} from "./certificate.js";
import {prove} from "./proof.js";

const exec = promisify(execFile);
const root = fileURLToPath(new URL("..", import.meta.url));
const tsx = fileURLToPath(new URL("../node_modules/tsx/dist/cli.mjs", import.meta.url));

async function ceiling(args: string[]) {
  try {
    return (await exec(process.execPath, [tsx, "prover/cli.ts", ...args], {cwd: root})).stdout;
  } catch (error) {
    const failed = error as {stdout?: string; stderr?: string; message?: string};
    throw new Error([failed.stderr, failed.stdout, failed.message].filter(Boolean).join("\n"));
  }
}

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

test("pricing and claims netlists fail with the pin counts", async () => {
  for (const chip of [compilePricing(), compileClaims()]) {
    await assert.rejects(prove(chip, demoPolicy), (error: Error) => {
      assert.match(error.message, /Not a Ceiling policy chip/);
      assert.match(error.message, new RegExp(`${chip.nIn} inputs and ${chip.nOut} outputs`));
      assert.equal(error.message.includes("Expected Ceiling policy pins"), false);
      return true;
    });
  }
});

test("prove and verify name a non-policy netlist", async () => {
  const dir = await mkdtemp(join(tmpdir(), "ceiling-pins-"));
  const pricing = join(dir, "pricing.json");
  const claims = join(dir, "claims.json");
  const cert = join(dir, "cert.json");
  await ceiling(["compile", "pricing", "--out", pricing]);
  await ceiling(["compile", "claims", "--out", claims]);
  await writeFile(cert, JSON.stringify({params: demoPolicy}));
  await assert.rejects(ceiling(["prove", "--netlist", pricing]), (error: Error) => {
    assert.match(error.message, /22 inputs and 16 outputs/);
    assert.equal(error.message.includes("Expected Ceiling policy pins"), false);
    return true;
  });
  await assert.rejects(ceiling(["prove", "--netlist", claims]), /44 inputs and 16 outputs/);
  await assert.rejects(ceiling(["verify", cert, "--netlist", pricing]), /Not a Ceiling policy chip/);
  await assert.rejects(ceiling(["verify", cert, "--netlist", claims]), /Not a Ceiling policy chip/);
});
