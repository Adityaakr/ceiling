import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { Wallet, getAddress, id } from "ethers";
import { packPolicy } from "../chips/index.js";
import {
  BUY_COVER_SIGNATURE,
  agentAddress,
  assertMainnetRpc,
  assertMayBroadcast,
  assertPremiumAtMost,
  loadConfig,
  toJson,
} from "./client.js";
import { CENT_BASE, SATURATION_CENTS, classifyPay, packPolicyInputs, policyInputBytes } from "./policy.js";

const previous = {
  key: process.env.CEILING_AGENT_KEY,
  mainnet: process.env.CEILING_MAINNET_SEND,
  fork: process.env.CEILING_FORK_SEND,
};

afterEach(() => {
  restore("CEILING_AGENT_KEY", previous.key);
  restore("CEILING_MAINNET_SEND", previous.mainnet);
  restore("CEILING_FORK_SEND", previous.fork);
});

test("amounts at or above 65535 cents are never classified as paid", () => {
  for (const cents of [SATURATION_CENTS, SATURATION_CENTS + 1, 500_000]) {
    for (const answer of [0, 1, 2, 3]) assert.notEqual(classifyPay(answer, cents), "Paid");
  }
  assert.equal(classifyPay(1, SATURATION_CENTS - 1), "Paid");
  assert.equal(classifyPay(1, SATURATION_CENTS), "Refused");
  assert.equal(classifyPay(2, 500_000), "Held");
  assert.equal(classifyPay(0, 100), "Refused");
  assert.equal(classifyPay(2, 100), "Held");
});

test("policy inputs saturate instead of truncating", () => {
  const saturated = packPolicyInputs(65_536, 999_999n, 65_535n, false, 7);
  assert.equal(saturated, packPolicyInputs(65_535, 65_535n, 65_535n, false, 7));
  assert.equal(saturated & 0xffffn, 65_535n);
  assert.equal((saturated >> 16n) & 0xffffn, 65_535n);
  assert.equal((saturated >> 32n) & 0xffffn, 65_535n);
  assert.equal((saturated >> 48n) & 1n, 0n);
  assert.equal(saturated >> 49n, 7n);
  assert.equal(Buffer.from(policyInputBytes(saturated)).compare(Buffer.from(packPolicy(65_536, 999_999, 65_535, false, 7))), 0);
  const approved = packPolicyInputs(1, 2n, 3n, true, 4);
  assert.equal(approved, 1n | (2n << 16n) | (3n << 32n) | (1n << 48n) | (4n << 49n));
  assert.equal(CENT_BASE, 10_000n);
});

