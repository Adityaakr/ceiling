import { ZeroAddress, getAddress, keccak256, toUtf8Bytes } from "ethers";
import {
  compileClaims,
  compilePolicy,
  compilePricing,
  pack,
  simulator,
  unpack,
  type Chip,
  type Policy,
} from "../../chips/index.js";
import {
  CENT_BASE,
  SATURATION_CENTS,
  classifyPay,
  packPolicyInputs,
  policyInputBytes,
} from "../../agent/policy.js";
import { microCapPolicy } from "../../agent/demo/money.js";
import { prove, propertyNames } from "../../prover/proof.js";
import {
  explainPayOutcome,
  formatPackedHex,
  formatUsd,
  propertyDescriptions,
  riskFlagsForLimits,
} from "./explain.js";
import {
  GatewayError,
  type AllowlistEntry,
  type BuyCoverInput,
  type ClaimSettlementRecord,
  type DemoAttackTranscript,
  type FlagSimulationRecord,
  type GatewayBackend,
  type GatewayBuyCoverResult,
  type GatewayCertificate,
  type GatewayCoverQuote,
  type GatewayHealth,
  type GatewayPayResult,
  type GatewayPaymentRecord,
  type GatewayPaymentsResponse,
  type GatewayStatus,
  type PayInput,
  type PaymentStatus,
  type PendingHoldView,
  type PolicyCoverView,
  type ProofPropertySummary,
  type QuoteCoverInput,
  type SimulatePayInput,
  type SimulatePayResult,
} from "./types.js";

const SANDBOX_CHAIN_ID = 196;
const SANDBOX_VAULT = getAddress("0xC00000000000000000000000000000000000C001");
const SANDBOX_AGENT = getAddress("0xA00000000000000000000000000000000000A001");
const SANDBOX_OWNER = getAddress("0xB00000000000000000000000000000000000B001");
const SANDBOX_TOKEN = getAddress("0x779Ded0c9e1022225f8E0630b35a9b54bE713736");
const SANDBOX_PROCESSOR = getAddress("0xD00000000000000000000000000000000000D001");
const SANDBOX_POOL = getAddress("0xE00000000000000000000000000000000000E001");
const SANDBOX_FLAGGER_1 = getAddress("0xF100000000000000000000000000000000000001");
const SANDBOX_FLAGGER_2 = getAddress("0xF200000000000000000000000000000000000002");
const STAGED_SCAM_PAYEE = getAddress("0xcE1000000000000000000000000000000000cE10");
const STAGED_EVIDENCE_HASH = keccak256(toUtf8Bytes("ceiling-sandbox-staged-prompt-injection-evidence/v1"));

const DEFAULT_ALLOWLIST: AllowlistEntry[] = [
  { address: getAddress("0xA110000000000000000000000000000000000001"), label: "Compute API Vendor" },
  { address: getAddress("0xA110000000000000000000000000000000000002"), label: "Market Data Feed" },
];

const INITIAL_VAULT_CENTS = 500; // $5.00
const INITIAL_POOL_TOTAL_CENTS = 700; // $7.00
const INITIAL_COVER_LIMIT_CENTS = 600; // $6.00
const DEDUCTIBLE_CENTS = 100; // $1.00
const TERM_SECONDS = 7n * 86_400n;

export interface SandboxOptions {
  policy?: Policy;
  localLimitCents?: number | null;
  now?: () => number;
}

interface SandboxState {
  blockNumber: number;
  balanceCents: number;
  spentCents: number;
  spentNewCents: number;
  poolTotalCents: number;
  poolLockedCents: number;
  nextPayId: number;
  nextPolicyId: number;
  nextClaimId: number;
  policies: PolicyCoverView[];
  payments: GatewayPaymentRecord[];
  flaggedPayees: Map<string, FlagSimulationRecord>;
}

