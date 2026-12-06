import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Wallet, keccak256, toUtf8Bytes } from "ethers";
import { compileClaims, compilePolicy, compilePricing, demoPolicy } from "./index.js";
import { checkEval } from "./tapeout.js";
import { writeJournal } from "./tapeout-mainnet.js";
import { accountFromEnv, assertCanSend, assertDistinctPaths, assertOutsideWorktree, buildPlan, canonicalJson, decide,
  loadPolicyParams, maxDeployFeeUnits, mergeDeployment, parseArgs, parseEvalCases, pinnedFactory,
  planHash, renderPlan, renderReport, type PlanInput, type SendContext } from "./tapeout-plan.js";

test("checkEval is imported without starting the fork runner", () => {
  assert.equal(typeof checkEval, "function");
});

test("default chips are 370, 383 and 539 NAND", () => {
  const gates = [compilePricing(), compileClaims(), compilePolicy(demoPolicy)]
    .map(chip => chip.netlist.length / 7);
  assert.deepEqual(gates, [370, 383, 539]);
  assert.equal(gates.reduce((sum, count) => sum + count, 0), 1292);
});

function sample(overrides: Partial<PlanInput> = {}): PlanInput {
  return {
    account: "0x0000000000000000000000000000000000000001",
    processorName: "Ceiling",
    chainId: 196,
    factory: pinnedFactory,
    mode: "mainnet",
    bemDecimals: 8,
    deployFee: 10_000_000n,
    bemBalance: 0n,
    okbWei: 0n,
    gasPrice: 20_000_001n,
    protocolFee: 1_000_000n,
    mintPrice: 0n,
    tapeoutFee: 1_300_000_000_000_000n,
    nandHeld: 0n,
    processor: null,
    factoryAllowance: 0n,
    transistorAllowance: 0n,
    chips: [
      {name: "pricing", gates: 370, hash: "0x11", tapedOut: false},
      {name: "claims", gates: 383, hash: "0x22", tapedOut: false},
      {name: "policy", gates: 539, hash: "0x33", tapedOut: false},
    ],
    verified: false,
    ...overrides,
  };
}

test("planHash is deterministic and covers the plan", () => {
  const plan = buildPlan(sample());
  assert.equal(plan.nandToMint, "1292");
  assert.equal(plan.tapeoutCount, 3);
  assert.equal(planHash(plan), planHash(buildPlan(sample())));
  assert.equal(planHash(plan), keccak256(toUtf8Bytes(canonicalJson(plan))));
  assert.equal(canonicalJson({b: 1, a: {d: 2, c: [3, 1]}}), canonicalJson({a: {c: [3, 1], d: 2}, b: 1}));
  assert.notEqual(planHash(plan), planHash(buildPlan(sample({deployFee: 10_000_001n}))));
  assert.equal(plan.deployFeeBem, "0.1");
  assert.equal(plan.mintProtocolFeeBem, "0.01");
  assert.equal(plan.requiredBem, "11000000");
});

test("an extra policy mints only the missing NAND", () => {
  const plan = buildPlan(sample({
    processor: "0x0000000000000000000000000000000000000002",
    nandHeld: 100n,
    factoryAllowance: 10_000_000n,
    chips: [
      {name: "pricing", gates: 370, hash: "0x11", tapedOut: true},
      {name: "claims", gates: 383, hash: "0x22", tapedOut: true},
      {name: "policy", gates: 539, hash: "0x33", tapedOut: true},
      {name: "api-buyer", gates: 540, hash: "0x44", tapedOut: false},
    ],
  }));
  assert.equal(plan.nandToMint, "440");
  assert.equal(plan.tapeoutCount, 1);
  assert.deepEqual(plan.steps.map(step => step.action), ["approve", "mint", "tapeout"]);
  assert.equal(plan.steps[0].target, "transistors");
  assert.equal(plan.steps[2].target, "api-buyer");
});

