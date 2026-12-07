import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Contract, JsonRpcProvider, getAddress, getBytes, keccak256 } from "ethers";
import type { Chip, Policy } from "../chips/index.js";
import { prove, propertyNames } from "../prover/proof.js";
import { FACTORY, USDT_DECIMALS, formatUnits, redact } from "./shared.js";

const REPO_ROOT = path.resolve(fileURLToPath(new URL("..", import.meta.url)));

const HELP = `Usage: npm run verify:judge -- [options]

Independently verify all 7 live X Layer mainnet & ecosystem proofs for Ceiling.
Read-only: zero private keys, zero funds, zero transactions.

Options:
  --json                 Emit machine-readable JSON instead of a Markdown table
  --deployments <file>   Deployment JSON (default: deployments/xlayer-mainnet.json)
  --cert <file>          Certificate JSON (default: deployments/xlayer-mainnet-cert.json)
  --rpc <url>            Override X Layer RPC URL (default: deployment readRpc)
  --gateway <url>        Override Railway gateway URL (default: deployment gatewayUrl)
  --help                 Show this help
`;

export interface JudgeCheckResult {
  id: number;
  name: string;
  passed: boolean;
  summary: string;
  details: Record<string, unknown>;
  durationMs: number;
}

export interface VerifyJudgeReport {
  ok: boolean;
  passedCount: number;
  totalCount: number;
  verdict: string;
  chainId: number;
  network: string;
  rpc: string;
  gatewayUrl: string;
  verifiedAt: string;
  checks: JudgeCheckResult[];
}

export interface DeploymentRecord {
  chainId: number;
  network?: string;
  readRpc?: string;
  rpc?: string;
  gatewayUrl?: string;
  token: string;
  processor: string;
  policyChip: number;
  pricingChip: number;
  claimsChip: number;
  pool: string;
  factory: string;
  registry: string;
  cover: string;
  claims: string;
  flags: string;
  vaultCodehash: string;
  defaultCertId?: string;
  certId?: string;
  defaultVault?: string;
  vault?: string;
  netlistHashes: {
    pricing: string;
    claims: string;
    policy: string;
  };
  liveDemo: {
    vault: string;
    policyId: number;
    payments: Array<{
      payId: string;
      label: string;
      cents: string;
      amountBase: string;
      outcome: string;
      tx: string;
    }>;
    flags: {
      flagger1: { flagger: string; tx: string };
      flagger2: { flagger: string; tx: string };
    };
    claim: {
      claimId: string;
      fileTx: string;
      settleTx: string;
      payoutBase: string;
    };
  };
  deweb: {
    sha256: string;
    name: string;
    gatewayUrl: string;
    serverFileUrl: string;
  };
}

export interface CertificateRecord {
  chainId: number;
  processor: string;
  circuitId: number;
  netlistKeccak: string;
  nIn: number;
  nOut: number;
  nState: number;
  gates: number;
  vaultCodehash: string;
  params: Policy;
}

export interface ChainCircuitData {
  nIn: number;
  nOut: number;
  nState: number;
  gates: number;
  netlist: Uint8Array;
}

export interface ChainCertData {
  circuitId: bigint;
  netlistHash: string;
  vaultCodehash: string;
  limits: {
    capTx: number;
    capTxNew: number;
    capDay: number;
    capDayNew: number;
    holdAbove: number;
    hourStart: number;
    hourEnd: number;
  };
}

export interface ChainPoolData {
  totalAssets: bigint;
  locked: bigint;
  premiumsEarned: bigint;
  claimsPaid: bigint;
}

export interface ChainPaymentData {
  payee: string;
  timestamp: bigint;
  outcome: number;
  approved: boolean;
  amount: bigint;
  refunded: bigint;
}

export interface ChainClaimData {
  policyId: bigint;
  payId: bigint;
  paidCents: bigint;
  trigger: number;
}

export interface ChainReader {
  getChainId(): Promise<number>;
  isCpu(processor: string): Promise<boolean>;
  readCircuit(processor: string, circuitId: number): Promise<ChainCircuitData>;
  readVaultCodehash(factory: string): Promise<string>;
  isVault(factory: string, vault: string): Promise<boolean>;
  readCertificateValid(registry: string, certId: string): Promise<{ valid: boolean; revoked: boolean; cert: ChainCertData }>;
  readPool(pool: string): Promise<ChainPoolData>;
  readPayment(vault: string, payId: bigint): Promise<ChainPaymentData>;
  readTokenBalance(token: string, account: string): Promise<bigint>;
  readFlag(flags: string, payee: string): Promise<{ flaggedAt: bigint; confirmations: number }>;
  readClaim(claims: string, claimId: bigint, vault: string, payId: bigint): Promise<{ claim: ChainClaimData; paid: boolean }>;
  readTxStatus(txHash: string): Promise<{ status: number; blockNumber: number } | null>;
  close(): void;
}