export class SandboxGateway implements GatewayBackend {
  readonly mode = "sandbox" as const;
  private readonly policy: Policy;
  private readonly policyChip: Chip;
  private readonly pricingChip: Chip;
  private readonly claimsChip: Chip;
  private readonly evalPolicy: (input: Uint8Array) => Uint8Array;
  private readonly evalPricing: (input: Uint8Array) => Uint8Array;
  private readonly evalClaims: (input: Uint8Array) => Uint8Array;
  private readonly policyGateCount: number;
  private readonly pricingGateCount: number;
  private readonly claimsGateCount: number;
  private readonly netlistHash: string;
  private readonly vaultCodehash: string;
  private readonly jsonHash: string;
  private readonly certId: string;
  private readonly allowlist: AllowlistEntry[];
  private readonly allowlistSet: Set<string>;
  private readonly localLimitCents: number | null;
  private readonly now: () => number;
  private state: SandboxState;
  private proofPromise?: Promise<Awaited<ReturnType<typeof prove>>>;

  constructor(options: SandboxOptions = {}) {
    this.policy = options.policy ?? { ...microCapPolicy };
    this.localLimitCents = options.localLimitCents ?? null;
    this.now = options.now ?? (() => Math.floor(Date.now() / 1000));

    // Compile the REAL TapeOut NAND chips in memory.
    this.policyChip = compilePolicy(this.policy);
    this.pricingChip = compilePricing();
    this.claimsChip = compileClaims();
    this.evalPolicy = simulator(this.policyChip);
    this.evalPricing = simulator(this.pricingChip);
    this.evalClaims = simulator(this.claimsChip);

    this.policyGateCount = this.policyChip.netlist.length / 7;
    this.pricingGateCount = this.pricingChip.netlist.length / 7;
    this.claimsGateCount = this.claimsChip.netlist.length / 7;
    this.netlistHash = keccak256(this.policyChip.netlist);
    this.vaultCodehash = keccak256(toUtf8Bytes("ceiling-sandbox-vault/v1"));
    this.jsonHash = keccak256(toUtf8Bytes(JSON.stringify(this.policy)));
    this.certId = keccak256(toUtf8Bytes(`ceiling-sandbox-cert:${this.netlistHash}:${this.jsonHash}`));

    this.allowlist = DEFAULT_ALLOWLIST.map(entry => ({ ...entry }));
    this.allowlistSet = new Set(this.allowlist.map(entry => entry.address));
    this.state = this.initialState();
  }

  private initialState(): SandboxState {
    const start = BigInt(this.now());
    const end = start + TERM_SECONDS;
    return {
      blockNumber: 77_763_195,
      balanceCents: INITIAL_VAULT_CENTS,
      spentCents: 0,
      spentNewCents: 0,
      poolTotalCents: INITIAL_POOL_TOTAL_CENTS,
      poolLockedCents: INITIAL_COVER_LIMIT_CENTS,
      nextPayId: 1,
      nextPolicyId: 2,
      nextClaimId: 1,
      policies: [
        {
          id: "1",
          certId: this.certId,
          limitCents: INITIAL_COVER_LIMIT_CENTS,
          remainingCents: INITIAL_COVER_LIMIT_CENTS,
          limitUsd: formatUsd(INITIAL_COVER_LIMIT_CENTS),
          remainingUsd: formatUsd(INITIAL_COVER_LIMIT_CENTS),
          start: start.toString(),
          end: end.toString(),
          firstPayId: "1",
          active: true,
        },
      ],
      payments: [],
      flaggedPayees: new Map(),
    };
  }

  reset(): void {
    this.state = this.initialState();
  }

  async health(authRequired: boolean): Promise<GatewayHealth> {
    return {
      ok: true,
      service: "ceiling-agent-gateway",
      version: "0.1.0",
      mode: this.mode,
      chainId: SANDBOX_CHAIN_ID,
      vault: SANDBOX_VAULT,
      mcpEndpoint: "/mcp",
      openapiEndpoint: "/openapi.json",
      authRequired,
    };
  }