test("dry-run output keeps today's tape-out summary", () => {
  const plan = buildPlan(sample());
  const hash = planHash(plan);
  const text = renderPlan(plan, {planHash: hash, readBlock: 77});
  const legacy = JSON.parse(text.split("\n")[0]);
  const full = JSON.parse(text.slice(text.indexOf("\n") + 1));
  assert.deepEqual(legacy, {
    account: plan.account,
    processorName: plan.processorName,
    deployFeeBemUnits: plan.deployFeeBemUnits,
    bemBalance: plan.bemBalance,
    okbWei: plan.okbWei,
    chips: plan.chips.map(({name, gates, hash: chipHash}) => ({name, gates, hash: chipHash})),
  });
  assert.equal(full.account, legacy.account);
  assert.equal(full.processorName, legacy.processorName);
  assert.equal(full.deployFeeBemUnits, legacy.deployFeeBemUnits);
  assert.equal(full.bemBalance, legacy.bemBalance);
  assert.equal(full.okbWei, legacy.okbWei);
  assert.deepEqual(full.chips.map(({name, gates, hash: chipHash}: {name: string, gates: number, hash: string}) =>
    ({name, gates, hash: chipHash})), legacy.chips);
  assert.equal(full.planHash, hash);
  assert.equal(full.readBlock, 77);
});

function healthy(overrides: Partial<SendContext> = {}): SendContext {
  const hash = `0x${"ab".repeat(32)}`;
  return {
    fork: false, sendFlag: true, confirm: hash, planHash: hash, mainnetSend: "1",
    rpc: "https://rpc.xlayer.tech", chainId: 196n, factory: pinnedFactory, mintPrice: 0n,
    deployFee: 10_000_000n, bemDecimals: 8, bemBalance: 20_000_000n, requiredBem: 11_000_000n,
    okbWei: 10n ** 18n, requiredOkbWei: 10n ** 15n, ...overrides,
  };
}

test("send refuses without each of the three guards", () => {
  assert.throws(() => assertCanSend(healthy({sendFlag: false})), /without --send/);
  assert.throws(() => assertCanSend(healthy({mainnetSend: undefined})), /without CEILING_MAINNET_SEND=1/);
  assert.throws(() => assertCanSend(healthy({confirm: undefined})), /without --confirm <planHash>/);
  assert.throws(() => assertCanSend(healthy({confirm: `0x${"cd".repeat(32)}`})), /does not match planHash/);
  assert.equal(decide(healthy({sendFlag: false, mainnetSend: "1", confirm: healthy().planHash})), "dry-run");
  assert.equal(decide(healthy({sendFlag: false, mainnetSend: undefined, confirm: undefined})), "dry-run");
  assert.equal(decide(healthy()), "send");
});

test("send refuses on the wrong chain, factory, mint price, fee, or balance", () => {
  assert.throws(() => assertCanSend(healthy({chainId: 1n})), /chain ID 196/);
  assert.throws(() => assertCanSend(healthy({factory: "0x0000000000000000000000000000000000000001"})),
    /factory address differs/);
  assert.throws(() => assertCanSend(healthy({mintPrice: 1n})), /zero NAND mint price/);
  assert.equal(maxDeployFeeUnits(8), 15_000_000n);
  assert.throws(() => assertCanSend(healthy({deployFee: 15_000_001n})), /exceeds 0.15 BEM/);
  assert.equal(decide(healthy({deployFee: 15_000_000n})), "send");
  assert.throws(() => assertCanSend(healthy({bemBalance: 1n})), /BEM balance is short/);
  assert.throws(() => assertCanSend(healthy({okbWei: 1n})), /OKB balance is short/);
});

test("fork sends use the loopback guard and not --send", () => {
  const fork = healthy({fork: true, sendFlag: false, rpc: "http://127.0.0.1:18547"});
  assert.equal(decide({...fork, forkSend: undefined}), "dry-run");
  assert.throws(() => decide({...fork, forkSend: "1", rpc: "https://rpc.xlayer.tech"}), /loopback Anvil RPC/);
  assert.throws(() => decide({...fork, sendFlag: true, forkSend: "1"}), /not --send/);
  assert.equal(decide({...fork, forkSend: "1"}), "send");
});

test("log output contains no key material", () => {
  const key = new Wallet(`0x${randomBytes(32).toString("hex")}`).privateKey;
  const lines: string[] = [];
  const original = console.log;
  console.log = (line?: unknown) => { lines.push(String(line)); };
  try {
    console.log(renderReport({CEILING_DEPLOYER_KEY: key}, sample()).trimEnd());
    assert.throws(() => accountFromEnv({CEILING_DEPLOYER_KEY: `${key}zz`}), (error: Error) => {
      assert.equal(error.message.includes(key), false);
      assert.match(error.message, /Invalid CEILING_DEPLOYER_KEY/);
      return true;
    });
  } finally {
    console.log = original;
  }
  const output = lines.join("\n");
  assert.equal(output.includes(key), false);
  assert.equal(output.toLowerCase().includes(key.slice(2).toLowerCase()), false);
  assert.match(output, new RegExp(new Wallet(key).address.slice(2), "i"));
});

