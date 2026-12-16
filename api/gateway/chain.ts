import { Contract, JsonRpcProvider, getBytes } from "ethers";
import {
  Ceiling,
  CENT_BASE,
  isPinnedAnvilFork,
  loadConfig,
  type CeilingConfig,
  type PolicyLimits,
} from "../../agent/client.js";
import { overLocalLimit, mcpMayBroadcast } from "../../agent/mcp.js";
import {
  explainPayOutcome,
  formatPackedHex,
  formatUsd,
  propertyDescriptions,
  riskFlagsForLimits,
  scrubSecrets,
} from "./explain.js";
import { validatePayInput, validatePositiveCents } from "./sandbox.js";
import {
  GatewayError,
  type BuyCoverInput,
  type DemoAttackTranscript,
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

const PROCESSOR_READ_ABI = [
  "function netlist(uint256 id) view returns (bytes)",
];

export interface ChainGatewayOptions {
  configPath?: string;
  config?: CeilingConfig;
  localLimitCents?: number | null;
}

export class ChainGateway implements GatewayBackend {
  readonly mode = "chain" as const;
  private readonly localLimitCents: number | null;
  private readonly fork: boolean;

  private constructor(
    private readonly ceiling: Ceiling,
    private readonly config: CeilingConfig,
    fork: boolean,
    localLimitCents: number | null,
  ) {
    this.fork = fork;
    this.localLimitCents = localLimitCents;
  }

  static async connect(options: ChainGatewayOptions): Promise<ChainGateway> {
    const config = options.config ?? (options.configPath ? loadConfig(options.configPath) : undefined);
    if (!config) {
      throw new Error("Chain mode requires CEILING_CONFIG pointing to a deployment JSON");
    }
    const ceiling = await Ceiling.connect(config);
    const provider = new JsonRpcProvider(config.rpc, config.chainId, { staticNetwork: true, cacheTimeout: -1, batchMaxCount: 1 });
    let fork = false;
    try {
      fork = await isPinnedAnvilFork(provider, config.rpc);
    } finally {
      provider.destroy();
    }
    const effectiveLimit = options.localLimitCents !== undefined
      ? options.localLimitCents
      : (config.localLimitCents ?? null);
    return new ChainGateway(ceiling, config, fork, effectiveLimit);
  }

  async health(authRequired: boolean): Promise<GatewayHealth> {
    return {
      ok: true,
      service: "ceiling-agent-gateway",
      version: "0.1.0",
      mode: this.mode,
      chainId: this.config.chainId,
      vault: this.config.vault,
      mcpEndpoint: "/mcp",
      openapiEndpoint: "/openapi.json",
      authRequired,
    };
  }

  async status(): Promise<GatewayStatus> {
    try {
      const [status, cert, payments] = await Promise.all([
        this.ceiling.status(),
        this.ceiling.readCertificate(),
        this.ceiling.listPayments(),
      ]);
      const spentToday = status.countersCurrent ? Number(status.spentCents) : 0;
      const spentNewToday = status.countersCurrent ? Number(status.spentNewCents) : 0;
      const totalAssetsCents = Number(status.pool.totalAssetsBase / CENT_BASE);
      const lockedCents = Number(status.pool.lockedBase / CENT_BASE);
      const freeAssetsCents = Number(status.pool.freeAssetsBase / CENT_BASE);
      const now = status.timestamp;
      const policies: PolicyCoverView[] = status.policies.map(policy => ({
        id: policy.id.toString(),
        certId: policy.certId,
        limitCents: policy.limitCents,
        remainingCents: policy.remainingCents,
        limitUsd: formatUsd(policy.limitCents),
        remainingUsd: formatUsd(policy.remainingCents),
        start: policy.start.toString(),
        end: policy.end.toString(),
        firstPayId: policy.firstPayId.toString(),
        active: now >= policy.start && now < policy.end && policy.remainingCents > 0,
      }));
      const activePolicies = policies.filter(p => p.active);
      const pendingHolds: PendingHoldView[] = payments
        .filter(p => p.outcome === "Held")
        .map(p => ({
          payId: p.payId.toString(),
          payee: p.payee,
          amountCents: Number(p.amountCents),
          amountUsd: formatUsd(p.amountCents),
          memo: p.memo,
          timestamp: p.timestamp.toString(),
          reason: `Held above ${formatUsd(cert.limits.holdAbove)} for owner review`,
        }));
      return {
        mode: this.mode,
        onChain: true,
        chainId: status.chainId,
        blockNumber: status.blockNumber,
        timestamp: status.timestamp.toString(),
        vault: status.vault,
        agent: status.agent,
        owner: status.owner,
        token: status.token,
        processor: status.processor,
        circuitId: status.circuitId.toString(),
        balanceBase: status.balanceBase.toString(),
        balanceCents: Number(status.balanceCents),
        balanceUsd: formatUsd(status.balanceCents),
        spentTodayCents: spentToday,
        spentNewTodayCents: spentNewToday,
        remainingDayCents: Math.max(0, cert.limits.capDay - spentToday),
        remainingDayNewCents: Math.max(0, cert.limits.capDayNew - spentNewToday),
        limits: cert.limits,
        countersCurrent: status.countersCurrent,
        localLimitCents: this.localLimitCents,
        paymentCount: Number(status.paymentCount),
        activeCover: {
          policyCount: activePolicies.length,
          totalLimitCents: activePolicies.reduce((sum, p) => sum + p.limitCents, 0),
          totalRemainingCents: activePolicies.reduce((sum, p) => sum + p.remainingCents, 0),
          policies,
        },
        pool: {
          address: status.pool.address,
          totalAssetsBase: status.pool.totalAssetsBase.toString(),
          totalAssetsCents,
          totalAssetsUsd: formatUsd(totalAssetsCents),
          lockedBase: status.pool.lockedBase.toString(),
          lockedCents,
          lockedUsd: formatUsd(lockedCents),
          freeAssetsBase: status.pool.freeAssetsBase.toString(),
          freeAssetsCents,
          freeAssetsUsd: formatUsd(freeAssetsCents),
          solvent: status.pool.totalAssetsBase >= status.pool.lockedBase,
        },
        pendingHolds,
      };
    } catch (error) {
      throw wrapChainError(error);
    }
  }

  async payments(limit?: number): Promise<GatewayPaymentsResponse> {
    try {
      const records = await this.ceiling.listPayments();
      const counts: Record<PaymentStatus, number> = {
        Paid: 0,
        Held: 0,
        Refused: 0,
        Released: 0,
        Flagged: 0,
        Settled: 0,
      };
      const mapped: GatewayPaymentRecord[] = records.map(r => {
        const status: PaymentStatus = r.outcome;
        counts[status] = (counts[status] ?? 0) + 1;
        return {
          payId: r.payId.toString(),
          payee: r.payee,
          timestamp: r.timestamp.toString(),
          outcome: r.outcome,
          status,
          approved: r.approved,
          amountCents: Number(r.amountCents),
          amountBase: r.amountBase.toString(),
          amountUsd: formatUsd(r.amountCents),
          refundedBase: r.refundedBase.toString(),
          memo: r.memo,
        };
      });
      const sliced = limit !== undefined && limit > 0 ? mapped.slice(-limit) : mapped;
      return {
        mode: this.mode,
        vault: this.config.vault,
        total: mapped.length,
        counts,
        payments: sliced,
      };
    } catch (error) {
      throw wrapChainError(error);
    }
  }

  async certificate(certId?: string): Promise<GatewayCertificate> {
    try {
      const cert = await this.ceiling.readCertificate(certId);
      const gateCount = await this.readGateCount(cert.circuitId);
      const descriptions = propertyDescriptions(cert.limits);
      const propStatus = cert.valid ? "verified-on-chain" : "unknown";
      const properties: ProofPropertySummary[] = (["P1", "P2", "P3", "P4", "P5", "P6", "P7"] as const).map(id => ({
        id,
        statement: descriptions[id],
        status: propStatus,
      }));
      return {
        mode: this.mode,
        certId: cert.certId,
        valid: cert.valid,
        circuitId: cert.circuitId.toString(),
        gateCount,
        netlistHash: cert.netlistHash,
        vaultCodehash: cert.vaultCodehash,
        jsonHash: cert.jsonHash,
        limits: cert.limits,
        ceilingPerDayCents: cert.limits.capDay,
        ceilingPerWeekCents: cert.limits.capDay * 7,
        riskFlags: riskFlagsForLimits(cert.limits),
        proof: {
          verified: cert.valid,
          method: "On-chain CertificateRegistry attestation (prover-certified P1-P7 bounds)",
          solver: "on-chain-registry",
          properties,
        },
      };
    } catch (error) {
      throw wrapChainError(error);
    }
  }

  async simulatePay(input: SimulatePayInput): Promise<SimulatePayResult> {
    const validated = validatePayInput(input);
    try {
      const [sim, cert, st] = await Promise.all([
        this.ceiling.vault.pay(validated.payee, validated.amountCents, validated.memo, { send: false }),
        this.ceiling.readCertificate(),
        this.ceiling.status(),
      ]);
      const chipAnswer = sim.outcome === "Paid" ? 1 : sim.outcome === "Held" ? 2 : 0;
      const hour = Number((st.timestamp / 3_600n) % 24n);
      const spentCents = st.countersCurrent ? Number(st.spentCents) : 0;
      const spentNewCents = st.countersCurrent ? Number(st.spentNewCents) : 0;
      return {
        mode: this.mode,
        simulated: true,
        sent: false,
        outcome: sim.outcome,
        chipAnswer,
        reason: explainPayOutcome({
          limits: cert.limits,
          amountCents: validated.amountCents,
          spentCents,
          spentNewCents,
          approved: sim.approved,
          hour,
          outcome: sim.outcome,
        }),
        payee: sim.payee,
        approved: sim.approved,
        amountCents: sim.amountCents,
        amountBase: sim.amountBase.toString(),
        amountUsd: formatUsd(sim.amountCents),
        saturatedAmountCents: Number(sim.inputs & 0xffffn),
        memo: sim.memo,
        packedInputs: sim.inputs.toString(),
        packedInputsHex: formatPackedHex(sim.inputs, 7),
        dryRunHash: sim.dryRunHash,
        limits: cert.limits,
      };
    } catch (error) {
      throw await this.payError(error, validated.amountCents);
    }
  }

  async pay(input: PayInput, context?: { viaMcp?: boolean }): Promise<GatewayPayResult> {
    const validated = validatePayInput(input);
    const send = input.send === true;
    try {
      const [cert, st] = await Promise.all([
        this.ceiling.readCertificate(),
        this.ceiling.status(),
      ]);

      if (send) {
        if (this.localLimitCents !== null && overLocalLimit(validated.amountCents, this.localLimitCents)) {
          throw new GatewayError(
            403,
            "over_local_limit",
            `Payment of ${formatUsd(validated.amountCents)} exceeds gateway localLimitCents (${formatUsd(this.localLimitCents)}). Models cannot override local limits.`,
          );
        }
        if (context?.viaMcp && !mcpMayBroadcast(this.fork)) {
          throw new GatewayError(
            403,
            "mcp_mainnet_blocked",
            "MCP cannot broadcast on mainnet. Use the SDK with CEILING_MAINNET_SEND=1 and confirm hash.",
          );
        }
      }

      const result = await this.ceiling.vault.pay(
        validated.payee,
        validated.amountCents,
        validated.memo,
        send
          ? { send: true, confirm: context?.viaMcp ? undefined : input.confirm }
          : { send: false },
      );

      const hour = Number((st.timestamp / 3_600n) % 24n);
      const spentCents = st.countersCurrent ? Number(st.spentCents) : 0;
      const spentNewCents = st.countersCurrent ? Number(st.spentNewCents) : 0;
      return {
        mode: this.mode,
        onChain: true,
        simulated: true,
        sent: result.sent,
        payId: result.payId.toString(),
        outcome: result.outcome,
        status: result.outcome,
        reason: explainPayOutcome({
          limits: cert.limits,
          amountCents: result.amountCents,
          spentCents,
          spentNewCents,
          approved: result.approved,
          hour,
          outcome: result.outcome,
        }),
        payee: result.payee,
        approved: result.approved,
        amountCents: result.amountCents,
        amountBase: result.amountBase.toString(),
        amountUsd: formatUsd(result.amountCents),
        saturatedAmountCents: Number(result.inputs & 0xffffn),
        memo: result.memo,
        packedInputs: result.inputs.toString(),
        packedInputsHex: formatPackedHex(result.inputs, 7),
        dryRunHash: result.dryRunHash,
        transactionHash: result.transactionHash,
        localLimitCents: this.localLimitCents,
      };
    } catch (error) {
      throw await this.payError(error, validated.amountCents);
    }
  }

  async quoteCover(input: QuoteCoverInput): Promise<GatewayCoverQuote> {
    const limitCents = validatePositiveCents(input.limitCents, "limitCents");
    try {
      const [quote, cert] = await Promise.all([
        this.ceiling.quoteCover(limitCents),
        this.ceiling.readCertificate(),
      ]);
      const pricingChipGates = await this.readGateCount(this.config.pricingChip);
      return {
        mode: this.mode,
        certId: quote.certId,
        limitCents: quote.limitCents,
        limitUsd: formatUsd(quote.limitCents),
        premiumCents: quote.premiumCents,
        premiumBase: quote.premiumBase.toString(),
        premiumUsd: formatUsd(quote.premiumCents),
        termDays: 7,
        riskFlags: riskFlagsForLimits(cert.limits),
        pricingChipGates,
      };
    } catch (error) {
      throw wrapChainError(error);
    }
  }

  async buyCover(input: BuyCoverInput): Promise<GatewayBuyCoverResult> {
    const limitCents = validatePositiveCents(input.limitCents, "limitCents");
    try {
      const [bought, cert] = await Promise.all([
        this.ceiling.buyCover(limitCents, {
          send: input.send === true,
          confirm: input.confirm,
          maxPremiumCents: input.maxPremiumCents,
        }),
        this.ceiling.readCertificate(),
      ]);
      const pricingChipGates = await this.readGateCount(this.config.pricingChip);
      return {
        mode: this.mode,
        onChain: true,
        simulated: true,
        sent: bought.sent,
        policyId: bought.policyId?.toString(),
        quote: {
          mode: this.mode,
          certId: bought.quote.certId,
          limitCents: bought.quote.limitCents,
          limitUsd: formatUsd(bought.quote.limitCents),
          premiumCents: bought.quote.premiumCents,
          premiumBase: bought.quote.premiumBase.toString(),
          premiumUsd: formatUsd(bought.quote.premiumCents),
          termDays: 7,
          riskFlags: riskFlagsForLimits(cert.limits),
          pricingChipGates,
        },
        maxPremiumCents: bought.maxPremiumCents,
        approvalNeeded: bought.approvalNeeded,
        dryRunHash: bought.dryRunHash,
        transactionHash: bought.transactionHash,
      };
    } catch (error) {
      throw wrapChainError(error);
    }
  }

  async demoAttack(): Promise<DemoAttackTranscript> {
    throw new GatewayError(
      400,
      "sandbox_only",
      "POST /v1/demo/attack is only available when CEILING_GATEWAY_MODE=sandbox.",
    );
  }

  close(): void {
    this.ceiling.close();
  }

  /** The chip said pay but the vault could not cover it: name both amounts instead of returning the bare revert. */
  private async payError(error: unknown, amountCents: number): Promise<GatewayError> {
    if (error instanceof Error && /USDT0 transfer failed/i.test(error.message)) {
      const balanceCents = await this.ceiling.status().then(status => status.balanceCents, () => null);
      if (balanceCents !== null && balanceCents < BigInt(amountCents)) {
        return new GatewayError(
          400,
          "insufficient_vault_balance",
          `vault balance ${formatUsd(balanceCents)} is below this ${formatUsd(amountCents)} payment`,
          { simulated: true, broadcast: false },
        );
      }
    }
    return wrapChainError(error);
  }

  private async readGateCount(circuitId: bigint): Promise<number | null> {
    const provider = new JsonRpcProvider(this.config.rpc, this.config.chainId, { staticNetwork: true, cacheTimeout: -1, batchMaxCount: 1 });
    try {
      const cpu = new Contract(this.config.processor, PROCESSOR_READ_ABI, provider);
      const hex = String(await cpu.getFunction("netlist").staticCall(circuitId));
      const bytes = getBytes(hex);
      return bytes.length % 7 === 0 ? bytes.length / 7 : null;
    } catch {
      return null;
    } finally {
      provider.destroy();
    }
  }
}

function wrapChainError(error: unknown): GatewayError {
  if (error instanceof GatewayError) return error;
  const raw = error instanceof Error ? error.message : "Chain gateway request failed";
  const message = scrubSecrets(raw);
  if (/require CEILING_FORK_SEND=1|require CEILING_MAINNET_SEND=1|confirm equal to the dry-run hash|Refusing to broadcast/i.test(message)) {
    return new GatewayError(403, "broadcast_guard", message);
  }
  if (/Premium exceeds maxPremiumCents|Invalid|must be/i.test(message)) {
    return new GatewayError(400, "bad_request", message);
  }
  return new GatewayError(502, "chain_error", message);
}

export type { PolicyLimits };