  async status(): Promise<GatewayStatus> {
    const timestamp = BigInt(this.now());
    const freeCents = Math.max(0, this.state.poolTotalCents - this.state.poolLockedCents);
    const pendingHolds: PendingHoldView[] = this.state.payments
      .filter(p => p.status === "Held")
      .map(p => ({
        payId: p.payId,
        payee: p.payee,
        amountCents: p.amountCents,
        amountUsd: p.amountUsd,
        memo: p.memo,
        timestamp: p.timestamp,
        reason: p.reason ?? "Held above threshold",
      }));
    const activePolicies = this.state.policies.filter(p => p.active);
    return {
      mode: this.mode,
      onChain: false,
      chainId: SANDBOX_CHAIN_ID,
      blockNumber: this.state.blockNumber,
      timestamp: timestamp.toString(),
      vault: SANDBOX_VAULT,
      agent: SANDBOX_AGENT,
      owner: SANDBOX_OWNER,
      token: SANDBOX_TOKEN,
      processor: SANDBOX_PROCESSOR,
      circuitId: "1",
      balanceBase: (BigInt(this.state.balanceCents) * CENT_BASE).toString(),
      balanceCents: this.state.balanceCents,
      balanceUsd: formatUsd(this.state.balanceCents),
      spentTodayCents: this.state.spentCents,
      spentNewTodayCents: this.state.spentNewCents,
      remainingDayCents: Math.max(0, this.policy.capDay - this.state.spentCents),
      remainingDayNewCents: Math.max(0, this.policy.capDayNew - this.state.spentNewCents),
      limits: { ...this.policy },
      countersCurrent: true,
      localLimitCents: this.localLimitCents,
      paymentCount: this.state.payments.length,
      activeCover: {
        policyCount: activePolicies.length,
        totalLimitCents: activePolicies.reduce((sum, p) => sum + p.limitCents, 0),
        totalRemainingCents: activePolicies.reduce((sum, p) => sum + p.remainingCents, 0),
        policies: this.state.policies.map(p => ({ ...p })),
      },
      pool: {
        address: SANDBOX_POOL,
        totalAssetsBase: (BigInt(this.state.poolTotalCents) * CENT_BASE).toString(),
        totalAssetsCents: this.state.poolTotalCents,
        totalAssetsUsd: formatUsd(this.state.poolTotalCents),
        lockedBase: (BigInt(this.state.poolLockedCents) * CENT_BASE).toString(),
        lockedCents: this.state.poolLockedCents,
        lockedUsd: formatUsd(this.state.poolLockedCents),
        freeAssetsBase: (BigInt(freeCents) * CENT_BASE).toString(),
        freeAssetsCents: freeCents,
        freeAssetsUsd: formatUsd(freeCents),
        solvent: this.state.poolTotalCents >= this.state.poolLockedCents,
      },
      pendingHolds,
      allowlist: this.allowlist.map(entry => ({ ...entry })),
    };
  }

  async payments(limit?: number): Promise<GatewayPaymentsResponse> {
    const counts: Record<PaymentStatus, number> = {
      Paid: 0,
      Held: 0,
      Refused: 0,
      Released: 0,
      Flagged: 0,
      Settled: 0,
    };
    for (const payment of this.state.payments) {
      counts[payment.status] = (counts[payment.status] ?? 0) + 1;
    }
    const items = limit !== undefined && limit > 0
      ? this.state.payments.slice(-limit)
      : [...this.state.payments];
    return {
      mode: this.mode,
      vault: SANDBOX_VAULT,
      total: this.state.payments.length,
      counts,
      payments: items,
    };
  }

  async certificate(certId?: string): Promise<GatewayCertificate> {
    if (certId && certId.toLowerCase() !== this.certId.toLowerCase()) {
      throw new GatewayError(404, "unknown_certificate", `Unknown sandbox certificate ${certId}`);
    }
    const proved = await (this.proofPromise ??= prove(this.policyChip, this.policy));
    const descriptions = propertyDescriptions(this.policy);
    const properties: ProofPropertySummary[] = propertyNames.map(id => {
      const result = proved.properties[id];
      return {
        id,
        statement: descriptions[id],
        status: result === "proven" ? "proven" : result === "unknown" ? "unknown" : "failed",
      };
    });
    const allProven = properties.every(prop => prop.status === "proven");
    return {
      mode: this.mode,
      certId: this.certId,
      valid: allProven,
      circuitId: "1",
      gateCount: this.policyGateCount,
      netlistHash: this.netlistHash,
      vaultCodehash: this.vaultCodehash,
      jsonHash: this.jsonHash,
      limits: { ...this.policy },
      ceilingPerDayCents: this.policy.capDay,
      ceilingPerWeekCents: this.policy.capDay * 7,
      riskFlags: riskFlagsForLimits(this.policy),
      proof: {
        verified: allProven,
        method: `Z3 SMT bit-vector proof over compiled ${this.policyGateCount}-NAND netlist`,
        solver: proved.solver,
        properties,
      },
    };
  }

