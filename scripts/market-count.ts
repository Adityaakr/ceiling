import { Contract, Interface, JsonRpcProvider } from "ethers";

/* Read-only count behind docs/market.md: agents in X Layer's ERC-8004 registry, the addresses
   that own them, and how many of those addresses hold USDT0.
   Usage: tsx scripts/market-count.ts [block]. Pass the recorded block to repeat the count. */

const REGISTRY = "0x8004A169FB4a3325136EB29fA0ceB6D2e539a432";
const USDT0 = "0x779Ded0c9e1022225f8E0630b35a9b54bE713736";
const MULTICALL3 = "0xcA11bde05977b3631167028862bE2a173976CA11";
const PAGE = 400;

const abi = new Interface(["function ownerOf(uint256) view returns (address)", "function balanceOf(address) view returns (uint256)"]);
const provider = new JsonRpcProvider(process.env.XLAYER_RPC_URL ?? "https://rpc.xlayer.tech", 196, {staticNetwork: true});
const multicall = new Contract(MULTICALL3, ["function aggregate3((address target,bool allowFailure,bytes callData)[]) view returns ((bool success,bytes returnData)[])"], provider);
const block = await provider.getBlock(process.argv[2] ? Number(process.argv[2]) : "latest");
if (!block) throw new Error("Block not found");

/** One page of calls at the chosen block, retried because the public RPC limits bursts. */
async function read(target: string, data: string[]): Promise<{success: boolean; returnData: string}[]> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await multicall.aggregate3.staticCall(data.map(callData => [target, true, callData]), {blockTag: block!.number});
    } catch (error) {
      if (attempt === 5) throw error;
      await new Promise(resolve => { setTimeout(resolve, 800 * attempt); });
    }
  }
}

// Ids are issued in order from 0, so a page with no owner is past the end.
let agents = 0;
const owners = new Set<string>();
for (let first = 0; ; first += PAGE) {
  const page = await read(REGISTRY, Array.from({length: PAGE}, (_, i) => abi.encodeFunctionData("ownerOf", [first + i])));
  const found = page.filter(item => item.success && item.returnData.length === 66);
  if (found.length === 0) break;
  agents += found.length;
  for (const item of found) owners.add(abi.decodeFunctionResult("ownerOf", item.returnData)[0] as string);
}

const list = [...owners];
const balances: bigint[] = [];
for (let i = 0; i < list.length; i += PAGE) {
  const page = await read(USDT0, list.slice(i, i + PAGE).map(owner => abi.encodeFunctionData("balanceOf", [owner])));
  for (const item of page) {
    if (!item.success) throw new Error("USDT0 balance read failed");
    balances.push(BigInt(item.returnData));
  }
}
const holding = (dollars: number) => balances.filter(value => value >= BigInt(dollars) * 1_000_000n).length;

console.log(JSON.stringify({
  block: block.number,
  time: new Date(block.timestamp * 1000).toISOString(),
  agents,
  owners: owners.size,
  ownersHolding: {"$1+": holding(1), "$20+": holding(20), "$100+": holding(100)},
  usdt0Held: Number(balances.reduce((sum, value) => sum + value, 0n) / 10_000n) / 100,
}, null, 2));
