import {JsonRpcProvider, JsonRpcSigner, getAddress, toBeHex, toQuantity, zeroPadValue} from "ethers";
import {CHAIN_ID, FORK_BLOCK} from "./money.js";

export function assertLoopbackRpc(rpc: string) {
  let url: URL;
  try {
    url = new URL(rpc);
  } catch {
    throw new Error("Fork sends require an HTTP loopback Anvil RPC");
  }
  if (url.protocol !== "http:" || url.hostname !== "127.0.0.1") {
    throw new Error("Fork sends require an HTTP loopback Anvil RPC");
  }
}

export function forkProvider(rpc: string): JsonRpcProvider {
  assertLoopbackRpc(rpc);
  return new JsonRpcProvider(rpc, CHAIN_ID, {staticNetwork: true, cacheTimeout: -1});
}

export async function assertAnvilFork(provider: JsonRpcProvider): Promise<{forkHash: string}> {
  const network = await provider.getNetwork();
  if (network.chainId !== BigInt(CHAIN_ID)) throw new Error("Expected X Layer chain ID 196");
  let info: {forkConfig?: {forkBlockNumber?: number}};
  try {
    info = await provider.send("anvil_nodeInfo", []);
  } catch {
    throw new Error("Expected a pinned local Anvil fork");
  }
  const forkBlock = Number(info.forkConfig?.forkBlockNumber ?? 0);
  if (forkBlock !== FORK_BLOCK) throw new Error(`Expected Anvil fork block ${FORK_BLOCK}`);
  const block = await provider.getBlock(FORK_BLOCK);
  if (!block?.hash) throw new Error("Fork block is not available");
  return {forkHash: block.hash};
}

export async function impersonate(provider: JsonRpcProvider, account: string): Promise<JsonRpcSigner> {
  const address = getAddress(account);
  await provider.send("anvil_impersonateAccount", [address]);
  await provider.send("anvil_setBalance", [address, toQuantity(10n ** 18n)]);
  return new JsonRpcSigner(provider, address);
}

function word(value: bigint): string {
  return zeroPadValue(toBeHex(value), 32);
}

/** Sets a fork ERC-20 balance by the slot balanceOf reads. Refuses anything that is not the pinned Anvil fork. */
export async function fundForkBalance(provider: JsonRpcProvider, token: string, account: string, amount: bigint) {
  await assertAnvilFork(provider);
  const {Contract} = await import("ethers");
  const erc = new Contract(token, ["function balanceOf(address) view returns (uint256)"], provider);
  const current = BigInt(await erc.balanceOf(account));
  const data = erc.interface.encodeFunctionData("balanceOf", [account]);
  const trace = await provider.send("debug_traceCall", [{to: token, data}, "latest", {tracer: "prestateTracer"}]) as
    Record<string, {storage?: Record<string, string>}>;
  const storage = Object.entries(trace).find(([key]) => key.toLowerCase() === token.toLowerCase())?.[1].storage ?? {};
  for (const [slot, value] of Object.entries(storage)) {
    if (BigInt(value) !== current) continue;
    const key = zeroPadValue(slot, 32);
    await provider.send("anvil_setStorageAt", [token, key, word(amount)]);
    if (BigInt(await erc.balanceOf(account)) === amount) return;
    await provider.send("anvil_setStorageAt", [token, key, zeroPadValue(value, 32)]);
  }
  throw new Error("Unable to locate the fork balance slot");
}