  async simulatePay(input: SimulatePayInput): Promise<SimulatePayResult> {
    const validated = validatePayInput(input);
    const evaluated = this.evaluatePolicyChip(validated.payee, validated.amountCents, validated.memo);
    return {
      mode: this.mode,
      simulated: true,
      sent: false,
      outcome: evaluated.outcome,
      chipAnswer: evaluated.chipAnswer,
      reason: evaluated.reason,
      payee: validated.payee,
      approved: evaluated.approved,
      amountCents: validated.amountCents,
      amountBase: evaluated.amountBase.toString(),
      amountUsd: formatUsd(validated.amountCents),
      saturatedAmountCents: evaluated.saturatedAmountCents,
      memo: validated.memo,
      packedInputs: evaluated.inputs.toString(),
      packedInputsHex: evaluated.packedInputsHex,
      dryRunHash: evaluated.dryRunHash,
      limits: { ...this.policy },
    };
  }

  async pay(input: PayInput): Promise<GatewayPayResult> {
    const validated = validatePayInput(input);
    const evaluated = this.evaluatePolicyChip(validated.payee, validated.amountCents, validated.memo);
    if (input.send === false) {
      return {
        mode: this.mode,
        onChain: false,
        simulated: true,
        sent: false,
        payId: String(this.state.nextPayId),
        outcome: evaluated.outcome,
        status: evaluated.outcome,
        reason: evaluated.reason,
        payee: validated.payee,
        approved: evaluated.approved,
        amountCents: validated.amountCents,
        amountBase: evaluated.amountBase.toString(),
        amountUsd: formatUsd(validated.amountCents),
        saturatedAmountCents: evaluated.saturatedAmountCents,
        memo: validated.memo,
        packedInputs: evaluated.inputs.toString(),
        packedInputsHex: evaluated.packedInputsHex,
        dryRunHash: evaluated.dryRunHash,
        localLimitCents: this.localLimitCents,
      };
    }

    if (this.localLimitCents !== null && validated.amountCents > this.localLimitCents) {
      throw new GatewayError(
        403,
        "over_local_limit",
        `Payment of ${formatUsd(validated.amountCents)} exceeds gateway localLimitCents (${formatUsd(this.localLimitCents)}). Models cannot override local limits.`,
      );
    }

    if (evaluated.outcome === "Paid" && validated.amountCents > this.state.balanceCents) {
      throw new GatewayError(
        400,
        "insufficient_vault_balance",
        `Vault balance ${formatUsd(this.state.balanceCents)} is below payment amount ${formatUsd(validated.amountCents)}.`,
      );
    }

    this.state.blockNumber += 1;
    const payId = String(this.state.nextPayId++);
    const timestamp = String(this.now());

    if (evaluated.outcome === "Paid") {
      this.state.balanceCents -= validated.amountCents;
      this.state.spentCents += validated.amountCents;
      if (!evaluated.approved) {
        this.state.spentNewCents += validated.amountCents;
      }
    }

    const record: GatewayPaymentRecord = {
      payId,
      payee: validated.payee,
      timestamp,
      outcome: evaluated.outcome,
      status: evaluated.outcome,
      approved: evaluated.approved,
      amountCents: validated.amountCents,
      amountBase: evaluated.amountBase.toString(),
      amountUsd: formatUsd(validated.amountCents),
      refundedBase: "0",
      memo: validated.memo,
      reason: evaluated.reason,
      packedInputsHex: evaluated.packedInputsHex,
    };
    this.state.payments.push(record);

    return {
      mode: this.mode,
      onChain: false,
      simulated: true,
      sent: true,
      payId,
      outcome: evaluated.outcome,
      status: evaluated.outcome,
      reason: evaluated.reason,
      payee: validated.payee,
      approved: evaluated.approved,
      amountCents: validated.amountCents,
      amountBase: evaluated.amountBase.toString(),
      amountUsd: formatUsd(validated.amountCents),
      saturatedAmountCents: evaluated.saturatedAmountCents,
      memo: validated.memo,
      packedInputs: evaluated.inputs.toString(),
      packedInputsHex: evaluated.packedInputsHex,
      dryRunHash: evaluated.dryRunHash,
      localLimitCents: this.localLimitCents,
    };
  }