test("state file stays outside the worktree, mode 0600, and key-free", async () => {
  const root = new URL("..", import.meta.url).pathname;
  assert.throws(() => assertOutsideWorktree(join(root, "chips", "state.json"), root), /outside the worktree/);
  assert.throws(() => assertDistinctPaths("/tmp/ceiling-state.json", "/tmp/ceiling-state.json"), /different paths/);
  const dir = mkdtempSync(join(tmpdir(), "ceiling-tapeout-"));
  const path = join(dir, "state.json");
  const key = new Wallet(`0x${randomBytes(32).toString("hex")}`).privateKey;
  const journal = {
    mode: "fork" as const, forkHash: null, account: new Wallet(key).address, processorName: "Ceiling",
    txs: {}, ids: {}, verifiedHashes: {}, evalCases: 0,
  };
  await assert.rejects(writeJournal(path, key, {...journal, processorName: key}), (error: Error) => {
    assert.equal(error.message.includes(key), false);
    assert.match(error.message, /key material/);
    return true;
  });
  await writeJournal(path, key, journal);
  assert.equal(statSync(path).mode & 0o777, 0o600);
  const text = readFileSync(path, "utf8");
  assert.equal(text.includes(key), false);
  assert.equal(text.includes(key.slice(2)), false);
  rmSync(dir, {recursive: true});
});

test("template placeholders use the plan's numbers and mark gaps", () => {
  const file = JSON.parse(readFileSync(new URL("../deployments/templates.json", import.meta.url), "utf8"));
  const byId = Object.fromEntries(file.templates.map((template: {id: string}) => [template.id, template]));
  assert.equal(byId["api-buyer"].params.capDay, 2000);
  assert.equal(byId["api-buyer"].params.capDayNew, 500);
  assert.equal(byId["api-buyer"].params.holdAbove, 1000);
  assert.equal(byId["api-buyer"].exampleWeeklyPremiumCents, 109);
  assert.equal(byId["social-tipper"].params.capDay, 1000);
  assert.equal(byId["social-tipper"].params.capDayNew, 1000);
  assert.equal(byId["social-tipper"].params.holdAbove, 500);
  assert.equal(byId["social-tipper"].exampleWeeklyPremiumCents, 81);
  assert.equal(byId.shopper.params.capDay, 10000);
  assert.equal(byId.shopper.params.capDayNew, 5000);
  assert.equal(byId.shopper.exampleWeeklyPremiumCents, 312);
  assert.match(JSON.stringify(file), /TODO\(aditya\)/);
  assert.throws(() => loadPolicyParams(byId["api-buyer"]), RangeError);
  assert.deepEqual(loadPolicyParams({
    capTx: 1500, capTxNew: 500, capDay: 2000, capDayNew: 500, holdAbove: 1000, hourStart: 0, hourEnd: 24,
  }), {capTx: 1500, capTxNew: 500, capDay: 2000, capDayNew: 500, holdAbove: 1000, hourStart: 0, hourEnd: 24});
});

test("deployment merge keeps existing fields and adds tape-out records", () => {
  const merged = mergeDeployment({chainId: 1, pool: "0xabc", circuits: {pricing: "9"}}, {
    processor: pinnedFactory,
    circuits: {claims: "2"},
    netlistHashes: {claims: "0x22"},
    txs: {createCPU: "0x33"},
    block: 10,
  }) as Record<string, unknown>;
  assert.equal(merged.pool, "0xabc");
  assert.equal(merged.chainId, 196);
  assert.deepEqual(merged.circuits, {pricing: "9", claims: "2"});
  assert.equal(merged.block, 10);
});

test("argument and eval-count parsing", () => {
  assert.deepEqual(parseArgs(["--fork", "--policy", "a.json", "--name", "API buyer", "--eval-cases", "32"]), {
    send: false, fork: true, confirm: undefined, policy: "a.json", name: "API buyer", evalCases: 32,
  });
  assert.throws(() => parseArgs(["--policy", "a.json"]), /requires --name/);
  assert.throws(() => parseArgs(["--send", "--wat"]), /Unknown argument/);
  assert.equal(parseEvalCases(undefined), 10_000);
  assert.throws(() => parseEvalCases("0"), /Invalid eval sample count/);
  assert.throws(() => parseEvalCases(10_001), /Invalid eval sample count/);
});