test("loadConfig requires the caller to supply the RPC and deployments", () => {
  const dir = mkdtempSync(join(tmpdir(), "ceiling-config-"));
  try {
    const partial = join(dir, "partial.json");
    writeFileSync(partial, JSON.stringify({ rpc: "http://127.0.0.1:9", chainId: 196 }));
    assert.throws(() => loadConfig(partial), /Missing config field: /);
    const full = join(dir, "full.json");
    const address = (n: number) => getAddress(`0x${n.toString(16).padStart(40, "0")}`);
    writeFileSync(full, JSON.stringify({
      rpc: "http://127.0.0.1:9",
      chainId: "196",
      token: address(1),
      processor: address(2),
      pricingChip: "3",
      claimsChip: 4,
      factory: address(5),
      registry: address(6),
      cover: address(7),
      pool: address(8),
      vault: address(9),
      certId: `0x${"ab".repeat(32)}`,
      localLimitCents: 25,
    }));
    const config = loadConfig(full);
    assert.equal(config.rpc, "http://127.0.0.1:9/");
    assert.equal(config.chainId, 196);
    assert.equal(config.pricingChip, 3n);
    assert.equal(config.claimsChip, 4n);
    assert.equal(config.vault, address(9));
    assert.equal(config.localLimitCents, 25);
    assert.equal(JSON.stringify(toJson(config)).includes("779Ded0c9e1022225f8E0630b35a9b54bE713736"), false);
    const mainnet = join(dir, "mainnet.json");
    writeFileSync(mainnet, JSON.stringify({ ...JSON.parse(readFileSync(full, "utf8")), rpc: "http://rpc.example" }));
    assert.throws(() => loadConfig(mainnet), /Mainnet RPC must use https/);
    const https = join(dir, "https.json");
    writeFileSync(https, JSON.stringify({ ...JSON.parse(readFileSync(full, "utf8")), rpc: "https://rpc.example" }));
    assert.equal(loadConfig(https).rpc, "https://rpc.example/");
    assert.doesNotThrow(() => assertMainnetRpc(1, "http://rpc.example"));
    assert.throws(() => assertMainnetRpc(196, "http://localhost:8545"), /https/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("broadcast guard stays closed unless the matching send switch is set", () => {
  const hash = `0x${"ab".repeat(32)}`;
  delete process.env.CEILING_MAINNET_SEND;
  delete process.env.CEILING_FORK_SEND;
  assert.throws(() => assertMayBroadcast({
    chainId: 196n, fork: false, send: true, dryRunHash: hash,
  }), /CEILING_MAINNET_SEND=1/);
  process.env.CEILING_MAINNET_SEND = "1";
  assert.throws(() => assertMayBroadcast({
    chainId: 196n, fork: false, send: true, confirm: `0x${"00".repeat(32)}`, dryRunHash: hash,
  }), /confirm/);
  assert.doesNotThrow(() => assertMayBroadcast({
    chainId: 196n, fork: false, send: true, confirm: hash.toUpperCase(), dryRunHash: hash,
  }));
  assert.throws(() => assertMayBroadcast({
    chainId: 196n, fork: true, send: true, dryRunHash: hash,
  }), /CEILING_FORK_SEND=1/);
  process.env.CEILING_FORK_SEND = "1";
  assert.doesNotThrow(() => assertMayBroadcast({
    chainId: 196n, fork: true, send: true, dryRunHash: hash,
  }));
  assert.throws(() => assertMayBroadcast({
    chainId: 1n, fork: false, send: true, confirm: hash, dryRunHash: hash,
  }), /not a pinned loopback Anvil fork/);
  assert.doesNotThrow(() => assertMayBroadcast({
    chainId: 196n, fork: false, send: false, dryRunHash: hash,
  }));
});

test("agent key errors do not include the environment value", () => {
  delete process.env.CEILING_AGENT_KEY;
  assert.throws(() => agentAddress(), /Set CEILING_AGENT_KEY/);
  const wallet = Wallet.createRandom();
  process.env.CEILING_AGENT_KEY = wallet.privateKey;
  assert.equal(agentAddress(), wallet.address);
  process.env.CEILING_AGENT_KEY = "not-a-key";
  assert.throws(() => agentAddress(), (error: Error) => {
    assert.equal(error.message.includes("not-a-key"), false);
    assert.match(error.message, /not a valid private key/);
    return true;
  });
});

test("maxPremium is enforced and buy uses hardened 4-arg selector 0xe83fd198", () => {
  assert.equal(BUY_COVER_SIGNATURE, "buy(address,bytes32,uint32,uint256)");
  assert.equal(id(BUY_COVER_SIGNATURE).slice(0, 10), "0xe83fd198");
  assert.doesNotThrow(() => assertPremiumAtMost(50, undefined));
  assert.doesNotThrow(() => assertPremiumAtMost(50, 50));
  assert.throws(() => assertPremiumAtMost(51, 50), /Premium exceeds maxPremiumCents/);
  assert.throws(() => assertPremiumAtMost(1, -1), /maxPremiumCents/);
});

test("toJson renders bigints as decimal strings", () => {
  assert.deepEqual(toJson({ amount: 10_000n, nested: [1n] }), { amount: "10000", nested: ["1"] });
});

function restore(name: string, value: string | undefined): void {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}
