import { Contract, JsonRpcProvider, getAddress, getBytes, keccak256 } from "ethers";
import { decodeElements, hasRef, refKey, type Chip } from "../chips/index.js";
import type { RefClosureRecord } from "./certificate.js";

export const factoryAddress = "0x1f09daefa827f02cbb40967cc91b259763760761";
const beaconSlot = "0xa3f0ad74e5423aebfd80d3ef4346578335a9a72aeaee59ff6cb3582b35133d50";
export const readAbi = [
  "function circuitInfo(uint256 id) view returns (uint32,uint32,uint32,uint32)",
  "function netlist(uint256 id) view returns (bytes)",
  "function eval(uint256 id,bytes inputs) view returns (bytes)",
];

export async function readCircuit(rpc: string, processor: string, circuitId: number, at?: number) {
  const provider = new JsonRpcProvider(rpc, undefined, {cacheTimeout: -1});
  try {
    const chainId = Number((await provider.getNetwork()).chainId);
    const block = at ?? await provider.getBlockNumber();
    const blockTag = { blockTag: block };
    const address = getAddress(processor);
    const factory = new Contract(factoryAddress, ["function isCPU(address) view returns(bool)"], provider);
    if (!await factory.isCPU(address, blockTag)) throw new Error("Processor is not registered with TapeOut");
    const cpu = new Contract(address, readAbi, provider);
    const [info, netlist, slot] = await Promise.all([
      cpu.circuitInfo(circuitId, blockTag), cpu.netlist(circuitId, blockTag),
      provider.getStorage(address, beaconSlot, block),
    ]);
    const [nIn, nOut, nState, gates] = info.map(Number);
    if (gates > 100_000) throw new Error("Closure exceeds 100000 gates");
    const beacon = new Contract(getAddress("0x" + slot.slice(-40)), [
      "function implementation() view returns(address)",
      "function owner() view returns(address)",
    ], provider);
    const [circuitImplementation, beaconOwner] = await Promise.all([
      beacon.implementation(blockTag) as Promise<string>,
      beacon.owner(blockTag) as Promise<string>,
    ]);
    const chip = {nIn, nOut, netlist: getBytes(netlist)};
    const refClosure = await readClosure(provider, chip, block);
    return {chainId, block, processor: address, circuitId, circuitImplementation, beaconOwner,
      nState, gates, chip, refClosure};
  } finally {
    provider.destroy();
  }
}

async function readClosure(provider: JsonRpcProvider, chip: Chip, block: number): Promise<RefClosureRecord[]> {
  const entries: RefClosureRecord[] = [];
  const seen = new Set<string>();
  const stack = new Set<string>();
  const factory = new Contract(factoryAddress, ["function isCPU(address) view returns(bool)"], provider);
  const blockTag = {blockTag: block};

  async function walk(current: Chip, depth: number): Promise<void> {
    if (depth > 16) throw new Error("REF depth exceeds 16");
    if (!hasRef(current.netlist)) return;
    for (const element of decodeElements(current)) {
      if (element.kind !== "ref") continue;
      const key = refKey(element.cpu, element.id);
      if (stack.has(key)) throw new Error("REF cycle");
      if (seen.has(key)) {
        if (depth + 1 > 16) throw new Error("REF depth exceeds 16");
        continue;
      }
      const cpu = getAddress(element.cpu);
      if (!await factory.isCPU(cpu, blockTag)) throw new Error("REF: target not a registered CPU");
      if (!Number.isSafeInteger(Number(element.id))) throw new Error("Invalid REF circuit id");
      const target = new Contract(cpu, readAbi, provider);
      const [info, bytes] = await Promise.all([
        target.circuitInfo(element.id, blockTag),
        target.netlist(element.id, blockTag),
      ]);
      const [nIn, nOut, nState, gateCount] = info.map(Number);
      if (nIn !== element.ins.length || nOut !== element.nOuts) throw new Error("REF: pin mismatch");
      if (nState !== 0) throw new Error("REF cell must be combinational");
      if (gateCount > 100_000) throw new Error("Closure exceeds 100000 gates");
      const child: Chip = {nIn, nOut, netlist: getBytes(bytes)};
      const record: RefClosureRecord = {
        cpu, id: Number(element.id), netlistKeccak: keccak256(child.netlist),
        nIn, nOut, nState, gateCount, chip: child,
      };
      seen.add(key);
      entries.push(record);
      stack.add(key);
      await walk(child, depth + 1);
      stack.delete(key);
    }
  }

  await walk(chip, 0);
  return entries;
}
