import { getAddress } from "ethers";

/** Import path for CE-06 (#11). Deploy must call these functions and must not rewrite chip ids. */
export const tapeoutChipModulePath = "deployments/chips.ts";
export const tapeoutChipSchemaPath = "deployments/chips.schema.json";
export const tapeoutChipSchemaId = "ceiling-tapeout-chips/1";

export const tapeoutChipFields = [
  "chainId", "processor", "circuits", "netlistHashes",
  "pricingChip", "claimsChip", "policyChip", "txs", "block",
] as const;

const chipIdText = /^[1-9][0-9]*$/;
const hashText = /^0x[0-9a-fA-F]{64}$/;
const defaultChips = ["pricing", "claims", "policy"] as const;

export interface TapeoutCircuits {
  pricing: string;
  claims: string;
  policy: string;
  [name: string]: string;
}

/** Chip ids written by the tape-out runner and read by deploy. */
export interface TapeoutChipRecord {
  chainId: 196;
  processor: string;
  circuits: TapeoutCircuits;
  netlistHashes: Record<string, string>;
  pricingChip: number;
  claimsChip: number;
  policyChip: number;
  txs: Record<string, string>;
  block: number;
  fork?: boolean;
}

/**
 * Fields DeployMainnet reads with parseJsonUint. CE-06 (#11) must import
 * `tapeoutToDeployInput` from `deployments/chips.ts` and pass this object
 * through. The numbers are already the circuit ids; do not edit them.
 */
export interface TapeoutDeployInput {
  chainId: 196;
  processor: string;
  policyChip: number;
  pricingChip: number;
  claimsChip: number;
}

export function tapeoutChipRecord(input: {
  processor: string;
  circuits: Record<string, string>;
  netlistHashes: Record<string, string>;
  txs: Record<string, string>;
  block: number;
  fork?: boolean;
}): TapeoutChipRecord {
  const circuits = {...input.circuits};
  const record: TapeoutChipRecord = {
    chainId: 196,
    processor: getAddress(input.processor),
    circuits: circuits as TapeoutCircuits,
    netlistHashes: {...input.netlistHashes},
    pricingChip: Number(circuits.pricing),
    claimsChip: Number(circuits.claims),
    policyChip: Number(circuits.policy),
    txs: {...input.txs},
    block: input.block,
  };
  if (input.fork !== undefined) record.fork = input.fork;
  return parseTapeoutChips(record);
}

export function parseTapeoutChips(value: unknown): TapeoutChipRecord {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Tape-out chip record must be an object");
  }
  const raw = value as Record<string, unknown>;
  if (raw.chainId !== 196) throw new Error("Tape-out chip record must use chain ID 196");
  if (typeof raw.processor !== "string") throw new Error("Invalid processor");
  const processor = getAddress(raw.processor);
  if (raw.processor !== processor) throw new Error("Processor must be checksummed");
  const circuits = idMap(raw.circuits, "circuits");
  for (const name of defaultChips) {
    if (!chipIdText.test(circuits[name] ?? "")) throw new Error(`Invalid circuits.${name}`);
  }
  const netlistHashes = hashMap(raw.netlistHashes, "netlistHashes");
  for (const name of Object.keys(circuits)) {
    if (!hashText.test(netlistHashes[name] ?? "")) throw new Error(`Missing netlist hash for ${name}`);
  }
  const pricingChip = jsonChipId(raw.pricingChip, "pricingChip");
  const claimsChip = jsonChipId(raw.claimsChip, "claimsChip");
  const policyChip = jsonChipId(raw.policyChip, "policyChip");
  if (pricingChip !== Number(circuits.pricing) || String(pricingChip) !== circuits.pricing) {
    throw new Error("pricingChip does not match circuits.pricing");
  }
  if (claimsChip !== Number(circuits.claims) || String(claimsChip) !== circuits.claims) {
    throw new Error("claimsChip does not match circuits.claims");
  }
  if (policyChip !== Number(circuits.policy) || String(policyChip) !== circuits.policy) {
    throw new Error("policyChip does not match circuits.policy");
  }
  if (new Set([pricingChip, claimsChip, policyChip]).size !== 3) {
    throw new Error("pricing, claims, and policy must be different circuits");
  }
  if (!raw.txs || typeof raw.txs !== "object" || Array.isArray(raw.txs)) throw new Error("Invalid txs");
  const txs: Record<string, string> = {};
  for (const [name, hash] of Object.entries(raw.txs)) {
    if (typeof hash !== "string" || !hashText.test(hash)) throw new Error(`Invalid txs.${name}`);
    txs[name] = hash;
  }
  if (Object.keys(txs).length === 0) throw new Error("Tape-out chip record needs transaction hashes");
  if (typeof raw.block !== "number" || !Number.isInteger(raw.block) || raw.block < 1) {
    throw new Error("Invalid block");
  }
  if (raw.fork !== undefined && typeof raw.fork !== "boolean") throw new Error("Invalid fork flag");
  const record: TapeoutChipRecord = {
    chainId: 196, processor, circuits, netlistHashes, pricingChip, claimsChip, policyChip, txs, block: raw.block,
  };
  if (typeof raw.fork === "boolean") record.fork = raw.fork;
  return record;
}

/** Deploy's chip input, taken from the tape-out file with no renamed or rewritten ids. */
export function tapeoutToDeployInput(record: TapeoutChipRecord): TapeoutDeployInput {
  return {
    chainId: record.chainId,
    processor: record.processor,
    policyChip: record.policyChip,
    pricingChip: record.pricingChip,
    claimsChip: record.claimsChip,
  };
}

function idMap(value: unknown, label: string): TapeoutCircuits {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`Invalid ${label}`);
  const out: Record<string, string> = {};
  for (const [name, id] of Object.entries(value)) {
    if (typeof id !== "string" || !chipIdText.test(id)) throw new Error(`Invalid ${label}.${name}`);
    out[name] = id;
  }
  return out as TapeoutCircuits;
}

function hashMap(value: unknown, label: string): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`Invalid ${label}`);
  const out: Record<string, string> = {};
  for (const [name, hash] of Object.entries(value)) {
    if (typeof hash !== "string" || !hashText.test(hash)) throw new Error(`Invalid ${label}.${name}`);
    out[name] = hash;
  }
  return out;
}

function jsonChipId(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || !Number.isSafeInteger(value)) {
    throw new Error(`Invalid ${label}`);
  }
  return value;
}
