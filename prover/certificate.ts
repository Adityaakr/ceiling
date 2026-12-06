import { ZeroAddress, getAddress, isHexString, keccak256 } from "ethers";
import { decode, policyParams, type Chip, type Policy } from "../chips/index.js";
import { prove } from "./proof.js";

export interface CircuitSource {
  chainId: number;
  block: number;
  processor: string;
  circuitId: number;
  circuitImplementation: string;
  nState: number;
  gates: number;
  chip: Chip;
}

export async function certify(source: CircuitSource, params: Policy, vaultCodehash: string) {
  const {chip, nState, gates, chainId, block, circuitId} = source;
  if (nState !== 0 || gates !== decode(chip).length) throw new Error("Circuit metadata mismatch");
  if (![chainId, block, circuitId].every(n => Number.isSafeInteger(n) && n >= 0)) {
    throw new Error("Invalid chain, block or circuit ID");
  }
  const processor = getAddress(source.processor);
  const circuitImplementation = getAddress(source.circuitImplementation);
  if (chainId !== 0 && (processor === ZeroAddress || circuitImplementation === ZeroAddress)) {
    throw new Error("Missing on-chain circuit metadata");
  }
  if (!isHexString(vaultCodehash, 32) || (chainId !== 0 && /^0x0{64}$/i.test(vaultCodehash))) {
    throw new Error("Expected a vault code hash");
  }
  const p = policyParams(params);
  const {properties, solver} = await prove(chip, p);
  if (Object.values(properties).some(result => result !== "proven")) {
    throw new Error(`Proof failed: ${JSON.stringify(properties)}`);
  }
  return {
    format: "ceiling-cert/1", tap02: "draft 2026-09-28",
    chainId, block, processor, circuitId, circuitImplementation, refClosure: [],
    netlistKeccak: keccak256(chip.netlist), nIn: chip.nIn, nOut: chip.nOut, nState, gates,
    vaultCodehash: vaultCodehash.toLowerCase(), params: p, properties,
    ceilingPerDay: p.capDay, ceilingPerWeek: 7 * p.capDay,
    riskFlags: {A: 4 * p.capDayNew > p.capDay, B: p.holdAbove >= p.capTx},
    solver, provedAt: new Date().toISOString(),
  };
}

export type Certificate = Awaited<ReturnType<typeof certify>>;

export async function verify(cert: Certificate, source: CircuitSource, expectedVaultCodehash: string) {
  const fresh = await certify(source, cert.params, expectedVaultCodehash);
  function normalize(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(normalize);
    if (value && typeof value === "object") return Object.fromEntries(
      Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => [k, normalize(v)]));
    return value;
  }
  if (typeof cert.solver !== "string" || !cert.solver.startsWith("z3 ") ||
      typeof cert.provedAt !== "string" || !Number.isFinite(Date.parse(cert.provedAt))) {
    throw new Error("Invalid proof metadata");
  }
  const expected = {...fresh, solver: cert.solver, provedAt: cert.provedAt};
  if (JSON.stringify(normalize(cert)) !== JSON.stringify(normalize(expected))) {
    throw new Error("Certificate does not match rechecked circuit");
  }
}
