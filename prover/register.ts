import { readFile } from "node:fs/promises";
import {
  AbiCoder, Contract, JsonRpcProvider, Wallet, ZeroHash, getAddress, getBytes, isHexString, keccak256,
  verifyMessage,
} from "ethers";
import { policyParams, type Policy } from "../chips/index.js";

const coder = AbiCoder.defaultAbiCoder();
const certificateType =
  "tuple(uint256,bytes32,bytes32,bytes32,tuple(uint16,uint16,uint16,uint16,uint16,uint8,uint8))";

export const registryAbi = [
  "function bounty() view returns (uint256)",
  "function prover() view returns (address)",
  "function processor() view returns (address)",
  "function isValid(bytes32) view returns (bool)",
  "function revoked(bytes32) view returns (bool)",
  "function certificateId(tuple(uint256 circuitId,bytes32 netlistHash,bytes32 vaultCodehash,bytes32 jsonHash,tuple(uint16 capTx,uint16 capTxNew,uint16 capDay,uint16 capDayNew,uint16 holdAbove,uint8 hourStart,uint8 hourEnd) limits) cert) view returns (bytes32)",
  "function register(tuple(uint256 circuitId,bytes32 netlistHash,bytes32 vaultCodehash,bytes32 jsonHash,tuple(uint16 capTx,uint16 capTxNew,uint16 capDay,uint16 capDayNew,uint16 holdAbove,uint8 hourStart,uint8 hourEnd) limits) cert, bytes sig) payable returns (bytes32)",
  "function challenge(bytes32 certId, uint256 inputs)",
];

export const forkChainId = 196n;

export interface RegisterRequest {
  certPath: string;
  registry: string;
  rpc: string;
  broadcast: boolean;
  send: boolean;
  confirm?: string;
}

export interface BroadcastContext {
  chainId: bigint;
  loopback: boolean;
  pinnedFork: boolean;
  send: boolean;
  mainnetSend: boolean;
  confirm?: string;
  certId?: string;
}

export function mainnetSendEnabled(value = process.env.CEILING_MAINNET_SEND) {
  return value === "1";
}

export function loopbackRpc(rpc: string) {
  let url: URL;
  try {
    url = new URL(rpc);
  } catch {
    return false;
  }
  return url.protocol === "http:" && (url.hostname === "127.0.0.1" || url.hostname === "localhost");
}

export function assertBroadcastAllowed(ctx: BroadcastContext) {
  const rehearsal = ctx.loopback && ctx.pinnedFork && ctx.chainId === forkChainId;
  if (rehearsal) return;
  if (!ctx.loopback && ctx.chainId !== forkChainId) {
    throw new Error("Refusing to broadcast to a non-loopback RPC. A chain ID 196 send needs --send, CEILING_MAINNET_SEND=1, and --confirm <certId> from the dry run.");
  }
  if (ctx.chainId !== forkChainId) return;
  if (!ctx.send) {
    throw new Error("Refusing to broadcast on chain ID 196 without --send. Also set CEILING_MAINNET_SEND=1 and pass --confirm <certId> from the dry run.");
  }
  if (!ctx.mainnetSend) {
    throw new Error("Refusing to broadcast on chain ID 196 without CEILING_MAINNET_SEND=1. Also pass --send and --confirm <certId> from the dry run.");
  }
  if (!ctx.confirm) {
    throw new Error("Refusing to broadcast on chain ID 196 without --confirm <certId>. Also pass --send and set CEILING_MAINNET_SEND=1.");
  }
  if (ctx.certId !== undefined && ctx.confirm !== ctx.certId) {
    throw new Error("Refusing to broadcast on chain ID 196. --confirm does not match the certId printed by the dry run.");
  }
}

export function cappedRegistrationValue(value: bigint, bond: bigint) {
  if (value > bond) throw new Error("Refusing a registration value above the registry bond");
  return value;
}

