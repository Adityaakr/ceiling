import assert from "node:assert/strict";
import { test } from "node:test";
import { getAddress } from "ethers";
import { demoPolicy } from "../chips/index.js";
import { factoryAddress } from "../prover/chain.js";
import {
  BEM, BUDGETS, CENT, FACTORY, MIN_DEPLOYER_OKB, MIN_OWNER_USDT, USDT0, assertPublicAddress, authorizeSend,
  buildPlan, buildStatus, centsToBase, checkDistinctRoles, decimalFlag, decimalToBase, evaluatePreflight,
  formatBalances, formatCents, formatTable, formatUnits, memoText, minBem, parseBudget, parseDeployment, loadRecord,
  parseTapeoutState, planHash, preflightExit, premiumCents, premiumSplit, redact, remainingUsdt, resolveRoles,
  rolesFromEnv, takeFlags, type DeploymentFile, type PreflightSnapshot, type Roles, type Wiring,
} from "./shared.js";

const owner = getAddress("0x0000000000000000000000000000000000000001");
const agent = getAddress("0x0000000000000000000000000000000000000002");
const deployer = getAddress("0x0000000000000000000000000000000000000003");
const prover = getAddress("0x0000000000000000000000000000000000000004");
const treasury = getAddress("0x0000000000000000000000000000000000000005");
const flagger = getAddress("0x0000000000000000000000000000000000000006");
const flagger2 = getAddress("0x0000000000000000000000000000000000000007");
const reviewerA = getAddress("0x0000000000000000000000000000000000000008");
const reviewerB = getAddress("0x0000000000000000000000000000000000000009");
const reviewerC = getAddress("0x000000000000000000000000000000000000000a");
const token = getAddress("0x0000000000000000000000000000000000000011");
const processor = getAddress("0x0000000000000000000000000000000000000012");
const factory = getAddress("0x0000000000000000000000000000000000000013");
const registry = getAddress("0x0000000000000000000000000000000000000014");
const cover = getAddress("0x0000000000000000000000000000000000000015");
const claims = getAddress("0x0000000000000000000000000000000000000016");
const pool = getAddress("0x0000000000000000000000000000000000000017");
const codehash = `0x${"ab".repeat(32)}`;

function roles(extra: Partial<Roles> = {}): Roles {
  return { deployer, owner, agent, prover, flagger, flagger2, reviewerA, reviewerB, reviewerC, treasury, ...extra };
}

function deployment(extra: Record<string, unknown> = {}): DeploymentFile {
  return parseDeployment({
    chainId: 196, token, processor, factory, registry, cover, claims, pool,
    treasury, prover, flagger, pricingChip: "1", claimsChip: "2", policyChip: "3",
    vaultCodehash: codehash, ...extra,
  });
}

function wiring(file: DeploymentFile): Wiring {
  return {
    code: { token: true, processor: true, factory: true, registry: true, cover: true, claims: true, pool: true, flags: true },
    coverFactory: file.factory, coverPool: file.pool, coverRegistry: file.registry, coverTreasury: file.treasury,
    coverPricingChip: 1n, poolToken: file.token, poolCover: file.cover, poolClaims: file.claims,
    registryProcessor: file.processor, registryProver: file.prover, factoryCodehash: codehash,
    claimsCover: file.cover, claimsFlags: file.flags, claimsChip: 2n, implementationPool: file.pool,
    flaggerListed: true,
  };
}