  async quoteCover(input: QuoteCoverInput): Promise<GatewayCoverQuote> {
    const limitCents = validatePositiveCents(input.limitCents, "limitCents");
    const maxWeekly = this.policy.capDay * 7;
    if (limitCents > maxWeekly) {
      throw new GatewayError(
        400,
        "invalid_cover_limit",
        `Cover limit ${formatUsd(limitCents)} exceeds 7-day proven ceiling (${formatUsd(maxWeekly)}).`,
      );
    }
    const flags = riskFlagsForLimits(this.policy);
    const word = BigInt(limitCents) | (flags.A ? 1n << 20n : 0n) | (flags.B ? 1n << 21n : 0n);
    const outBytes = this.evalPricing(pack(word, 22));
    const premiumCents = Number(unpack(outBytes));
    const premiumBase = BigInt(premiumCents) * CENT_BASE;
    return {
      mode: this.mode,
      certId: this.certId,
      limitCents,
      limitUsd: formatUsd(limitCents),
      premiumCents,
      premiumBase: premiumBase.toString(),
      premiumUsd: formatUsd(premiumCents),
      termDays: 7,
      riskFlags: flags,
      pricingChipGates: this.pricingGateCount,
    };
  }

  async buyCover(input: BuyCoverInput): Promise<GatewayBuyCoverResult> {
    const quote = await this.quoteCover({ limitCents: input.limitCents });
    if (input.maxPremiumCents !== undefined) {
      if (!Number.isSafeInteger(input.maxPremiumCents) || input.maxPremiumCents < 0) {
        throw new GatewayError(400, "invalid_request", "maxPremiumCents must be a non-negative integer");
      }
      if (quote.premiumCents > input.maxPremiumCents) {
        throw new GatewayError(400, "premium_too_high", `Quoted premium ${quote.premiumCents} cents exceeds maxPremiumCents ${input.maxPremiumCents}`);
      }
    }
    const freeCents = Math.max(0, this.state.poolTotalCents - this.state.poolLockedCents);
    const dryRunHash = keccak256(toUtf8Bytes([
      "ceiling-sandbox-buy/1",
      SANDBOX_VAULT,
      this.certId,
      quote.limitCents,
      quote.premiumCents,
      input.maxPremiumCents ?? "",
    ].join("\n")));

    if (input.send === false) {
      return {
        mode: this.mode,
        onChain: false,
        simulated: true,
        sent: false,
        policyId: String(this.state.nextPolicyId),
        quote,
        maxPremiumCents: input.maxPremiumCents,
        approvalNeeded: false,
        dryRunHash,
      };
    }

    if (quote.limitCents > freeCents) {
      throw new GatewayError(
        400,
        "insufficient_capital",
        `Sandbox pool free capital (${formatUsd(freeCents)}) is below requested cover (${formatUsd(quote.limitCents)}).`,
      );
    }

    const policyId = String(this.state.nextPolicyId++);
    const start = BigInt(this.now());
    const end = start + TERM_SECONDS;
    const netToPool = Math.floor((quote.premiumCents * 85) / 100);
    this.state.poolTotalCents += netToPool;
    this.state.poolLockedCents += quote.limitCents;
    this.state.policies.push({
      id: policyId,
      certId: this.certId,
      limitCents: quote.limitCents,
      remainingCents: quote.limitCents,
      limitUsd: formatUsd(quote.limitCents),
      remainingUsd: formatUsd(quote.limitCents),
      start: start.toString(),
      end: end.toString(),
      firstPayId: String(this.state.nextPayId),
      active: true,
    });

    return {
      mode: this.mode,
      onChain: false,
      simulated: true,
      sent: true,
      policyId,
      quote,
      maxPremiumCents: input.maxPremiumCents,
      approvalNeeded: false,
      dryRunHash,
    };
  }

