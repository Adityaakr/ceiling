import assert from "node:assert/strict";
import {test} from "node:test";
import {JsonRpcProvider} from "ethers";
import {assertBroadcastAllowed, isPinnedLoopbackFork, mainnetSendEnabled, type MainnetGates} from "./register.js";

const certId = `0x${"ab".repeat(32)}`;
const otherId = `0x${"cd".repeat(32)}`;

function gates(overrides: Partial<MainnetGates> = {}): MainnetGates {
  return {allowMainnet: true, mainnetSend: true, confirm: certId, certId, ...overrides};
}

test("each missing mainnet gate refuses the broadcast", () => {
  const missing: Array<[string, MainnetGates, RegExp]> = [
    ["flag", gates({allowMainnet: false}), /without --allow-mainnet/],
    ["env", gates({mainnetSend: false}), /CEILING_MAINNET_SEND/],
    ["confirm", gates({confirm: undefined}), /without --confirm/],
    ["empty confirm", gates({confirm: ""}), /without --confirm/],
    ["flag alone", {allowMainnet: true, mainnetSend: false, confirm: undefined, certId}, /CEILING_MAINNET_SEND/],
    ["env alone", {allowMainnet: false, mainnetSend: true, confirm: undefined, certId}, /without --allow-mainnet/],
    ["confirm alone", {allowMainnet: false, mainnetSend: false, confirm: certId, certId}, /without --allow-mainnet/],
    ["flag and confirm", {allowMainnet: true, mainnetSend: false, confirm: certId, certId}, /CEILING_MAINNET_SEND/],
    ["env and confirm", {allowMainnet: false, mainnetSend: true, confirm: certId, certId}, /without --allow-mainnet/],
    ["flag and env", {allowMainnet: true, mainnetSend: true, confirm: undefined, certId}, /without --confirm/],
    ["none", {allowMainnet: false, mainnetSend: false, confirm: undefined, certId}, /without --allow-mainnet/],
    ["mismatched confirm", gates({confirm: otherId}), /does not match/],
    ["confirm differs in case", gates({confirm: certId.toUpperCase()}), /does not match/],
  ];
  for (const [name, gate, pattern] of missing) {
    assert.throws(() => assertBroadcastAllowed(196n, false, gate), pattern, name);
  }
});

test("all three mainnet gates allow the broadcast decision", () => {
  assert.doesNotThrow(() => assertBroadcastAllowed(196n, false, gates()));
  assert.doesNotThrow(() => assertBroadcastAllowed(196n, true, gates({
    allowMainnet: false, mainnetSend: false, confirm: undefined,
  })));
  assert.doesNotThrow(() => assertBroadcastAllowed(1n, false, gates({
    allowMainnet: false, mainnetSend: false, confirm: undefined,
  })));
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
  assert.equal(await isPinnedLoopbackFork("http://localhost:8545", provider), false);
  const pinned = {async send(method: string) {
    assert.equal(method, "anvil_nodeInfo");
    return {forkConfig: {forkBlockNumber: 77763195}};
  }} as unknown as JsonRpcProvider;
  assert.equal(await isPinnedLoopbackFork("http://127.0.0.1:18547", pinned), true);
  const bare = {async send() { return {}; }} as unknown as JsonRpcProvider;
  assert.equal(await isPinnedLoopbackFork("http://127.0.0.1:18547", bare), false);
});
