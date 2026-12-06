import { Contract, JsonRpcProvider, getAddress, getBytes } from "ethers";

export const factoryAddress = "0x1f09daefa827f02cbb40967cc91b259763760761";
const beaconSlot = "0xa3f0ad74e5423aebfd80d3ef4346578335a9a72aeaee59ff6cb3582b35133d50";
export const readAbi = [
  "function circuitInfo(uint256 id) view returns (uint32,uint32,uint32,uint32)",
  "function netlist(uint256 id) view returns (bytes)",
  "function eval(uint256 id,bytes inputs) view returns (bytes)",
];

export async function readCircuit(rpc: string, processor: string, circuitId: number, at?: number) {
  const provider = new JsonRpcProvider(rpc);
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
    const beacon = new Contract(getAddress("0x" + slot.slice(-40)),
      ["function implementation() view returns(address)"], provider);
    const circuitImplementation = await beacon.implementation(blockTag) as string;
    return {chainId, block, processor: address, circuitId, circuitImplementation, nState, gates,
      chip: {nIn, nOut, netlist: getBytes(netlist)}};
  } finally {
    provider.destroy();
  }
}