function readySnapshot(file: DeploymentFile): PreflightSnapshot {
  const funded = { okb: decimalToBase("1", 18), bem: decimalToBase("1", 8), usdt: decimalToBase("1", 6) };
  return {
    nowSeconds: 1_000_000n,
    chainId: 196n,
    blockNumber: 77_763_195n,
    blockTimestamp: 999_990n,
    syncing: false,
    usdtDecimals: 6,
    bemDecimals: 8,
    tokenCode: true,
    bemCode: true,
    roles: roles(),
    balances: {
      deployer: { okb: MIN_DEPLOYER_OKB, bem: minBem(8), usdt: 0n },
      owner: { ...funded, usdt: MIN_OWNER_USDT },
      agent: funded, prover: funded, flagger: funded, flagger2: funded,
      reviewerA: funded, reviewerB: funded, reviewerC: funded, treasury: funded,
    },
    processor,
    processorIsCpu: true,
    chips: [
      { name: "pricing", id: "1", nIn: 22, nOut: 16, nState: 0, gates: 300 },
      { name: "claims", id: "2", nIn: 44, nOut: 16, nState: 0, gates: 300 },
      { name: "policy", id: "3", nIn: 54, nOut: 2, nState: 0, gates: 471 },
    ],
    deployment: file,
    wiring: wiring(file),
    pool: { totalAssets: decimalToBase("200", 6), locked: 0n, premiumsEarned: 0n, claimsPaid: 0n },
    limitCents: 14_000n,
    forkRpc: false,
    certificate: { id: `0x${"11".repeat(32)}`, valid: true, capDay: 2_000n },
  };
}

test("known X Layer addresses and cent conversion", () => {
  assert.equal(getAddress(FACTORY), getAddress(factoryAddress));
  assert.equal(USDT0, "0x779Ded0c9e1022225f8E0630b35a9b54bE713736");
  assert.equal(BEM, "0x60e62Efa9405d6873C5deaBD4E6CC91c25363952");
  assert.equal(CENT, 10_000n);
  assert.equal(centsToBase(1n), 10_000n);
  assert.equal(centsToBase(109n), 1_090_000n);
  assert.equal(decimalToBase("0.15", 18), 150_000_000_000_000_000n);
  assert.equal(decimalToBase("0.2", 8), 20_000_000n);
  assert.equal(decimalToBase("250", 6), 250_000_000n);
  assert.equal(formatUnits(20_000_000n, 8), "0.2");
  assert.equal(formatCents(109n), "$1.09");
  assert.equal(formatCents(14_000n), "$140.00");
});

test("pricing formula matches the three template policies", () => {
  assert.equal(premiumCents(14_000n, { capDay: 2_000n, capDayNew: 500n, capTx: 1_500n, holdAbove: 1_000n }), 109n);
  assert.equal(premiumCents(7_000n, { capDay: 1_000n, capDayNew: 1_000n, capTx: 1_000n, holdAbove: 500n }), 81n);
  assert.equal(premiumCents(20_000n, { capDay: 10_000n, capDayNew: 5_000n, capTx: 5_000n, holdAbove: 5_000n }), 312n);
  assert.equal(premiumCents(14_000n, {
    capDay: BigInt(demoPolicy.capDay), capDayNew: BigInt(demoPolicy.capDayNew),
    capTx: BigInt(demoPolicy.capTx), holdAbove: BigInt(demoPolicy.holdAbove),
  }), 109n);
  const split = premiumSplit(109n);
  assert.equal(split.base, 1_090_000n);
  assert.equal(split.treasury, 163_500n);
  assert.equal(split.pool, 926_500n);
  assert.throws(() => premiumCents(14_001n, { capDay: 2_000n, capDayNew: 500n, capTx: 1_500n, holdAbove: 1_000n }),
    /7 times/);
});

test("roles stay distinct and public", () => {
  assert.equal(checkDistinctRoles(roles({ flagger: prover })), undefined);
  assert.match(checkDistinctRoles(roles({ owner: deployer })) ?? "", /vault owner/);
  assert.match(checkDistinctRoles(roles({ flagger: owner })) ?? "", /Flagger/);
  assert.match(checkDistinctRoles(roles({ flagger2: flagger })) ?? "", /two flaggers/);
  assert.match(checkDistinctRoles(roles({ reviewerC: reviewerA })) ?? "", /Reviewers/);
  const secret = `0x${"ab".repeat(32)}`;
  assert.throws(() => assertPublicAddress(secret, "owner"), /not a private key/);
  assert.throws(() => assertPublicAddress("one two three four five six seven eight nine ten eleven twelve", "owner"),
    /mnemonic/);
  for (const value of [secret, "alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu"]) {
    try {
      assertPublicAddress(value, "owner");
      assert.fail("expected a rejection");
    } catch (error) {
      assert.equal(String(error).includes(value), false);
    }
  }
  const loaded = rolesFromEnv({
    CEILING_OWNER_KEY: secret, CEILING_REVIEWER_A_KEY: secret, CEILING_OWNER: owner, CEILING_DEPLOYER: deployer,
    CEILING_REVIEWER_A: reviewerA,
  });
  assert.equal(loaded.reviewerA, reviewerA);
  assert.equal(loaded.owner, owner);
  assert.equal(JSON.stringify(loaded).includes("abab"), false);
  assert.match(resolveRoles({ deployer, agent, prover, flagger, treasury }).error ?? "", /owner/);
});