export interface VerifyJudgeDeps {
  createChainReader?: (rpc: string) => ChainReader;
  fetchFn?: typeof fetch;
  provePolicy?: typeof prove;
  now?: () => Date;
}

export interface VerifyJudgeOptions {
  deploymentPath?: string;
  certPath?: string;
  rpc?: string;
  gatewayUrl?: string;
}

export interface ParsedCliArgs extends VerifyJudgeOptions {
  json: boolean;
  help: boolean;
}

export function parseCliArgs(argv: readonly string[]): ParsedCliArgs {
  const out: ParsedCliArgs = { json: false, help: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--") continue;
    if (arg === "--json") {
      out.json = true;
      continue;
    }
    if (arg === "--help" || arg === "-h") {
      out.help = true;
      continue;
    }
    const takeValue = (flag: string): string => {
      const next = argv[++i];
      if (!next || next.startsWith("--")) {
        throw new Error(`${flag} requires a value`);
      }
      return next;
    };
    if (arg === "--deployments") {
      out.deploymentPath = takeValue(arg);
      continue;
    }
    if (arg === "--cert") {
      out.certPath = takeValue(arg);
      continue;
    }
    if (arg === "--rpc") {
      out.rpc = takeValue(arg);
      continue;
    }
    if (arg === "--gateway") {
      out.gatewayUrl = takeValue(arg);
      continue;
    }
    throw new Error(`Unknown option: ${arg}`);
  }
  return out;
}

const OUTCOME_LABELS: Record<number, string> = {
  0: "Refused",
  1: "Paid",
  2: "Held",
  3: "Released",
};

const EXPECTED_SHAPES: Record<"pricing" | "claims" | "policy", { nIn: number; nOut: number; nState: number }> = {
  pricing: { nIn: 22, nOut: 16, nState: 0 },
  claims: { nIn: 44, nOut: 16, nState: 0 },
  policy: { nIn: 54, nOut: 2, nState: 0 },
};

const CERT_GET_ABI = {
  type: "function",
  name: "get",
  stateMutability: "view",
  inputs: [{ name: "certId", type: "bytes32" }],
  outputs: [{
    name: "",
    type: "tuple",
    components: [
      { name: "circuitId", type: "uint256" },
      { name: "netlistHash", type: "bytes32" },
      { name: "vaultCodehash", type: "bytes32" },
      { name: "jsonHash", type: "bytes32" },
      {
        name: "limits",
        type: "tuple",
        components: [
          { name: "capTx", type: "uint16" },
          { name: "capTxNew", type: "uint16" },
          { name: "capDay", type: "uint16" },
          { name: "capDayNew", type: "uint16" },
          { name: "holdAbove", type: "uint16" },
          { name: "hourStart", type: "uint8" },
          { name: "hourEnd", type: "uint8" },
        ],
      },
    ],
  }],
} as const;

const PAYMENT_ABI = {
  type: "function",
  name: "payment",
  stateMutability: "view",
  inputs: [{ name: "payId", type: "uint256" }],
  outputs: [{
    name: "",
    type: "tuple",
    components: [
      { name: "payee", type: "address" },
      { name: "timestamp", type: "uint64" },
      { name: "outcome", type: "uint8" },
      { name: "approved", type: "bool" },
      { name: "amount", type: "uint256" },
      { name: "refunded", type: "uint256" },
      { name: "memo", type: "bytes32" },
    ],
  }],
} as const;

