import {Contract, JsonRpcProvider, Wallet, getAddress, getBytes, hexlify, isHexString, keccak256} from "ethers";
import {endpointId} from "../vendor/tapesend/TapeKit/send/module/src/chain.js";
import {
  CHAIN_ID, DOCUMENTED_HUB_IMPLEMENTATION, FACTORY, HUB, IMPLEMENTATION_SLOT, OPENER,
} from "./constants.js";

const hubAbi = [
  "function send(address circuits, uint256 tokenId, bytes32 to, bytes32 ref, bytes payload) returns (uint256)",
  "function publishKey(address circuits, uint256 tokenId, uint8 suite, uint16 keyIndex, bytes32 key, uint64 chains)",
  "function endpointOf(address container) view returns (bytes32)",
  "function accountOf(address circuits, uint256 tokenId) view returns (address)",
  "function outboxCount(address from) view returns (uint256)",
  "function outboxPage(address from, uint256 start, uint256 n) view returns (tuple(bytes32 to, uint32 inboxIndex, uint56 blockNumber, uint40 timestamp, bytes32 digest)[])",
  "function MAX_PAYLOAD() view returns (uint256)",
  "function isSealed() view returns (bool)",
  "error CircuitsChanged()",
  "error NotCPU()",
  "error NotHolder()",
  "error NotOpened()",
  "error ContractHolder()",
  "error EmptyPayload()",
  "error PayloadTooLarge(uint256 size, uint256 max)",
  "error BadEndpoint()",
  "event Sent(bytes32 indexed to, address indexed from, bytes32 indexed ref, uint256 inboxIndex, uint256 outboxIndex, bytes payload)",
];

const openerAbi = [
  "function open(address circuits, uint256 tokenId) payable returns (address)",
  "function FEE() view returns (uint256)",
  "function isOpened(address circuits, uint256 tokenId) view returns (bool)",
  "function accountOf(address circuits, uint256 tokenId) view returns (address)",
];

const erc721Abi = [
  "function ownerOf(uint256 tokenId) view returns (address)",
  "function name() view returns (string)",
];

const factoryAbi = [
  "function cpuCount() view returns (uint256)",
  "function cpuAt(uint256) view returns (address)",
  "function isCPU(address) view returns (bool)",
];

export function providerFor(rpcUrl: string) {
  return new JsonRpcProvider(rpcUrl, CHAIN_ID, {staticNetwork: true});
}

export function hubAt(provider: JsonRpcProvider) {
  return new Contract(HUB, hubAbi, provider);
}

export function openerAt(provider: JsonRpcProvider) {
  return new Contract(OPENER, openerAbi, provider);
}

export async function requireChain(provider: JsonRpcProvider) {
  const chainId = (await provider.getNetwork()).chainId;
  if (chainId !== CHAIN_ID) throw new Error(`Expected X Layer chain 196, got ${chainId}`);
  return chainId;
}

export async function hubImplementation(provider: JsonRpcProvider) {
  const word = await provider.getStorage(HUB, IMPLEMENTATION_SLOT);
  if (!isHexString(word, 32)) throw new Error("Hub implementation slot is not 32 bytes");
  return getAddress(`0x${word.slice(-40)}`);
}

export function hubChanged(implementation: string) {
  return getAddress(implementation) !== getAddress(DOCUMENTED_HUB_IMPLEMENTATION);
}

export async function containerOf(provider: JsonRpcProvider, circuits: string, tokenId: bigint) {
  const hub = hubAt(provider);
  const container = getAddress(await hub.accountOf(circuits, tokenId) as string);
  const endpoint = hexlify(await hub.endpointOf(container) as string).toLowerCase();
  const local = endpointId(Number(CHAIN_ID), container);
  if (endpoint !== local) throw new Error("Hub endpointOf does not match the TAP-10 endpoint id");
  return {container, endpoint};
}

export async function opened(provider: JsonRpcProvider, circuits: string, tokenId: bigint) {
  return Boolean(await openerAt(provider).isOpened(circuits, tokenId));
}

export function digestOf(ref: string, payload: Uint8Array) {
  const packed = new Uint8Array(64);
  packed.set(getBytes(ref), 0);
  packed.set(getBytes(keccak256(payload)), 32);
  return keccak256(packed);
}

