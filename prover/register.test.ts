import assert from "node:assert/strict";
import {test} from "node:test";
import {JsonRpcProvider} from "ethers";
import {
  assertBroadcastAllowed, cappedRegistrationValue, forkChainId, isPinnedLoopbackFork, loopbackRpc,
  mainnetSendEnabled, type BroadcastContext,
} from "./register.js";

const certId = `0x${"ab".repeat(32)}`;
const otherId = `0x${"cd".repeat(32)}`;

function gates(overrides: Partial<BroadcastContext> = {}): BroadcastContext {
  return {
    chainId: forkChainId, loopback: false, pinnedFork: false,
    send: true, mainnetSend: true, confirm: certId, certId, ...overrides,
  };
}

test("a non-loopback non-196 RPC is refused without the mainnet gates", () => {
  assert.equal(loopbackRpc("https://rpc.example.test"), false);
  assert.throws(() => assertBroadcastAllowed(gates({
    chainId: 1n, loopback: false, send: false, mainnetSend: false, confirm: undefined,
  })), /non-loopback/);
  assert.throws(() => assertBroadcastAllowed(gates({chainId: 11155111n, loopback: false})), /non-loopback/);
});

test("chain 196 is refused when any mainnet gate is missing", () => {
  const missing: Array<[string, BroadcastContext, RegExp]> = [
    ["send", gates({send: false}), /without --send/],
    ["env", gates({mainnetSend: false}), /CEILING_MAINNET_SEND/],
    ["confirm", gates({confirm: undefined}), /without --confirm/],
    ["empty confirm", gates({confirm: ""}), /without --confirm/],
    ["send alone", gates({mainnetSend: false, confirm: undefined}), /CEILING_MAINNET_SEND/],
    ["env alone", gates({send: false, mainnetSend: true, confirm: undefined}), /without --send/],
    ["confirm alone", gates({send: false, mainnetSend: false, confirm: certId}), /without --send/],
    ["send and confirm", gates({mainnetSend: false}), /CEILING_MAINNET_SEND/],
    ["env and confirm", gates({send: false}), /without --send/],
    ["send and env", gates({confirm: undefined}), /without --confirm/],
    ["none", gates({send: false, mainnetSend: false, confirm: undefined}), /without --send/],
    ["mismatched confirm", gates({confirm: otherId}), /does not match/],
    ["confirm differs in case", gates({confirm: certId.toUpperCase()}), /does not match/],
  ];
  for (const [name, gate, pattern] of missing) {
    assert.throws(() => assertBroadcastAllowed(gate), pattern, name);
    assert.throws(() => assertBroadcastAllowed({...gate, loopback: true, pinnedFork: false}), pattern, name);
  }
});

test("the three mainnet gates allow a chain 196 decision, and a pinned fork does not need them", () => {
  assert.doesNotThrow(() => assertBroadcastAllowed(gates()));
  assert.doesNotThrow(() => assertBroadcastAllowed(gates({
    loopback: true, pinnedFork: true, send: false, mainnetSend: false, confirm: undefined,
  })));
  assert.doesNotThrow(() => assertBroadcastAllowed(gates({
    chainId: 31337n, loopback: true, pinnedFork: false, send: false, mainnetSend: false, confirm: undefined,
  })));
});

test("a registration value above the registry bond is refused", () => {
  const bond = 1_000n;
  assert.equal(cappedRegistrationValue(bond, bond), bond);
  assert.equal(cappedRegistrationValue(0n, bond), 0n);
  assert.throws(() => cappedRegistrationValue(bond + 1n, bond), /above the registry bond/);
});

test("CEILING_MAINNET_SEND is only the string 1", () => {
  assert.equal(mainnetSendEnabled("1"), true);
  for (const value of [undefined, "", "0", "true", "yes", "1 "]) {
    assert.equal(mainnetSendEnabled(value), false, JSON.stringify(value));
  }
});

test("public and non-loopback RPCs are not local forks", async () => {
  const provider = {async send() { throw new Error("should not query the RPC"); }} as unknown as JsonRpcProvider;
  assert.equal(await isPinnedLoopbackFork("https://rpc.xlayer.tech", provider), false);
  const pinned = {async send(method: string) {
    assert.equal(method, "anvil_nodeInfo");
    return {forkConfig: {forkBlockNumber: 77763195}};
  }} as unknown as JsonRpcProvider;
  assert.equal(await isPinnedLoopbackFork("http://127.0.0.1:18547", pinned), true);
  assert.equal(await isPinnedLoopbackFork("http://localhost:18547", pinned), true);
  const bare = {async send() { return {}; }} as unknown as JsonRpcProvider;
  assert.equal(await isPinnedLoopbackFork("http://127.0.0.1:18547", bare), false);
  assert.equal(await isPinnedLoopbackFork("http://localhost:8545", bare), false);
});