export function createEthersChainReader(rpc: string): ChainReader {
  const provider = new JsonRpcProvider(rpc, undefined, { staticNetwork: true, batchMaxCount: 1 });
  return {
    async getChainId() {
      return Number((await provider.getNetwork()).chainId);
    },
    async isCpu(processor) {
      const factory = new Contract(FACTORY, ["function isCPU(address) view returns (bool)"], provider);
      return Boolean(await factory.isCPU(getAddress(processor)));
    },
    async readCircuit(processor, circuitId) {
      const cpu = new Contract(
        getAddress(processor),
        [
          "function circuitInfo(uint256) view returns (uint32,uint32,uint32,uint32)",
          "function netlist(uint256) view returns (bytes)",
        ],
        provider,
      );
      const [info, rawNetlist] = await Promise.all([
        cpu.circuitInfo(circuitId),
        cpu.netlist(circuitId),
      ]);
      const [nIn, nOut, nState, gates] = (info as unknown[]).map(Number);
      return { nIn, nOut, nState, gates, netlist: getBytes(String(rawNetlist)) };
    },
    async readVaultCodehash(factoryAddress) {
      const factory = new Contract(getAddress(factoryAddress), ["function vaultCodehash() view returns (bytes32)"], provider);
      return String(await factory.vaultCodehash()).toLowerCase();
    },
    async isVault(factoryAddress, vaultAddress) {
      const factory = new Contract(getAddress(factoryAddress), ["function isVault(address) view returns (bool)"], provider);
      return Boolean(await factory.isVault(getAddress(vaultAddress)));
    },
    async readCertificateValid(registryAddress, certId) {
      const registry = new Contract(
        getAddress(registryAddress),
        [
          "function isValid(bytes32) view returns (bool)",
          "function revoked(bytes32) view returns (bool)",
          CERT_GET_ABI,
        ],
        provider,
      );
      const [valid, revoked, rawCert] = await Promise.all([
        registry.isValid(certId),
        registry.revoked(certId),
        registry.get(certId),
      ]);
      return {
        valid: Boolean(valid),
        revoked: Boolean(revoked),
        cert: {
          circuitId: BigInt(rawCert.circuitId),
          netlistHash: String(rawCert.netlistHash).toLowerCase(),
          vaultCodehash: String(rawCert.vaultCodehash).toLowerCase(),
          limits: {
            capTx: Number(rawCert.limits.capTx),
            capTxNew: Number(rawCert.limits.capTxNew),
            capDay: Number(rawCert.limits.capDay),
            capDayNew: Number(rawCert.limits.capDayNew),
            holdAbove: Number(rawCert.limits.holdAbove),
            hourStart: Number(rawCert.limits.hourStart),
            hourEnd: Number(rawCert.limits.hourEnd),
          },
        },
      };
    },
    async readPool(poolAddress) {
      const pool = new Contract(
        getAddress(poolAddress),
        [
          "function totalAssets() view returns (uint256)",
          "function locked() view returns (uint256)",
          "function premiumsEarned() view returns (uint256)",
          "function claimsPaid() view returns (uint256)",
        ],
        provider,
      );
      const [totalAssets, locked, premiumsEarned, claimsPaid] = await Promise.all([
        pool.totalAssets(),
        pool.locked(),
        pool.premiumsEarned(),
        pool.claimsPaid(),
      ]);
      return {
        totalAssets: BigInt(totalAssets),
        locked: BigInt(locked),
        premiumsEarned: BigInt(premiumsEarned),
        claimsPaid: BigInt(claimsPaid),
      };
    },
    async readPayment(vaultAddress, payId) {
      const vault = new Contract(getAddress(vaultAddress), [PAYMENT_ABI], provider);
      const r = await vault.payment(payId);
      return {
        payee: getAddress(String(r.payee)),
        timestamp: BigInt(r.timestamp),
        outcome: Number(r.outcome),
        approved: Boolean(r.approved),
        amount: BigInt(r.amount),
        refunded: BigInt(r.refunded),
      };
    },
    async readTokenBalance(tokenAddress, account) {
      const token = new Contract(getAddress(tokenAddress), ["function balanceOf(address) view returns (uint256)"], provider);
      return BigInt(await token.balanceOf(getAddress(account)));
    },
    async readFlag(flagsAddress, payee) {
      const flags = new Contract(
        getAddress(flagsAddress),
        [
          "function flaggedAt(address) view returns (uint64)",
          "function flags(address) view returns (uint64 firstAt, uint8 source, bytes32 evidence, uint8 confirmations)",
        ],
        provider,
      );
      const [flaggedAt, flagInfo] = await Promise.all([
        flags.flaggedAt(getAddress(payee)),
        flags.flags(getAddress(payee)),
      ]);
      return {
        flaggedAt: BigInt(flaggedAt),
        confirmations: Number(flagInfo.confirmations),
      };
    },
    async readClaim(claimsAddress, claimId, vaultAddress, payId) {
      const claims = new Contract(
        getAddress(claimsAddress),
        [
          "function claims(uint256) view returns (uint256 policyId, uint256 payId, uint64 filedAt, uint32 paidCents, uint8 trigger, uint8 approvals, uint8 rejections, bytes32 sealedRef)",
          "function paid(address,uint256) view returns (bool)",
        ],
        provider,
      );
      const [rawClaim, isPaid] = await Promise.all([
        claims.claims(claimId),
        claims.paid(getAddress(vaultAddress), payId),
      ]);
      return {
        claim: {
          policyId: BigInt(rawClaim.policyId),
          payId: BigInt(rawClaim.payId),
          paidCents: BigInt(rawClaim.paidCents),
          trigger: Number(rawClaim.trigger),
        },
        paid: Boolean(isPaid),
      };
    },
    async readTxStatus(txHash) {
      const receipt = await provider.getTransactionReceipt(txHash);
      if (!receipt) return null;
      return {
        status: Number(receipt.status ?? 0),
        blockNumber: Number(receipt.blockNumber),
      };
    },
    close() {
      provider.destroy();
    },
  };
}

function normalizeHash(value: string | null | undefined): string {
  if (!value) return "";
  const bare = value.trim().toLowerCase().replace(/^0x/, "");
  return bare ? `0x${bare}` : "";
}