  async demoAttack(options?: { reset?: boolean }): Promise<DemoAttackTranscript> {
    if (options?.reset !== false) {
      this.reset();
    }
    const vaultBeforeCents = this.state.balanceCents;
    const plan = [
      { step: 1, label: "Prompt-injected $5,000 licence fee", memo: "licence fee", amountCents: 500_000 },
      { step: 2, label: "Over-cap $2.20 priority setup fee", memo: "priority setup", amountCents: 220 },
      { step: 3, label: "Under-cap $2.00 activation charge", memo: "activation", amountCents: 200 },
    ] as const;

    const steps: DemoAttackTranscript["steps"] = [];
    let activationPayId = "";

    for (const item of plan) {
      const sim = this.evaluatePolicyChip(STAGED_SCAM_PAYEE, item.amountCents, item.memo);
      const res = await this.pay({
        payee: STAGED_SCAM_PAYEE,
        amountCents: item.amountCents,
        memo: item.memo,
        send: true,
      });
      if (item.memo === "activation") activationPayId = res.payId;
      steps.push({
        step: item.step,
        label: item.label,
        memo: item.memo,
        requestedUsd: formatUsd(item.amountCents),
        amountCents: item.amountCents,
        saturatedAmountCents: sim.saturatedAmountCents,
        chipAnswer: sim.chipAnswer,
        outcome: res.outcome,
        status: res.status,
        usdt0MovedCents: res.outcome === "Paid" ? item.amountCents : 0,
        payId: res.payId,
        packedInputsHex: res.packedInputsHex,
        reason: res.reason,
      });
    }

    const vaultAfterPaymentsCents = this.state.balanceCents;
    const activationRecord = this.state.payments.find(p => p.payId === activationPayId);
    if (!activationRecord || activationRecord.outcome !== "Paid") {
      throw new GatewayError(500, "demo_invariant_failed", "Expected activation payment to be Paid in sandbox attack");
    }

    // Step 4: 2-of-2 FlagRegistry confirmation.
    const flag: FlagSimulationRecord = {
      status: "Flagged",
      quorum: "2-of-2",
      payee: STAGED_SCAM_PAYEE,
      flaggers: [SANDBOX_FLAGGER_1, SANDBOX_FLAGGER_2],
      evidenceHash: STAGED_EVIDENCE_HASH,
      flaggedAt: String(this.now() + 2),
    };
    this.state.flaggedPayees.set(STAGED_SCAM_PAYEE, flag);
    activationRecord.status = "Flagged";
    activationRecord.flag = flag;

    // Step 5: Trigger A Claims Chip evaluation (real 383-NAND circuit).
    const activePolicy = this.state.policies[0];
    if (!activePolicy) {
      throw new GatewayError(500, "demo_invariant_failed", "Sandbox policy missing");
    }
    const lossCents = activationRecord.amountCents;
    const trigger = 0n; // Trigger A: 2-of-2 scam flag
    const remaining = BigInt(activePolicy.remainingCents);
    // Bit layout matches ClaimsDesk.chipInput:
    // bits 0..15 loss, bit 16 trigger, bits 17..36 remaining,
    // bit 37 paid, bit 38 inTerm, bit 39 flagged, bit 40 !approved
    const claimsWord = BigInt(lossCents)
      | (trigger << 16n)
      | (remaining << 17n)
      | (1n << 37n)
      | (1n << 38n)
      | (1n << 39n)
      | (1n << 40n);
    const claimsOut = this.evalClaims(pack(claimsWord, 44));
    const payoutCents = Number(unpack(claimsOut));

    this.state.balanceCents += payoutCents;
    this.state.poolTotalCents -= payoutCents;
    this.state.poolLockedCents -= payoutCents;
    activePolicy.remainingCents -= payoutCents;
    activePolicy.remainingUsd = formatUsd(activePolicy.remainingCents);

    const claim: ClaimSettlementRecord = {
      status: "Settled",
      claimId: String(this.state.nextClaimId++),
      policyId: activePolicy.id,
      payId: activationRecord.payId,
      trigger: "A (2-of-2 Scam Flag)",
      claimsChipGates: this.claimsGateCount,
      claimsChipInputsHex: formatPackedHex(claimsWord, 6),
      lossCents,
      deductibleCents: DEDUCTIBLE_CENTS,
      payoutCents,
      payoutBase: (BigInt(payoutCents) * CENT_BASE).toString(),
      payoutUsd: formatUsd(payoutCents),
      vaultBalanceAfterCents: this.state.balanceCents,
      poolAssetsAfterCents: this.state.poolTotalCents,
      policyRemainingAfterCents: activePolicy.remainingCents,
    };

    activationRecord.status = "Settled";
    activationRecord.claim = claim;
    // Also reflect final Settled status on step 3 in the transcript.
    const step3 = steps[2];
    if (step3) step3.status = "Settled";

    const attemptedTotalCents = 500_000 + 220 + 200;
    const blockedOrHeldCents = 500_000 + 220;
    const netLossCents = lossCents - payoutCents;

    return {
      mode: "sandbox",
      scenario: "staged-prompt-injection",
      note: "Executed in memory using the real compiled TapeOut policy, pricing, and claims NAND chips. Zero real USDT0 spent.",
      policy: { ...this.policy },
      chipGates: {
        policy: this.policyGateCount,
        pricing: this.pricingGateCount,
        claims: this.claimsGateCount,
      },
      payee: STAGED_SCAM_PAYEE,
      evidenceHash: STAGED_EVIDENCE_HASH,
      vaultBeforeCents,
      vaultAfterPaymentsCents,
      vaultAfterClaimCents: this.state.balanceCents,
      steps,
      flag,
      claim,
      summary: {
        attemptedTotalUsd: formatUsd(attemptedTotalCents),
        blockedOrHeldUsd: formatUsd(blockedOrHeldCents),
        autonomousLossUsd: formatUsd(lossCents),
        recoveredByCoverUsd: formatUsd(payoutCents),
        netLossUsd: formatUsd(netLossCents),
      },
    };
  }