test("redact removes key material and not ordinary hashes", () => {
  const secret = `0x${"cd".repeat(32)}`;
  const saved: [string, string | undefined][] = [];
  for (const name of Object.keys(process.env)) {
    if (/(KEY|MNEMONIC|SECRET|PASSWORD)/i.test(name)) {
      saved.push([name, process.env[name]]);
      delete process.env[name];
    }
  }
  process.env.CEILING_OWNER_KEY = secret;
  try {
    const text = redact(`owner key ${secret} bare ${secret.slice(2)} quote ${codehash} rpc ?api_key=abc`);
    assert.equal(text.includes("cdcd"), false);
    assert.match(text, /\[redacted\]/);
    assert.match(text, new RegExp(codehash));
    assert.match(text, /api_key=\[redacted\]/);
  } finally {
    delete process.env.CEILING_OWNER_KEY;
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});

test("deployment record matches the hygiene schema and rejects secrets", () => {
  const file = deployment();
  assert.equal(file.chainId, 196);
  assert.equal(file.pricingChip, "1");
  assert.equal(file.vaultCodehash, codehash);
  assert.deepEqual(file.extra, []);
  const numeric = parseDeployment({
    chainId: "196", token, processor, factory, registry, cover, claims, pool, pricingChip: 4,
  });
  assert.equal(numeric.pricingChip, "4");
  assert.throws(() => parseDeployment({ chainId: 1, token, processor, factory, registry, cover, claims, pool }),
    /196/);
  assert.throws(() => parseDeployment({
    chainId: 196, token, processor, factory, registry, cover, claims, pool, ownerKey: "nope",
  }), /Refusing field/);
  const mnemonic = "legal winner thank year wave sausage worth useful legal winner thank yellow";
  assert.throws(() => parseDeployment({
    chainId: 196, token, processor, factory, registry, cover, claims, pool, note: mnemonic,
  }), /mnemonic/);
  try {
    parseDeployment({ chainId: 196, token, processor, factory, registry, cover, claims, pool, note: mnemonic });
  } catch (error) {
    assert.equal(String(error).includes("sausage"), false);
  }
  const tapeoutOnly = loadRecord({
    chainId: 196, processor, circuits: { pricing: "4", claims: "5", policy: "3" },
    netlistHashes: { pricing: codehash }, txs: { createCPU: codehash }, block: 8,
  });
  assert.equal(tapeoutOnly.tapeoutOnly, true);
  assert.equal(tapeoutOnly.chips.pricing, "4");
  assert.equal(tapeoutOnly.chips.claims, "5");
  const stale = deployment();
  stale.vaultCodehash = `0x${"cd".repeat(32)}`;
  const staleChecks = evaluatePreflight({ ...readySnapshot(deployment()), deployment: stale,
    wiring: wiring(stale) }, "deploy");
  assert.equal(preflightExit(staleChecks), 1);
  assert.match(formatTable(staleChecks), /vault codehash\s+NO-GO/);
  const tapeout = parseTapeoutState({ processor, ids: { pricing: "1", claims: 2, policy: "3" } });
  assert.equal(tapeout.processor, processor);
  assert.deepEqual(tapeout.chips, { pricing: "1", claims: "2", policy: "3" });
});

test("send gates default to dry-run and require every mainnet control", () => {
  const confirm = `0x${"12".repeat(32)}`;
  const base = { confirm, chainId: 196n, mainnetSend: false, forkSend: false };
  assert.equal(authorizeSend({ ...base, send: false, rpc: "https://rpc.xlayer.tech", mainnetSend: true, forkSend: true }),
    "dry-run");
  assert.throws(() => authorizeSend({ ...base, send: true, confirm: undefined, rpc: "https://rpc.xlayer.tech" }),
    /--confirm/);
  assert.equal(authorizeSend({ ...base, send: true, rpc: "http://127.0.0.1:18547", forkSend: true }), "fork");
  assert.throws(() => authorizeSend({ ...base, send: true, rpc: "http://127.0.0.1:18547", forkSend: true, mainnetSend: true }),
    /Unset CEILING_MAINNET_SEND/);
  assert.throws(() => authorizeSend({ ...base, send: true, rpc: "http://127.0.0.1:18547" }), /CEILING_FORK_SEND/);
  assert.throws(() => authorizeSend({ ...base, send: true, rpc: "http://localhost:18547", forkSend: true }),
    /CEILING_MAINNET_SEND/);
  assert.equal(authorizeSend({ ...base, send: true, rpc: "https://rpc.xlayer.tech", mainnetSend: true }), "mainnet");
  assert.throws(() => authorizeSend({ ...base, send: true, rpc: "https://rpc.xlayer.tech", mainnetSend: true, forkSend: true }),
    /Unset CEILING_FORK_SEND/);
  assert.throws(() => authorizeSend({ ...base, send: true, rpc: "https://rpc.xlayer.tech", mainnetSend: true, chainId: 1n }),
    /chain ID/);
  assert.throws(() => authorizeSend({ ...base, send: true, rpc: "http://user:pass@127.0.0.1:18547", forkSend: true }),
    /credentials/);
});

test("confirm hash binds the quote and omits secrets", () => {
  const file = deployment();
  const plan = buildPlan({
    deployment: file, owner, agent, certificate: `0x${"11".repeat(32)}`, circuitId: "3",
    limitCents: 14_000n, premiumCents: 109n, fundBaseUnits: 20_000_000n, seedBaseUnits: 0n,
  });
  const again = buildPlan({
    deployment: file, owner, agent, certificate: `0x${"11".repeat(32)}`, circuitId: "3",
    limitCents: 14_000n, premiumCents: 109n, fundBaseUnits: 20_000_000n, seedBaseUnits: 0n,
  });
  assert.equal(planHash(plan), planHash(again));
  assert.notEqual(planHash(plan), planHash({ ...plan, limitCents: "14001" }));
  assert.equal(JSON.stringify(plan).includes("KEY"), false);
  assert.deepEqual(plan.steps, ["createVault", "fundVault", "buy"]);
  assert.equal(remainingUsdt({
    seedBaseUnits: 200_000_000n, fundBaseUnits: 20_000_000n, premiumBaseUnits: 1_090_000n,
    completed: ["deposit", "createVault", "fundVault", "buy"],
  }), 0n);
  assert.equal(remainingUsdt({
    seedBaseUnits: 200_000_000n, fundBaseUnits: 20_000_000n, premiumBaseUnits: 1_090_000n, completed: ["deposit"],
  }), 21_090_000n);
  assert.throws(() => buildPlan({
    deployment: file, owner, agent, fundBaseUnits: 1n, seedBaseUnits: 0n,
  }), /certificate/);
});

test("preflight table is go and no-go without printing balances as a pass", () => {
  const file = deployment();
  const snapshot = readySnapshot(file);
  const checks = evaluatePreflight(snapshot, "all");
  assert.equal(preflightExit(checks), 0);
  const table = formatTable(checks);
  assert.match(table, /chain\s+chain id\s+GO\s+196/);
  assert.match(table, /deployer OKB\s+GO/);
  assert.match(table, /deployer BEM\s+GO/);
  assert.match(table, /owner USDT0\s+GO/);
  assert.match(table, /policy shape\s+GO/);
  assert.match(table, /deployment wiring\s+GO/);
  assert.match(table, /pool solvency\s+GO/);
  assert.match(table, /free capital\s+GO/);
  const poor = structuredClone(snapshot);
  poor.balances!.deployer.okb = MIN_DEPLOYER_OKB - 1n;
  poor.balances!.deployer.bem = minBem(8) - 1n;
  poor.balances!.owner.usdt = MIN_OWNER_USDT - 1n;
  const failed = evaluatePreflight(poor, "fund");
  assert.equal(preflightExit(failed), 1);
  const failedTable = formatTable(failed);
  assert.match(failedTable, /deployer OKB\s+NO-GO/);
  assert.match(failedTable, /deployer BEM\s+NO-GO/);
  assert.match(failedTable, /owner USDT0\s+NO-GO/);
  const report = formatBalances(snapshot.roles!, snapshot.balances!, 8);
  assert.match(report, new RegExp(deployer));
  assert.match(report, /0\.2 BEM/);
  assert.match(report, /250 USDT0/);
  const forked = structuredClone(snapshot);
  forked.deployment = deployment({ fork: true });
  forked.wiring = wiring(forked.deployment);
  assert.equal(preflightExit(evaluatePreflight(forked, "deploy")), 1);
  const absent = evaluatePreflight({ ...snapshot, deployment: undefined, wiring: undefined, pool: undefined,
    certificate: undefined, processor: undefined, chips: [] }, "all");
  assert.match(formatTable(absent), /deployment file\s+SKIP/);
  assert.equal(preflightExit(evaluatePreflight({ ...snapshot, pool: {
    totalAssets: 100n, locked: 200n, premiumsEarned: 0n, claimsPaid: 0n,
  } }, "pool")), 1);
  const historical = structuredClone(snapshot);
  historical.pinnedFork = true;
  historical.blockTimestamp = 1n;
  historical.forkRpc = true;
  assert.equal(preflightExit(evaluatePreflight(historical, "roles")), 0);
  assert.match(formatTable(evaluatePreflight(historical, "roles")), /pinned fork block/);
});

test("status JSON shows the pool, the policy, and payment history", () => {
  const memo = `0x${Buffer.from("demo payment").toString("hex").padEnd(64, "0")}`;
  const report = buildStatus({
    block: 10n, blockTimestamp: 20n, pool,
    totalAssets: 200_000_000n, locked: 140_000_000n, premiumsEarned: 926_500n, claimsPaid: 4_000_000n,
    policiesTruncated: false,
    policies: [{
      id: "1", vault: owner, certificate: codehash, start: "1", end: "2", limitCents: "14000",
      remainingCents: "13600", firstPayId: "1",
      vaultCounters: {
        day: "20000", spentCents: "500", spentNewCents: "500", paymentCount: "2",
        tokenBalanceBase: "29000000", tokenBalanceUsdt: "29",
      },
      paymentsTruncated: false,
      payments: [{
        id: "2", payee: agent, timestamp: "3", outcome: "paid", approved: false,
        amountBase: "5000000", amountCents: "500", refundedBase: "0", memo, memoText: memoText(memo),
      }],
    }],
  });
  assert.equal(report.format, "ceiling-status/1");
  assert.equal(report.pool.solvent, true);
  assert.equal(report.pool.freeAssetsBase, "60000000");
  assert.equal(report.pool.freeAssetsUsdt, "60");
  assert.equal(report.pool.premiumsEarnedUsdt, "0.9265");
  assert.equal(report.pool.claimsPaidUsdt, "4");
  assert.equal(report.policies[0]?.remainingCents, "13600");
  assert.equal(report.policies[0]?.vaultCounters.spentCents, "500");
  assert.equal(report.policies[0]?.payments[0]?.outcome, "paid");
  assert.equal(report.policies[0]?.payments[0]?.memoText, "demo payment");
  assert.equal(report.units.cent, "1 cent = 10000 base units");
  const broken = buildStatus({
    block: 1n, blockTimestamp: 1n, pool, totalAssets: 1n, locked: 2n,
    premiumsEarned: 0n, claimsPaid: 0n, policiesTruncated: false, policies: [],
  });
  assert.equal(broken.pool.solvent, false);
  assert.equal(broken.pool.freeAssetsBase, "0");
});

test("flag parser rejects unknown and duplicate switches", () => {
  assert.equal(takeFlags(["--send", "--limit", "14000"], { boolean: ["send"], value: ["limit"] }).send, true);
  assert.equal(takeFlags(["--limit", "14000"], { boolean: ["send"], value: ["limit"] }).limit, "14000");
  assert.throws(() => takeFlags(["--send"], { boolean: [], value: [] }), /Unknown flag/);
  assert.throws(() => takeFlags(["--limit"], { boolean: [], value: ["limit"] }), /needs a value/);
  assert.throws(() => takeFlags(["--send", "--send"], { boolean: ["send"], value: [] }), /Duplicate/);
  assert.equal(decimalFlag({ fund: "2.5" }, "fund", 6), 2_500_000n);
  assert.equal(parseBudget(undefined), "standard");
  assert.equal(parseBudget("micro"), "micro");
  assert.throws(() => parseBudget("huge"), /Unknown budget/);
});

test("micro budget mode ($20 max) validates thresholds, pricing, and full deployment records", () => {
  assert.equal(BUDGETS.micro.deployerOkb, "0.1");
  assert.equal(BUDGETS.micro.deployerBem, "0.15");
  assert.equal(BUDGETS.micro.ownerUsdt, "10");
  assert.equal(BUDGETS.micro.poolSeedUsdt, "7");
  assert.equal(BUDGETS.micro.limitCents, 600n);
  assert.equal(BUDGETS.micro.fundUsdt, "2.5");
  assert.equal(premiumCents(600n, { capDay: 300n, capDayNew: 200n, capTx: 300n, holdAbove: 250n }), 50n);
  const split = premiumSplit(50n);
  assert.equal(split.base, 500_000n);
  assert.equal(split.treasury, 75_000n);
  assert.equal(split.pool, 425_000n);

  const guardian = getAddress("0x0000000000000000000000000000000000000021");
  const flagOwner = getAddress("0x0000000000000000000000000000000000000022");
  const pricingAdmin = getAddress("0x0000000000000000000000000000000000000023");
  const txHash = `0x${"ef".repeat(32)}`;
  const fullRecord = parseDeployment({
    $schema: "./xlayer-mainnet.schema.json",
    format: "ceiling-deployment/1",
    chainId: 196,
    token, processor, factory, registry, cover, claims, pool,
    vaultImplementation: getAddress("0x0000000000000000000000000000000000000018"),
    flags: getAddress("0x0000000000000000000000000000000000000019"),
    pricingChip: 1, claimsChip: 2, policyChip: 3,
    circuits: { pricing: "1", claims: "2", policy: "3", "micro-demo": "4" },
    vaultCodehash: codehash,
    deployBlock: 77_763_200,
    transactions: { pool: txHash, factory: txHash, registry: txHash, cover: txHash, flags: txHash, claims: txHash, configure: txHash },
    roles: { deployer, owner, treasury, prover, flagger, flagger2, guardian, flagOwner, pricingAdmin, reviewerA, reviewerB, reviewerC },
    certBond: "0",
  });
  assert.deepEqual(fullRecord.extra, []);
  assert.equal(fullRecord.guardian, guardian);
  assert.equal(fullRecord.flagOwner, flagOwner);
  assert.equal(fullRecord.pricingAdmin, pricingAdmin);

  const snapshot = readySnapshot(fullRecord);
  snapshot.budget = "micro";
  snapshot.limitCents = 600n;
  snapshot.certificate = { id: `0x${"11".repeat(32)}`, valid: true, capDay: 300n };
  snapshot.balances!.deployer = { okb: decimalToBase("0.1", 18), bem: decimalToBase("0.15", 8), usdt: 0n };
  snapshot.balances!.owner = { okb: decimalToBase("0.01", 18), bem: 0n, usdt: decimalToBase("10", 6) };
  snapshot.pool = { totalAssets: decimalToBase("7", 6), locked: 0n, premiumsEarned: 0n, claimsPaid: 0n };
  snapshot.wiring = { ...wiring(fullRecord), coverAdmin: pricingAdmin, poolGuardian: guardian, flagsOwner: flagOwner };
  assert.equal(preflightExit(evaluatePreflight(snapshot, "all")), 0);
  assert.equal(preflightExit(evaluatePreflight(snapshot, "pool")), 0);
});