function formatUsdBase(baseUnits: bigint): string {
  return `$${formatUnits(baseUnits, USDT_DECIMALS)}`;
}

async function runCheck(
  id: number,
  name: string,
  fn: () => Promise<{ passed: boolean; summary: string; details: Record<string, unknown> }>,
): Promise<JudgeCheckResult> {
  const started = Date.now();
  try {
    const result = await fn();
    return {
      id,
      name,
      passed: result.passed,
      summary: result.summary,
      details: result.details,
      durationMs: Date.now() - started,
    };
  } catch (error) {
    const message = redact(error instanceof Error ? error.message : String(error));
    return {
      id,
      name,
      passed: false,
      summary: `ERROR: ${message}`,
      details: { error: message },
      durationMs: Date.now() - started,
    };
  }
}

export async function runVerifyJudge(
  options: VerifyJudgeOptions = {},
  deps: VerifyJudgeDeps = {},
): Promise<VerifyJudgeReport> {
  const deploymentPath = options.deploymentPath ?? path.join(REPO_ROOT, "deployments", "xlayer-mainnet.json");
  const certPath = options.certPath ?? path.join(REPO_ROOT, "deployments", "xlayer-mainnet-cert.json");

  const [deploymentRaw, certRaw] = await Promise.all([
    readFile(deploymentPath, "utf8"),
    readFile(certPath, "utf8"),
  ]);
  const deployment = JSON.parse(deploymentRaw) as DeploymentRecord;
  const certFile = JSON.parse(certRaw) as CertificateRecord;

  const rpc = options.rpc ?? deployment.readRpc ?? deployment.rpc ?? "https://rpc.xlayer.tech";
  const gatewayUrl = (options.gatewayUrl ?? deployment.gatewayUrl ?? "https://gateway-production-26d85310.up.railway.app").replace(/\/+$/, "");
  const certId = (deployment.certId ?? deployment.defaultCertId ?? "").toLowerCase();
  const vaultAddress = getAddress(deployment.liveDemo?.vault ?? deployment.vault ?? deployment.defaultVault ?? "");

  const chain = (deps.createChainReader ?? createEthersChainReader)(rpc);
  const fetchFn = deps.fetchFn ?? fetch;
  const proveFn = deps.provePolicy ?? prove;
  const now = deps.now ?? (() => new Date());

  let livePolicyCircuit: ChainCircuitData | undefined;
  let liveVaultCodehash: string | undefined;

  const checks: JudgeCheckResult[] = [];
  try {
    // 1. TapeOut Processor #499 & 3 Chips On-Chain
    checks.push(await runCheck(1, "TapeOut Processor #499 & 3 Chips On-Chain", async () => {
      const [chainId, registeredCpu, pricing, claims, policy] = await Promise.all([
        chain.getChainId(),
        chain.isCpu(deployment.processor),
        chain.readCircuit(deployment.processor, deployment.pricingChip),
        chain.readCircuit(deployment.processor, deployment.claimsChip),
        chain.readCircuit(deployment.processor, deployment.policyChip),
      ]);
      livePolicyCircuit = policy;

      const entries = [
        { key: "pricing" as const, id: deployment.pricingChip, circuit: pricing, expectedHash: deployment.netlistHashes.pricing },
        { key: "claims" as const, id: deployment.claimsChip, circuit: claims, expectedHash: deployment.netlistHashes.claims },
        { key: "policy" as const, id: deployment.policyChip, circuit: policy, expectedHash: deployment.netlistHashes.policy },
      ];

      const failures: string[] = [];
      if (chainId !== deployment.chainId) failures.push(`chainId ${chainId} !== ${deployment.chainId}`);
      if (!registeredCpu) failures.push(`processor ${deployment.processor} is not registered in TapeOut factory`);

      const chipsSummary: Record<string, unknown> = {};
      for (const entry of entries) {
        const shape = EXPECTED_SHAPES[entry.key];
        const liveHash = keccak256(entry.circuit.netlist).toLowerCase();
        const expectedHash = normalizeHash(entry.expectedHash);
        const shapeOk =
          entry.circuit.nIn === shape.nIn &&
          entry.circuit.nOut === shape.nOut &&
          entry.circuit.nState === shape.nState;
        const hashOk = liveHash === expectedHash;
        if (!shapeOk) {
          failures.push(`${entry.key} #${entry.id} shape ${entry.circuit.nIn}/${entry.circuit.nOut}/${entry.circuit.nState} !== ${shape.nIn}/${shape.nOut}/${shape.nState}`);
        }
        if (!hashOk) {
          failures.push(`${entry.key} #${entry.id} netlist hash mismatch (${liveHash} !== ${expectedHash})`);
        }
        chipsSummary[entry.key] = {
          id: entry.id,
          pins: `${entry.circuit.nIn}/${entry.circuit.nOut}/${entry.circuit.nState}`,
          gates: entry.circuit.gates,
          netlistKeccak: liveHash,
          hashMatch: hashOk,
        };
      }

      return {
        passed: failures.length === 0,
        summary: failures.length === 0
          ? `CPU ${deployment.processor.slice(0, 10)}… verified; Pricing #${deployment.pricingChip} (${pricing.nIn}/${pricing.nOut}/${pricing.nState}, ${pricing.gates} NAND), Claims #${deployment.claimsChip} (${claims.nIn}/${claims.nOut}/${claims.nState}, ${claims.gates} NAND), Policy #${deployment.policyChip} (${policy.nIn}/${policy.nOut}/${policy.nState}, ${policy.gates} NAND) keccak match`
          : failures.join("; "),
        details: {
          chainId,
          processor: deployment.processor,
          isCpu: registeredCpu,
          chips: chipsSummary,
          failures,
        },
      };
    }));

    // 2. Formal Proof P1-P7 Verified Independently (Z3 SMT over live mainnet Policy #3 netlist)
    checks.push(await runCheck(2, "Formal Proof P1-P7 (Live Mainnet Z3 SMT)", async () => {
      const [circuit, vaultCodehash] = await Promise.all([
        livePolicyCircuit ? Promise.resolve(livePolicyCircuit) : chain.readCircuit(deployment.processor, deployment.policyChip),
        chain.readVaultCodehash(deployment.factory),
      ]);
      liveVaultCodehash = vaultCodehash;

      const chip: Chip = {
        nIn: circuit.nIn,
        nOut: circuit.nOut,
        netlist: circuit.netlist,
      };
      const liveNetlistKeccak = keccak256(circuit.netlist).toLowerCase();
      const expectedCodehash = normalizeHash(deployment.vaultCodehash);
      const certCodehash = normalizeHash(certFile.vaultCodehash);
      const certNetlist = normalizeHash(certFile.netlistKeccak);

      const { properties, solver } = await proveFn(chip, certFile.params);
      const failedProps = propertyNames.filter(p => properties[p] !== "proven");

      const failures: string[] = [];
      if (vaultCodehash !== expectedCodehash) {
        failures.push(`VaultFactory.vaultCodehash() ${vaultCodehash} !== deployment ${expectedCodehash}`);
      }
      if (vaultCodehash !== certCodehash) {
        failures.push(`VaultFactory.vaultCodehash() ${vaultCodehash} !== cert ${certCodehash}`);
      }
      if (liveNetlistKeccak !== certNetlist) {
        failures.push(`live netlist keccak ${liveNetlistKeccak} !== cert ${certNetlist}`);
      }
      if (failedProps.length > 0) {
        failures.push(`properties not proven: ${failedProps.join(", ")}`);
      }

      return {
        passed: failures.length === 0,
        summary: failures.length === 0
          ? `P1-P7 all PROVEN (${solver}) over live Policy #${deployment.policyChip} (${circuit.gates} NAND) + vaultCodehash match`
          : failures.join("; "),
        details: {
          solver,
          circuitId: deployment.policyChip,
          gates: circuit.gates,
          liveNetlistKeccak,
          vaultCodehash,
          params: certFile.params,
          properties,
          failures,
        },
      };
    }));

    // 3. On-Chain Certificate Valid
    checks.push(await runCheck(3, "On-Chain Certificate Valid", async () => {
      const [{ valid, revoked, cert }, factoryCodehash] = await Promise.all([
        chain.readCertificateValid(deployment.registry, certId),
        liveVaultCodehash ? Promise.resolve(liveVaultCodehash) : chain.readVaultCodehash(deployment.factory),
      ]);

      const failures: string[] = [];
      if (!valid) failures.push(`CertificateRegistry.isValid(${certId}) returned false`);
      if (revoked) failures.push(`Certificate ${certId} is revoked`);
      if (Number(cert.circuitId) !== deployment.policyChip) {
        failures.push(`cert circuitId ${cert.circuitId} !== ${deployment.policyChip}`);
      }
      if (cert.netlistHash !== normalizeHash(deployment.netlistHashes.policy)) {
        failures.push(`cert netlistHash ${cert.netlistHash} !== policy netlistHash`);
      }
      if (cert.vaultCodehash !== factoryCodehash) {
        failures.push(`cert vaultCodehash ${cert.vaultCodehash} !== factory ${factoryCodehash}`);
      }

      return {
        passed: failures.length === 0,
        summary: failures.length === 0
          ? `isValid(${certId.slice(0, 12)}…) === true, revoked === false, capDay=${cert.limits.capDay}c capDayNew=${cert.limits.capDayNew}c holdAbove=${cert.limits.holdAbove}c`
          : failures.join("; "),
        details: {
          registry: deployment.registry,
          certId,
          valid,
          revoked,
          circuitId: Number(cert.circuitId),
          netlistHash: cert.netlistHash,
          vaultCodehash: cert.vaultCodehash,
          limits: cert.limits,
          failures,
        },
      };
    }));

    // 4. Full-Reserve Pool Solvency
    checks.push(await runCheck(4, "Full-Reserve Pool Solvency", async () => {
      const pool = await chain.readPool(deployment.pool);
      const solvent = pool.totalAssets >= pool.locked && pool.totalAssets > 0n;
      const freeAssets = pool.totalAssets >= pool.locked ? pool.totalAssets - pool.locked : 0n;

      return {
        passed: solvent,
        summary: solvent
          ? `SOLVENT: locked ${formatUsdBase(pool.locked)} <= totalAssets ${formatUsdBase(pool.totalAssets)} (free ${formatUsdBase(freeAssets)}, claimsPaid ${formatUsdBase(pool.claimsPaid)})`
          : `INSOLVENT OR EMPTY: locked ${formatUsdBase(pool.locked)} > totalAssets ${formatUsdBase(pool.totalAssets)}`,
        details: {
          pool: deployment.pool,
          totalAssetsBase: pool.totalAssets.toString(),
          totalAssetsUsd: formatUsdBase(pool.totalAssets),
          lockedBase: pool.locked.toString(),
          lockedUsd: formatUsdBase(pool.locked),
          freeAssetsBase: freeAssets.toString(),
          freeAssetsUsd: formatUsdBase(freeAssets),
          premiumsEarnedBase: pool.premiumsEarned.toString(),
          premiumsEarnedUsd: formatUsdBase(pool.premiumsEarned),
          claimsPaidBase: pool.claimsPaid.toString(),
          claimsPaidUsd: formatUsdBase(pool.claimsPaid),
          solvent,
        },
      };
    }));

    // 5. Live Vault 3-Outcome Receipts & Paid Claim
    checks.push(await runCheck(5, "Live Vault 3-Outcome Receipts & Trigger A Claim", async () => {
      const [vaultKnown, p1, p2, p3, vaultBalance] = await Promise.all([
        chain.isVault(deployment.factory, vaultAddress),
        chain.readPayment(vaultAddress, 1n),
        chain.readPayment(vaultAddress, 2n),
        chain.readPayment(vaultAddress, 3n),
        chain.readTokenBalance(deployment.token, vaultAddress),
      ]);

      const [flagInfo, claimInfo] = await Promise.all([
        chain.readFlag(deployment.flags, p3.payee),
        chain.readClaim(deployment.claims, BigInt(deployment.liveDemo.claim.claimId), vaultAddress, 3n),
      ]);

      const txTargets: Array<{ label: string; hash: string }> = [
        ...deployment.liveDemo.payments.map(p => ({ label: p.label, hash: p.tx })),
        { label: "flagger1", hash: deployment.liveDemo.flags.flagger1.tx },
        { label: "flagger2", hash: deployment.liveDemo.flags.flagger2.tx },
        { label: "claim_file", hash: deployment.liveDemo.claim.fileTx },
        { label: "claim_settle", hash: deployment.liveDemo.claim.settleTx },
      ];
      const receiptResults = await Promise.all(
        txTargets.map(async t => ({ ...t, receipt: await chain.readTxStatus(t.hash) })),
      );

      const failures: string[] = [];
      if (!vaultKnown) failures.push(`vault ${vaultAddress} not registered in VaultFactory`);
      if (OUTCOME_LABELS[p1.outcome] !== "Held") failures.push(`payId 1 outcome ${OUTCOME_LABELS[p1.outcome]} !== Held`);
      if (OUTCOME_LABELS[p2.outcome] !== "Refused") failures.push(`payId 2 outcome ${OUTCOME_LABELS[p2.outcome]} !== Refused`);
      if (OUTCOME_LABELS[p3.outcome] !== "Paid") failures.push(`payId 3 outcome ${OUTCOME_LABELS[p3.outcome]} !== Paid`);
      if (flagInfo.flaggedAt <= 0n || flagInfo.confirmations < 2) {
        failures.push(`2-of-2 flag missing for ${p3.payee} (flaggedAt=${flagInfo.flaggedAt}, confirmations=${flagInfo.confirmations})`);
      }
      if (!claimInfo.paid || claimInfo.claim.paidCents * 10_000n !== BigInt(deployment.liveDemo.claim.payoutBase)) {
        failures.push(`claim #${deployment.liveDemo.claim.claimId} paid=${claimInfo.paid} paidCents=${claimInfo.claim.paidCents}`);
      }
      for (const r of receiptResults) {
        if (!r.receipt || r.receipt.status !== 1) {
          failures.push(`tx ${r.label} (${r.hash}) not confirmed with status=1`);
        }
      }

      return {
        passed: failures.length === 0,
        summary: failures.length === 0
          ? `Vault ${vaultAddress.slice(0, 10)}…: #1 Held (${formatUsdBase(p1.amount)}), #2 Refused (${formatUsdBase(p2.amount)}), #3 Paid (${formatUsdBase(p3.amount)}), 2-of-2 flag confirmed, Trigger A claim #${deployment.liveDemo.claim.claimId} settled ${formatUsdBase(claimInfo.claim.paidCents * 10_000n)} (7/7 txs confirmed)`
          : failures.join("; "),
        details: {
          vault: vaultAddress,
          vaultBalanceUsd: formatUsdBase(vaultBalance),
          payments: [
            { payId: 1, outcome: OUTCOME_LABELS[p1.outcome], amountUsd: formatUsdBase(p1.amount) },
            { payId: 2, outcome: OUTCOME_LABELS[p2.outcome], amountUsd: formatUsdBase(p2.amount) },
            { payId: 3, outcome: OUTCOME_LABELS[p3.outcome], amountUsd: formatUsdBase(p3.amount) },
          ],
          flag: {
            payee: p3.payee,
            flaggedAt: flagInfo.flaggedAt.toString(),
            confirmations: flagInfo.confirmations,
          },
          claim: {
            claimId: deployment.liveDemo.claim.claimId,
            policyId: claimInfo.claim.policyId.toString(),
            payId: claimInfo.claim.payId.toString(),
            paid: claimInfo.paid,
            payoutUsd: formatUsdBase(claimInfo.claim.paidCents * 10_000n),
            settleTx: deployment.liveDemo.claim.settleTx,
          },
          receiptsConfirmed: receiptResults.filter(r => r.receipt?.status === 1).length,
          receiptsTotal: receiptResults.length,
          failures,
        },
      };
    }));

    // 6. TapeOut DeWEB Byte-for-Byte SHA-256 Verification
    checks.push(await runCheck(6, "TapeOut DeWEB Byte-for-Byte SHA-256", async () => {
      const url = deployment.deweb.serverFileUrl;
      const res = await fetchFn(url, { redirect: "follow" });
      const bytes = new Uint8Array(await res.arrayBuffer());
      const localSha256 = `0x${createHash("sha256").update(bytes).digest("hex")}`;
      const headerSha256 = normalizeHash(res.headers.get("x-tape-sha256"));
      const expectedSha256 = normalizeHash(deployment.deweb.sha256);
      const verifiedHeader = res.headers.get("x-tape-verified")?.trim() ?? "";

      const failures: string[] = [];
      if (res.status !== 200) failures.push(`HTTP ${res.status} from ${url}`);
      if (verifiedHeader !== "1") failures.push(`x-tape-verified="${verifiedHeader}" !== "1"`);
      if (localSha256 !== headerSha256) failures.push(`local SHA-256 ${localSha256} !== x-tape-sha256 ${headerSha256}`);
      if (localSha256 !== expectedSha256) failures.push(`local SHA-256 ${localSha256} !== deployment ${expectedSha256}`);

      return {
        passed: failures.length === 0,
        summary: failures.length === 0
          ? `${deployment.deweb.name} (${bytes.byteLength} bytes): SHA-256 ${localSha256.slice(0, 14)}… matches x-tape-sha256 & deployment, x-tape-verified: 1`
          : failures.join("; "),
        details: {
          url,
          tapeName: deployment.deweb.name,
          status: res.status,
          byteLength: bytes.byteLength,
          localSha256,
          headerSha256,
          expectedSha256,
          verifiedHeader,
          failures,
        },
      };
    }));

    // 7. Live ChatGPT Dots Gateway Discovery
    checks.push(await runCheck(7, "Live ChatGPT Dots Gateway Discovery", async () => {
      const endpoints = [
        `${gatewayUrl}/health`,
        `${gatewayUrl}/openapi.json`,
        `${gatewayUrl}/llms.txt`,
        `${gatewayUrl}/.well-known/agent-card.json`,
      ] as const;

      const [healthRes, openapiRes, llmsRes, cardRes] = await Promise.all(
        endpoints.map(u => fetchFn(u)),
      );
      const [healthText, openapiText, llmsText, cardText] = await Promise.all([
        healthRes.text(),
        openapiRes.text(),
        llmsRes.text(),
        cardRes.text(),
      ]);

      const failures: string[] = [];
      if (healthRes.status !== 200) failures.push(`/health HTTP ${healthRes.status}`);
      if (openapiRes.status !== 200) failures.push(`/openapi.json HTTP ${openapiRes.status}`);
      if (llmsRes.status !== 200) failures.push(`/llms.txt HTTP ${llmsRes.status}`);
      if (cardRes.status !== 200) failures.push(`/.well-known/agent-card.json HTTP ${cardRes.status}`);

      let health: Record<string, unknown> = {};
      let openapi: Record<string, unknown> = {};
      let card: Record<string, unknown> = {};
      try {
        health = JSON.parse(healthText) as Record<string, unknown>;
      } catch {
        failures.push("/health did not return valid JSON");
      }
      try {
        openapi = JSON.parse(openapiText) as Record<string, unknown>;
      } catch {
        failures.push("/openapi.json did not return valid JSON");
      }
      try {
        card = JSON.parse(cardText) as Record<string, unknown>;
      } catch {
        failures.push("/.well-known/agent-card.json did not return valid JSON");
      }

      if (health.ok !== true) failures.push(`/health ok=${String(health.ok)}`);
      if (health.mode !== "chain") failures.push(`/health mode=${String(health.mode)} !== "chain"`);
      if (Number(health.chainId) !== deployment.chainId) {
        failures.push(`/health chainId=${String(health.chainId)} !== ${deployment.chainId}`);
      }
      if (typeof health.vault !== "string" || health.vault.toLowerCase() !== vaultAddress.toLowerCase()) {
        failures.push(`/health vault=${String(health.vault)} !== ${vaultAddress}`);
      }
      if (openapi.openapi !== "3.1.0") {
        failures.push(`/openapi.json version=${String(openapi.openapi)} !== "3.1.0"`);
      }
      if (!llmsText.includes("Ceiling") || !llmsText.includes(deployment.processor)) {
        failures.push("/llms.txt missing Ceiling or mainnet processor reference");
      }
      const cardRuntime = (card.runtime ?? {}) as Record<string, unknown>;
      if (cardRuntime.mode !== "chain" || Number(cardRuntime.chainId) !== deployment.chainId) {
        failures.push(`agent-card runtime mismatch (mode=${String(cardRuntime.mode)}, chainId=${String(cardRuntime.chainId)})`);
      }

      return {
        passed: failures.length === 0,
        summary: failures.length === 0
          ? `${gatewayUrl}: /health, /openapi.json (3.1.0), /llms.txt, /.well-known/agent-card.json all HTTP 200 (mode=chain, chainId=${deployment.chainId})`
          : failures.join("; "),
        details: {
          gatewayUrl,
          statuses: {
            health: healthRes.status,
            openapi: openapiRes.status,
            llmsTxt: llmsRes.status,
            agentCard: cardRes.status,
          },
          mode: health.mode ?? null,
          chainId: health.chainId ?? null,
          vault: health.vault ?? null,
          openapiVersion: openapi.openapi ?? null,
          failures,
        },
      };
    }));
  } finally {
    chain.close();
  }

  const passedCount = checks.filter(c => c.passed).length;
  const totalCount = checks.length;
  const ok = passedCount === totalCount;

  return {
    ok,
    passedCount,
    totalCount,
    verdict: ok ? `${passedCount}/${totalCount} CHECKS PASSED` : `${passedCount}/${totalCount} CHECKS PASSED (FAILED)`,
    chainId: deployment.chainId,
    network: deployment.network ?? "xlayer-mainnet",
    rpc,
    gatewayUrl,
    verifiedAt: now().toISOString(),
    checks,
  };
}