export async function isPinnedLoopbackFork(rpc: string, provider: JsonRpcProvider) {
  if (!loopbackRpc(rpc)) return false;
  try {
    const info = await provider.send("anvil_nodeInfo", []) as {forkConfig?: {forkBlockNumber?: unknown}};
    const forkBlock = Number(info?.forkConfig?.forkBlockNumber);
    return Number.isSafeInteger(forkBlock) && forkBlock > 0;
  } catch {
    return false;
  }
}

function optionalProverKey() {
  const key = process.env.CEILING_PROVER_KEY ?? "";
  if (!key) return undefined;
  if (!/^0x[0-9a-fA-F]{64}$/.test(key)) throw new Error("CEILING_PROVER_KEY must be a 32-byte hex key");
  return key;
}

function addressOf(value: unknown, label: string) {
  if (typeof value !== "string") throw new Error(`Certificate is missing the ${label}`);
  try {
    return getAddress(value);
  } catch {
    throw new Error(`Certificate has an invalid ${label}`);
  }
}

function hashOf(value: unknown, label: string) {
  if (typeof value !== "string" || !isHexString(value, 32)) throw new Error(`Certificate is missing the ${label}`);
  return value.toLowerCase();
}

function certificateFile(value: unknown, chainId: bigint) {
  if (!value || typeof value !== "object") throw new Error("Expected a ceiling-cert/1 file");
  const cert = value as Record<string, unknown>;
  if (cert.format !== "ceiling-cert/1") throw new Error("Expected a ceiling-cert/1 file");
  if (typeof cert.chainId !== "number" || !Number.isSafeInteger(cert.chainId) || BigInt(cert.chainId) !== chainId) {
    throw new Error(`Certificate chain ID ${String(cert.chainId)} does not match RPC chain ID ${chainId}`);
  }
  if (typeof cert.circuitId !== "number" || !Number.isSafeInteger(cert.circuitId) || cert.circuitId < 0) {
    throw new Error("Invalid circuit ID");
  }
  let params: Policy;
  try {
    params = policyParams(cert.params as Policy);
  } catch (error) {
    throw new Error(error instanceof Error ? error.message : "Invalid policy limits");
  }
  const vaultCodehash = hashOf(cert.vaultCodehash, "vault code hash");
  if (vaultCodehash === ZeroHash) throw new Error("Expected a vault code hash");
  return {
    processor: addressOf(cert.processor, "processor"),
    circuitId: cert.circuitId,
    netlistKeccak: hashOf(cert.netlistKeccak, "netlist hash"),
    vaultCodehash,
    params,
  };
}

async function impersonatedSend(provider: JsonRpcProvider, from: string, to: string, data: string, value: bigint) {
  await provider.send("anvil_impersonateAccount", [from]);
  const signer = await provider.getSigner(from);
  return signer.sendTransaction({to, data, value});
}

function revertMessage(error: unknown) {
  if (error && typeof error === "object") {
    if ("reason" in error && typeof error.reason === "string" && error.reason) return error.reason;
    if ("shortMessage" in error && typeof error.shortMessage === "string") return error.shortMessage;
  }
  return error instanceof Error ? error.message : String(error);
}