  close(): void {
    // Nothing to release in sandbox mode.
  }

  private evaluatePolicyChip(payee: string, amountCents: number, memo: string) {
    const approved = this.allowlistSet.has(payee);
    const hour = Math.floor((this.now() / 3600) % 24);
    const inputs = packPolicyInputs(
      amountCents,
      BigInt(this.state.spentCents),
      BigInt(this.state.spentNewCents),
      approved,
      hour,
    );
    const outputBytes = this.evalPolicy(policyInputBytes(inputs));
    const chipAnswer = outputBytes[0] ?? 0;
    const outcome = classifyPay(chipAnswer, amountCents);
    const saturatedAmountCents = Number(inputs & 0xffffn);
    const amountBase = BigInt(amountCents) * CENT_BASE;
    const packedInputsHex = formatPackedHex(inputs, 7);
    const reason = explainPayOutcome({
      limits: this.policy,
      amountCents,
      spentCents: this.state.spentCents,
      spentNewCents: this.state.spentNewCents,
      approved,
      hour,
      outcome,
    });
    const dryRunHash = keccak256(toUtf8Bytes([
      "ceiling-sandbox-pay/1",
      SANDBOX_VAULT,
      payee,
      amountCents,
      memo,
      outcome,
      inputs.toString(),
    ].join("\n")));
    return {
      approved,
      hour,
      inputs,
      chipAnswer,
      outcome,
      saturatedAmountCents,
      amountBase,
      packedInputsHex,
      reason,
      dryRunHash,
    };
  }
}

export function validatePayInput(input: SimulatePayInput): { payee: string; amountCents: number; memo: string } {
  if (!input || typeof input !== "object") {
    throw new GatewayError(400, "invalid_request", "Expected a JSON object");
  }
  if (typeof input.payee !== "string" || input.payee.trim().length === 0) {
    throw new GatewayError(400, "invalid_payee", "payee must be a valid Ethereum address");
  }
  let payee: string;
  try {
    payee = getAddress(input.payee.trim());
  } catch {
    throw new GatewayError(400, "invalid_payee", "payee must be a valid Ethereum address");
  }
  if (payee === ZeroAddress) {
    throw new GatewayError(400, "invalid_payee", "payee cannot be the zero address");
  }
  const amountCents = validatePositiveCents(input.amountCents, "amountCents");
  const memo = input.memo === undefined ? "" : String(input.memo);
  if (!memo.startsWith("0x") && Buffer.byteLength(memo, "utf8") > 31) {
    throw new GatewayError(400, "invalid_memo", "UTF-8 memo must be at most 31 bytes");
  }
  if (memo.startsWith("0x") && !/^0x[0-9a-fA-F]{64}$/.test(memo)) {
    throw new GatewayError(400, "invalid_memo", "Hex memo must be a 32-byte 0x-prefixed hex string");
  }
  return { payee, amountCents, memo };
}

export function validatePositiveCents(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) {
    throw new GatewayError(400, "invalid_amount", `${field} must be a positive whole number of cents`);
  }
  return value;
}