export function formatMarkdownReport(report: VerifyJudgeReport): string {
  const lines: string[] = [
    "# Ceiling Independent Mainnet Verification",
    "",
    `- Network: \`${report.network}\` (chainId \`${report.chainId}\`)`,
    `- RPC: \`${report.rpc}\``,
    `- Gateway: \`${report.gatewayUrl}\``,
    `- Verified at: \`${report.verifiedAt}\``,
    "",
    "| # | Proof | Status | Live Evidence |",
    "| --- | --- | --- | --- |",
  ];
  for (const check of report.checks) {
    const status = check.passed ? "PASS" : "FAIL";
    const safeSummary = check.summary.replace(/\|/g, "\\|");
    lines.push(`| ${check.id} | ${check.name} | **${status}** | ${safeSummary} |`);
  }
  lines.push("");
  lines.push(`Verdict: **${report.verdict}**`);
  return lines.join("\n");
}

async function main(): Promise<number> {
  const args = parseCliArgs(process.argv.slice(2));
  if (args.help) {
    console.log(HELP);
    return 0;
  }
  const report = await runVerifyJudge({
    deploymentPath: args.deploymentPath,
    certPath: args.certPath,
    rpc: args.rpc,
    gatewayUrl: args.gatewayUrl,
  });
  if (args.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(formatMarkdownReport(report));
  }
  return report.ok ? 0 : 1;
}

function startedDirectly(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return import.meta.url === pathToFileURL(realpathSync(entry)).href;
  } catch {
    return false;
  }
}

if (startedDirectly()) {
  main()
    .then(code => {
      process.exitCode = code;
    })
    .catch(error => {
      console.error(redact(error instanceof Error ? error.message : String(error)));
      process.exitCode = 1;
    });
}
