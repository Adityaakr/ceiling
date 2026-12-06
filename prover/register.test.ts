import assert from "node:assert/strict";
import {test} from "node:test";
import {JsonRpcProvider} from "ethers";
import {assertBroadcastAllowed, isPinnedLoopbackFork} from "./register.js";

test("chain 196 broadcasts stay on a pinned loopback fork", () => {
  assert.throws(() => assertBroadcastAllowed(196n, false, false), /chain ID 196/);
  assert.throws(() => assertBroadcastAllowed(196n, false, false), /allow-mainnet/);
  assert.doesNotThrow(() => assertBroadcastAllowed(196n, false, true));
  assert.doesNotThrow(() => assertBroadcastAllowed(196n, true, false));
  assert.doesNotThrow(() => assertBroadcastAllowed(1n, false, false));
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
