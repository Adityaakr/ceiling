import { ZeroAddress, getAddress, isHexString, keccak256 } from "ethers";
import { decode, flatten, hasRef, policyParams, refKey, type Chip, type Policy } from "../chips/index.js";
import { prove } from "./proof.js";

export interface RefClosureRecord {
  cpu: string;
  id: number;
  netlistKeccak: string;
  nIn: number;
  nOut: number;
  nState: number;
  gateCount: number;
  chip: Chip;
}

export interface CircuitSource {
  chainId: number;
  block: number;
  processor: string;
  circuitId: number;
  circuitImplementation: string;
  beaconOwner: string;
  nState: number;
  gates: number;
  chip: Chip;
  refClosure?: RefClosureRecord[];
}

export async function certify(source: CircuitSource, params: Policy, vaultCodehash: string) {
  const {chip, nState, gates, chainId, block, circuitId} = source;
  const closure = source.refClosure ?? [];
  if (![chainId, block, circuitId].every(n => Number.isSafeInteger(n) && n >= 0)) {
    throw new Error("Invalid chain, block or circuit ID");
  }
  const processor = getAddress(source.processor);
  const circuitImplementation = getAddress(source.circuitImplementation);
  const beaconOwner = getAddress(source.beaconOwner);
  if (chainId !== 0 && (processor === ZeroAddress || circuitImplementation === ZeroAddress)) {
    throw new Error("Missing on-chain circuit metadata");
  }
  if (!isHexString(vaultCodehash, 32) || (chainId !== 0 && /^0x0{64}$/i.test(vaultCodehash))) {
    throw new Error("Expected a vault code hash");
  }
  const byKey = new Map(closure.map(entry => [refKey(entry.cpu, BigInt(entry.id)), entry]));
  for (const entry of closure) {
    if (getAddress(entry.cpu) !== processor) throw new Error("REF target must be a circuit on this processor");
    if (entry.nState !== 0) throw new Error("REF cell must be combinational");
    if (!Number.isSafeInteger(entry.id) || entry.id < 0) throw new Error("Invalid REF circuit id");
    if (keccak256(entry.chip.netlist).toLowerCase() !== entry.netlistKeccak.toLowerCase()) {
      throw new Error("REF closure netlist hash mismatch");
    }
  }
  const resolve = (cpu: string, id: bigint) => byKey.get(refKey(cpu, id))?.chip;
  const flat = hasRef(chip.netlist) ? flatten(chip, resolve) : chip;
  if (nState !== 0 || gates !== decode(flat).length) throw new Error("Circuit metadata mismatch");
  const p = policyParams(params);
  const {properties, solver} = await prove(chip, p, resolve);
  if (Object.values(properties).some(result => result !== "proven")) {
    throw new Error(`Proof failed: ${JSON.stringify(properties)}`);
  }
  return {
    format: "ceiling-cert/1", tap02: "draft 2026-09-28",
    chainId, block, processor, circuitId, circuitImplementation, beaconOwner,
    refClosure: closure.map(({cpu, id, netlistKeccak, nIn, nOut, nState: state, gateCount}) =>
      ({cpu: getAddress(cpu), id, netlistKeccak: netlistKeccak.toLowerCase(), nIn, nOut, nState: state, gateCount})),
    netlistKeccak: keccak256(chip.netlist), nIn: chip.nIn, nOut: chip.nOut, nState, gates,
    vaultCodehash: vaultCodehash.toLowerCase(), params: p, properties,
    ceilingPerDay: p.capDay, ceilingPerWeek: 7 * p.capDay,
    riskFlags: {A: 4 * p.capDayNew > p.capDay, B: p.holdAbove >= p.capTx},
    solver, provedAt: new Date().toISOString(),
  };
}

export type Certificate = Awaited<ReturnType<typeof certify>>;

export async function verify(cert: Certificate, source: CircuitSource, expectedVaultCodehash: string) {
  const recorded = cert.refClosure ?? [];
  const reread = source.refClosure ?? [];
  if (recorded.length !== reread.length) throw new Error("REF closure hash mismatch");
  for (let i = 0; i < recorded.length; i++) {
    const sameCell = getAddress(recorded[i].cpu) === getAddress(reread[i].cpu) && recorded[i].id === reread[i].id;
    if (!sameCell || recorded[i].netlistKeccak.toLowerCase() !== keccak256(reread[i].chip.netlist)) {
      throw new Error("REF closure hash mismatch");
    }
  }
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