export async function registerCertificate(request: RegisterRequest) {
  const bytes = await readFile(request.certPath);
  let parsed: unknown;
  try {
    parsed = JSON.parse(bytes.toString("utf8"));
  } catch {
    throw new Error("Certificate file is not valid JSON");
  }
  let registryAddress: string;
  try {
    registryAddress = getAddress(request.registry);
  } catch {
    throw new Error("Expected a registry address");
  }
  const provider = new JsonRpcProvider(request.rpc, undefined, {cacheTimeout: -1});
  try {
    const chainId = (await provider.getNetwork()).chainId;
    const loopback = loopbackRpc(request.rpc);
    const pinnedFork = request.broadcast ? await isPinnedLoopbackFork(request.rpc, provider) : false;
    const gates = {
      chainId, loopback, pinnedFork,
      send: request.send,
      mainnetSend: mainnetSendEnabled(),
      confirm: request.confirm,
    };
    if (request.broadcast) assertBroadcastAllowed(gates);
    const cert = certificateFile(parsed, chainId);
    if (await provider.getCode(registryAddress) === "0x") throw new Error("Registry has no code");
    const registry = new Contract(registryAddress, registryAbi, provider);
    const [onchainProver, onchainProcessor, bounty] = await Promise.all([
      registry.prover() as Promise<string>,
      registry.processor() as Promise<string>,
      registry.bounty() as Promise<bigint>,
    ]);
    const proverAddress = getAddress(onchainProver);
    const namedProver = process.env.CEILING_PROVER;
    if (namedProver && getAddress(namedProver) !== proverAddress) {
      throw new Error("CEILING_PROVER does not match the registry prover");
    }
    if (getAddress(onchainProcessor) !== cert.processor) {
      throw new Error("Certificate processor does not match the registry");
    }
    const limits = [cert.params.capTx, cert.params.capTxNew, cert.params.capDay, cert.params.capDayNew,
      cert.params.holdAbove, cert.params.hourStart, cert.params.hourEnd];
    const tuple = [BigInt(cert.circuitId), cert.netlistKeccak, cert.vaultCodehash, keccak256(bytes), limits];
    const localId = keccak256(coder.encode(["uint256", "address", certificateType], [chainId, registryAddress, tuple]));
    const onchainId = String(await registry.certificateId(tuple)).toLowerCase();
    if (localId !== onchainId) {
      throw new Error(`Local certificate id ${localId} does not match CertificateRegistry.certificateId ${onchainId}`);
    }
    if (request.broadcast) assertBroadcastAllowed({...gates, certId: onchainId});
    const value = cappedRegistrationValue(bounty, bounty);
    const key = optionalProverKey();
    const rehearsal = loopback && pinnedFork && chainId === forkChainId;
    // register recovers keccak256("\x19Ethereum Signed Message:\n32" || certificateId).
    // Signing the 32 raw bytes matches that prefix. Signing the hex text would not.
    let signature: string;
    let simulateFrom: string;
    if (key) {
      const wallet = new Wallet(key);
      if (wallet.address !== proverAddress) throw new Error("CEILING_PROVER_KEY does not match the registry prover");
      signature = await wallet.signMessage(getBytes(onchainId));
      if (verifyMessage(getBytes(onchainId), signature) !== wallet.address) {
        throw new Error("Signature does not recover the prover");
      }
      simulateFrom = "0x0000000000000000000000000000000000000001";
    } else if (rehearsal) {
      signature = "0x";
      simulateFrom = proverAddress;
    } else {
      throw new Error("Set CEILING_PROVER_KEY to the registry prover's hex key");
    }
    const data = registry.interface.encodeFunctionData("register", [tuple, signature]);
    try {
      await registry.register.staticCall(tuple, signature, {value, from: simulateFrom});
    } catch (error) {
      throw new Error(`Registration would revert: ${revertMessage(error)}`);
    }
    const result: {
      dryRun: boolean; chainId: number; registry: string; prover: string; certId: string;
      value: string; data: string; tx?: string; valid?: boolean;
    } = {
      dryRun: !request.broadcast, chainId: Number(chainId), registry: registryAddress,
      prover: proverAddress, certId: onchainId, value: value.toString(), data,
    };
    if (!request.broadcast) return result;
    const tx = key
      ? await new Wallet(key, provider).sendTransaction({to: registryAddress, data, value})
      : await impersonatedSend(provider, proverAddress, registryAddress, data, value);
    const receipt = await tx.wait();
    if (!receipt || receipt.status !== 1) throw new Error("Registration transaction failed");
    const valid = await registry.isValid(onchainId) as boolean;
    if (!valid) throw new Error("Registry did not accept the certificate");
    return {...result, dryRun: false, tx: tx.hash, valid};
  } finally {
    provider.destroy();
  }
}