export interface PreparedSend {
  circuits: string;
  tokenId: bigint;
  to: string;
  ref: string;
  payload: Uint8Array;
}

export async function simulateSend(provider: JsonRpcProvider, from: string, call: PreparedSend) {
  const hub = hubAt(provider);
  const tx = await hub.send.populateTransaction(call.circuits, call.tokenId, call.to, call.ref, call.payload);
  tx.from = getAddress(from);
  try {
    await provider.call(tx);
    const gas = await provider.estimateGas(tx);
    return {ok: true as const, gas};
  } catch (error) {
    return {ok: false as const, reason: errorText(error)};
  }
}

export async function broadcastSend(
  provider: JsonRpcProvider,
  from: string,
  call: PreparedSend,
  valueOpen: bigint,
) {
  const signer = await signerFor(provider, from);
  if (valueOpen > 0n) {
    const opener = openerAt(provider).connect(signer) as Contract;
    const open = await opener.getFunction("open")(call.circuits, call.tokenId, {value: valueOpen});
    const openReceipt = await open.wait();
    if (!openReceipt || openReceipt.status !== 1) throw new Error("Opening the container failed");
  }
  const hub = hubAt(provider).connect(signer) as Contract;
  const sent = await hub.getFunction("send")(call.circuits, call.tokenId, call.to, call.ref, call.payload);
  const receipt = await sent.wait();
  if (!receipt || receipt.status !== 1) throw new Error("TapeSend send failed");
  const reader = hubAt(provider);
  const parsed = receipt.logs.map((log: {topics: string[]; data: string}) => {
    try { return reader.interface.parseLog(log); } catch { return null; }
  }).find((log: {name?: string} | null) => log?.name === "Sent");
  if (!parsed) throw new Error("Send receipt has no Sent event");
  return {
    txHash: receipt.hash,
    inboxIndex: parsed.args.inboxIndex as bigint,
    outboxIndex: parsed.args.outboxIndex as bigint,
  };
}

async function signerFor(provider: JsonRpcProvider, from: string) {
  const key = process.env.CEILING_DEPLOYER_KEY;
  if (key) {
    let wallet: Wallet;
    try { wallet = new Wallet(key, provider); }
    catch { throw new Error("CEILING_DEPLOYER_KEY is not a usable key"); }
    if (getAddress(wallet.address) !== getAddress(from)) {
      throw new Error("CEILING_DEPLOYER_KEY is not the circuit holder");
    }
    return wallet;
  }
  await provider.send("anvil_impersonateAccount", [getAddress(from)]);
  return await provider.getSigner(getAddress(from));
}

export function errorText(error: unknown) {
  if (error && typeof error === "object" && "shortMessage" in error && typeof error.shortMessage === "string") {
    return error.shortMessage;
  }
  return error instanceof Error ? error.message : "TapeSend call failed";
}

export interface ExampleCircuit {
  circuits: string;
  tokenId: bigint;
  holder: string;
  opened: boolean;
  name: string;
}

/** Read-only scan for a holder that can open or send. Used by the fork and the dry-run. */
export async function findExampleCircuit(provider: JsonRpcProvider, preferOpened: boolean): Promise<ExampleCircuit | null> {
  const factory = new Contract(FACTORY, factoryAbi, provider);
  const count = Number(await factory.cpuCount() as bigint);
  const found: ExampleCircuit[] = [];
  for (let cpu = 0; cpu < Math.min(count, 4) && found.length < 8; cpu++) {
    const circuits = getAddress(await factory.cpuAt(cpu) as string);
    const nft = new Contract(circuits, erc721Abi, provider);
    let name = "";
    try { name = await nft.name() as string; } catch { name = ""; }
    for (let tokenId = 1n; tokenId <= 40n; tokenId++) {
      let holder: string;
      try { holder = getAddress(await nft.ownerOf(tokenId) as string); }
      catch { continue; }
      const code = await provider.getCode(holder);
      if (code !== "0x") continue;
      const isOpen = await opened(provider, circuits, tokenId);
      found.push({circuits, tokenId, holder, opened: isOpen, name});
      if (preferOpened && isOpen) return found.at(-1)!;
      if (!preferOpened && !isOpen) return found.at(-1)!;
    }
  }
  return found.find(item => item.opened === preferOpened) ?? found[0] ?? null;
}
