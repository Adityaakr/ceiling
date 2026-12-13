import { readFileSync } from "node:fs";
import {
  Contract,
  JsonRpcProvider,
  Wallet,
  ZeroAddress,
  decodeBytes32String,
  encodeBytes32String,
  getAddress,
  isHexString,
  keccak256,
  toUtf8Bytes,
  type Interface,
  type Log,
  type TransactionReceipt,
} from "ethers";
import { contractAbi } from "./abi.js";
import {
  CENT_BASE,
  classifyPay,
  decodeChipAnswer,
  packPolicyInputs,
  policyInputBytes,
  type PayOutcome,
} from "./policy.js";

export { CENT_BASE, SATURATION_CENTS, classifyPay, packPolicyInputs } from "./policy.js";
export type { PayOutcome } from "./policy.js";

const PROCESSOR_ABI = [
  "function eval(uint256 id, bytes inputs) view returns (bytes)",
];
const TOKEN_ABI = [
  "function balanceOf(address) view returns (uint256)",
  "function allowance(address,address) view returns (uint256)",
  "function approve(address,uint256) returns (bool)",
];

/** Hardened CoverDesk.buy signature (selector 0xe83fd198) with on-chain maxPremium enforcement. */
export const BUY_COVER_SIGNATURE = "buy(address,bytes32,uint32,uint256)";

const OUTCOMES = ["Refused", "Paid", "Held", "Released"] as const;
export type Outcome = typeof OUTCOMES[number];

export interface CeilingConfig {
  rpc: string;
  chainId: number;
  token: string;
  processor: string;
  pricingChip: bigint;
  claimsChip: bigint;
  factory: string;
  registry: string;
  cover: string;
  pool: string;
  vault: string;
  certId: string;
  policyId?: bigint;
  /** MCP refuses to broadcast a payment above this many cents. Omitted means 0. */
  localLimitCents?: number;
}

export interface SendOptions {
  /** Broadcast the simulated transaction. Default is dry-run. */
  send?: boolean;
  /** Required for an X Layer mainnet send. Must equal the dry-run hash from the same action. */
  confirm?: string;
}

export interface BuyOptions extends SendOptions {
  /**
   * Highest premium, in cents, the caller will pay.
   * Enforced locally and passed on-chain to CoverDesk.buy(address,bytes32,uint32,uint256) in USDT0 base units.
   * Defaults to the quoted premium when omitted.
   */
  maxPremiumCents?: number;
}

export interface PayResult {
  simulated: true;
  sent: boolean;
  payId: bigint;
  outcome: PayOutcome;
  /** Packed policy inputs, saturated the way the vault packs them. */
  inputs: bigint;
  amountCents: number;
  amountBase: bigint;
  approved: boolean;
  payee: string;
  memo: string;
  dryRunHash: string;
  transactionHash?: string;
}

export interface CoverQuote {
  certId: string;
  limitCents: number;
  premiumCents: number;
  premiumBase: bigint;
}

export interface BuyResult {
  simulated: true;
  sent: boolean;
  policyId?: bigint;
  quote: CoverQuote;
  /** Maximum premium ceiling in cents passed on-chain to CoverDesk.buy. */
  maxPremiumCents?: number;
  approvalNeeded: boolean;
  dryRunHash: string;
  transactionHash?: string;
}

export interface PolicyLimits {
  capTx: number;
  capTxNew: number;
  capDay: number;
  capDayNew: number;
  holdAbove: number;
  hourStart: number;
  hourEnd: number;
}

export interface CertificateView {
  certId: string;
  valid: boolean;
  circuitId: bigint;
  netlistHash: string;
  vaultCodehash: string;
  jsonHash: string;
  limits: PolicyLimits;
}

export interface PaymentRecord {
  payId: bigint;
  payee: string;
  timestamp: bigint;
  outcome: Outcome;
  approved: boolean;
  amountBase: bigint;
  amountCents: bigint;
  refundedBase: bigint;
  memo: string;
}

export interface PolicyView {
  id: bigint;
  certId: string;
  limitCents: number;
  remainingCents: number;
  start: bigint;
  end: bigint;
  firstPayId: bigint;
}

export interface VaultStatus {
  chainId: number;
  blockNumber: number;
  timestamp: bigint;
  vault: string;
  agent: string;
  owner: string;
  token: string;
  balanceBase: bigint;
  balanceCents: bigint;
  spentCents: bigint;
  spentNewCents: bigint;
  storedDay: bigint;
  countersCurrent: boolean;
  paymentCount: bigint;
  circuitId: bigint;
  processor: string;
  pool: {
    address: string;
    totalAssetsBase: bigint;
    lockedBase: bigint;
    freeAssetsBase: bigint;
  };
  policies: PolicyView[];
}

interface SimulatedPay {
  payId: bigint;
  outcome: PayOutcome;
  inputs: bigint;
  amountBase: bigint;
  approved: boolean;
  payee: string;
  memo: string;
  dryRunHash: string;
  agent: string;
}

const ADDRESS_FIELDS = ["token", "processor", "factory", "registry", "cover", "pool", "vault"] as const;

/** Read a deployment file. Nothing is filled in: a missing field is an error. */
export function loadConfig(path: string): CeilingConfig {
  const parsed = JSON.parse(readFileSync(path, "utf8")) as unknown;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Config must be a JSON object");
  }
  const raw = parsed as Record<string, unknown>;
  for (const field of ["rpc", "chainId", "pricingChip", "claimsChip", "certId", ...ADDRESS_FIELDS]) {
    if (raw[field] === undefined || raw[field] === null || raw[field] === "") {
      throw new Error(`Missing config field: ${field}`);
    }
  }
  let rpc: URL;
  try {
    rpc = new URL(String(raw.rpc));
  } catch {
    throw new Error("Config rpc must be a URL");
  }
  if (rpc.protocol !== "http:" && rpc.protocol !== "https:") throw new Error("Config rpc must be an HTTP URL");
  const chainId = asInt(raw.chainId, "chainId");
  if (chainId < 1) throw new Error("Invalid config field: chainId");
  assertMainnetRpc(chainId, rpc.toString());
  const addresses = Object.fromEntries(ADDRESS_FIELDS.map(field => [field, asAddress(raw[field], field)]));
  const certId = asBytes32(raw.certId, "certId");
  const config: CeilingConfig = {
    rpc: rpc.toString(),
    chainId,
    token: addresses.token ?? "",
    processor: addresses.processor ?? "",
    pricingChip: asUint(raw.pricingChip, "pricingChip"),
    claimsChip: asUint(raw.claimsChip, "claimsChip"),
    factory: addresses.factory ?? "",
    registry: addresses.registry ?? "",
    cover: addresses.cover ?? "",
    pool: addresses.pool ?? "",
    vault: addresses.vault ?? "",
    certId,
  };
  if (raw.policyId !== undefined && raw.policyId !== null && raw.policyId !== "") {
    config.policyId = asUint(raw.policyId, "policyId");
  }
  if (raw.localLimitCents !== undefined && raw.localLimitCents !== null && raw.localLimitCents !== "") {
    const limit = asInt(raw.localLimitCents, "localLimitCents");
    if (limit < 0) throw new Error("Invalid config field: localLimitCents");
    config.localLimitCents = limit;
  }
  return config;
}

/** Address of CEILING_AGENT_KEY. The key itself is never returned. */
export function agentAddress(): string {
  return agentWallet().address;
}

export function toJson(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value, (_key, item) => typeof item === "bigint" ? item.toString() : item));
}

/**
 * Chain 196 is mainnet unless the RPC is loopback HTTP for an Anvil fork.
 * Any other chain 196 URL must be https. Other chain ids are unchanged.
 */
export function assertMainnetRpc(chainId: number, rpc: string): void {
  if (chainId !== 196) return;
  const url = new URL(rpc);
  if (url.protocol === "http:" && url.hostname === "127.0.0.1") return;
  if (url.protocol !== "https:") {
    throw new Error("Mainnet RPC must use https. Loopback http is only for an Anvil fork.");
  }
}

/** Slippage check enforced locally before passing maxPremium on-chain to CoverDesk.buy. */
export function assertPremiumAtMost(premiumCents: number, maxPremiumCents: number | undefined): void {
  if (maxPremiumCents === undefined) return;
  if (!Number.isSafeInteger(maxPremiumCents) || maxPremiumCents < 0) {
    throw new RangeError("maxPremiumCents must be a whole number of cents");
  }
  if (premiumCents > maxPremiumCents) throw new Error("Premium exceeds maxPremiumCents");
}

/**
 * A pinned loopback Anvil fork may receive a broadcast when CEILING_FORK_SEND=1.
 * Chain 196 on any other RPC is mainnet and also needs CEILING_MAINNET_SEND=1
 * and confirm equal to the dry-run hash. Every other chain is refused.
 */
export async function isPinnedAnvilFork(provider: JsonRpcProvider, rpc: string): Promise<boolean> {
  const url = new URL(rpc);
  if (url.protocol !== "http:" || url.hostname !== "127.0.0.1") return false;
  try {
    const info = await provider.send("anvil_nodeInfo", []) as { forkConfig?: { forkBlockNumber?: unknown } };
    const block = Number(info?.forkConfig?.forkBlockNumber);
    return Number.isSafeInteger(block) && block > 0;
  } catch {
    return false;
  }
}

export function assertMayBroadcast(options: {
  chainId: bigint;
  fork: boolean;
  send: boolean;
  confirm?: string;
  dryRunHash: string;
}): void {
  if (!options.send) return;
  if (options.chainId === 196n && !options.fork) {
    if (process.env.CEILING_MAINNET_SEND !== "1") {
      throw new Error("Mainnet sends require CEILING_MAINNET_SEND=1, send: true, and confirm set to the dry-run hash");
    }
    if (!options.confirm || options.confirm.toLowerCase() !== options.dryRunHash.toLowerCase()) {
      throw new Error("Mainnet sends require confirm equal to the dry-run hash");
    }
    return;
  }
  if (!options.fork) throw new Error("Refusing to broadcast: RPC is not a pinned loopback Anvil fork");
  if (process.env.CEILING_FORK_SEND !== "1") throw new Error("Fork sends require CEILING_FORK_SEND=1");
}

export class Vault {
  constructor(private readonly ceiling: Ceiling) {}

  /** Simulate vault.pay. Broadcasts only when send is set and the chain guard allows it. */
  pay(payee: string, amountCents: number, memo = "", options?: SendOptions): Promise<PayResult> {
    return this.ceiling.pay(payee, amountCents, memo, options);
  }
}

export class Ceiling {
  readonly vault: Vault;
  private readonly vaultContract: Contract;
  private readonly registryContract: Contract;
  private readonly coverContract: Contract;
  private readonly poolContract: Contract;
  private readonly tokenContract: Contract;
  private readonly chainId: bigint;

  private constructor(
    readonly config: CeilingConfig,
    private readonly provider: JsonRpcProvider,
  ) {
    this.vault = new Vault(this);
    this.chainId = BigInt(config.chainId);
    this.vaultContract = new Contract(config.vault, contractAbi("CeilingVault"), provider);
    this.registryContract = new Contract(config.registry, contractAbi("CertificateRegistry"), provider);
    this.coverContract = new Contract(config.cover, contractAbi("CoverDesk"), provider);
    this.poolContract = new Contract(config.pool, contractAbi("CoverPool"), provider);
    this.tokenContract = new Contract(config.token, TOKEN_ABI, provider);
  }

  static async connect(config: CeilingConfig): Promise<Ceiling> {
    assertMainnetRpc(config.chainId, config.rpc);
    const provider = new JsonRpcProvider(config.rpc, config.chainId, { staticNetwork: true, cacheTimeout: -1, batchMaxCount: 1 });
    try {
      const network = await provider.getNetwork();
      if (network.chainId !== BigInt(config.chainId)) {
        throw new Error(`Config chainId ${config.chainId} does not match the RPC (${network.chainId})`);
      }
      const ceiling = new Ceiling(config, provider);
      const code = await provider.getCode(config.vault);
      if (code === "0x") throw new Error("Vault has no code at the configured address");
      const [token, pricingChip] = await Promise.all([
        ceiling.vaultContract.getFunction("token").staticCall(),
        ceiling.coverContract.getFunction("pricingChip").staticCall(),
      ]);
      if (getAddress(String(token)) !== config.token) throw new Error("Config token does not match the vault");
      if (BigInt(pricingChip) !== config.pricingChip) {
        throw new Error("Config pricing chip does not match the cover desk");
      }
      return ceiling;
    } catch (error) {
      provider.destroy();
      throw error;
    }
  }

  close(): void {
    this.provider.destroy();
  }

  async status(): Promise<VaultStatus> {
    const block = await this.block();
    const vault = this.vaultContract;
    const [agent, owner, spent, spentNew, storedDay, paymentCount, circuitId, processor, balance, total, locked, free, policyCount] = await Promise.all([
      call<string>(vault, "agent", [], block.number),
      call<string>(vault, "owner", [], block.number),
      call<bigint>(vault, "spent", [], block.number),
      call<bigint>(vault, "spentNew", [], block.number),
      call<bigint>(vault, "day", [], block.number),
      call<bigint>(vault, "paymentCount", [], block.number),
      call<bigint>(vault, "circuitId", [], block.number),
      call<string>(vault, "processor", [], block.number),
      call<bigint>(this.tokenContract, "balanceOf", [this.config.vault], block.number),
      call<bigint>(this.poolContract, "totalAssets", [], block.number),
      call<bigint>(this.poolContract, "locked", [], block.number),
      call<bigint>(this.poolContract, "freeAssets", [], block.number),
      call<bigint>(this.coverContract, "policyCount", [], block.number),
    ]);
    const currentDay = block.timestamp / 86_400n;
    return {
      chainId: this.config.chainId,
      blockNumber: block.number,
      timestamp: block.timestamp,
      vault: this.config.vault,
      agent: getAddress(agent),
      owner: getAddress(owner),
      token: this.config.token,
      balanceBase: balance,
      balanceCents: balance / CENT_BASE,
      spentCents: spent,
      spentNewCents: spentNew,
      storedDay,
      countersCurrent: storedDay === currentDay,
      paymentCount,
      circuitId,
      processor: getAddress(processor),
      pool: {
        address: this.config.pool,
        totalAssetsBase: total,
        lockedBase: locked,
        freeAssetsBase: free,
      },
      policies: await this.policiesForVault(policyCount, block.number),
    };
  }

  async quoteCover(limitCents: number): Promise<CoverQuote> {
    assertCents(limitCents, "Cover limit");
    if (limitCents > 0xffffffff) throw new RangeError("Cover limit does not fit in uint32");
    const block = await this.block();
    let premium: bigint;
    try {
      premium = await call<bigint>(this.coverContract, "quote", [this.config.certId, limitCents], block.number);
    } catch (error) {
      throw new Error(revertReason(error));
    }
    if (!Number.isSafeInteger(Number(premium))) throw new Error("Premium does not fit in a safe integer");
    return {
      certId: this.config.certId,
      limitCents,
      premiumCents: Number(premium),
      premiumBase: premium * CENT_BASE,
    };
  }

  async buyCover(limitCents: number, options?: BuyOptions): Promise<BuyResult> {
    const quote = await this.quoteCover(limitCents);
    assertPremiumAtMost(quote.premiumCents, options?.maxPremiumCents);
    const maxPremiumBase = options?.maxPremiumCents !== undefined
      ? BigInt(options.maxPremiumCents) * CENT_BASE
      : quote.premiumBase;
    const block = await this.block();
    const agent = getAddress(String(await call(this.vaultContract, "agent", [], block.number)));
    const [balance, allowance, free] = await Promise.all([
      call<bigint>(this.tokenContract, "balanceOf", [agent], block.number),
      call<bigint>(this.tokenContract, "allowance", [agent, this.config.cover], block.number),
      call<bigint>(this.poolContract, "freeAssets", [], block.number),
    ]);
    const approvalNeeded = allowance < quote.premiumBase;
    const reserveBase = BigInt(limitCents) * CENT_BASE;
    if (reserveBase > free) {
      throw new Error(`Insufficient capital: cover of ${limitCents} cents exceeds the pool's free capital`);
    }
    let policyId: bigint | undefined;
    try {
      policyId = BigInt(await this.coverContract.getFunction(BUY_COVER_SIGNATURE).staticCall(
        this.config.vault, this.config.certId, limitCents, maxPremiumBase, { from: agent, blockTag: block.number },
      ));
    } catch (error) {
      const reason = revertReason(error);
      const transferFailed = reason.includes("USDT0 transfer failed");
      if (!(transferFailed && approvalNeeded && balance >= quote.premiumBase && free >= reserveBase)) {
        if (transferFailed && balance < quote.premiumBase) {
          throw new Error("Agent USDT0 balance does not cover the premium");
        }
        throw new Error(reason);
      }
    }
    const dryRunHash = actionHash([
      "ceiling-buy/1", this.chainId, this.config.cover, this.config.vault,
      this.config.certId, limitCents, quote.premiumCents, options?.maxPremiumCents ?? "",
    ]);
    const held = { maxPremiumCents: options?.maxPremiumCents };
    if (!options?.send) {
      return { simulated: true, sent: false, policyId, quote, approvalNeeded, dryRunHash, ...held };
    }
    const signer = agentWallet().connect(this.provider);
    await this.guardSend(options, dryRunHash);
    if (getAddress(signer.address) !== agent) throw new Error("CEILING_AGENT_KEY does not match the vault agent");
    if (approvalNeeded) {
      const approved = await this.tokenContract.connect(signer).getFunction("approve")
        .staticCall(this.config.cover, quote.premiumBase);
      if (approved !== true) throw new Error("USDT0 approval would not succeed");
      const approval = await this.tokenContract.connect(signer).getFunction("approve")
        .send(this.config.cover, quote.premiumBase);
      const approvalReceipt = await approval.wait();
      if (!approvalReceipt || approvalReceipt.status !== 1) throw new Error("USDT0 approval failed");
    }
    const buy = await this.coverContract.connect(signer).getFunction(BUY_COVER_SIGNATURE)
      .send(this.config.vault, this.config.certId, limitCents, maxPremiumBase);
    const receipt = await buy.wait();
    if (!receipt || receipt.status !== 1) throw new Error("Cover purchase failed");
    const bought = this.findEvent(receipt, this.coverContract, "Bought");
    const boughtId = BigInt(bought.args.policyId);
    if (policyId !== undefined && boughtId !== policyId) {
      throw new Error("Bought policy id did not match the simulation");
    }
    return {
      simulated: true,
      sent: true,
      policyId: boughtId,
      quote,
      approvalNeeded,
      dryRunHash,
      transactionHash: receipt.hash,
      ...held,
    };
  }

  async readCertificate(certId = this.config.certId): Promise<CertificateView> {
    const id = asBytes32(certId, "certId");
    const block = await this.block();
    const [cert, valid] = await Promise.all([
      call<Record<string, unknown>>(this.registryContract, "get", [id], block.number),
      call<boolean>(this.registryContract, "isValid", [id], block.number),
    ]);
    const limits = (cert.limits ?? []) as Record<string, unknown> & unknown[];
    const num = (name: string, index: number) => Number(limits[name] ?? limits[index]);
    return {
      certId: id,
      valid: Boolean(valid),
      circuitId: BigInt(cert.circuitId as bigint),
      netlistHash: String(cert.netlistHash),
      vaultCodehash: String(cert.vaultCodehash),
      jsonHash: String(cert.jsonHash),
      limits: {
        capTx: num("capTx", 0),
        capTxNew: num("capTxNew", 1),
        capDay: num("capDay", 2),
        capDayNew: num("capDayNew", 3),
        holdAbove: num("holdAbove", 4),
        hourStart: num("hourStart", 5),
        hourEnd: num("hourEnd", 6),
      },
    };
  }

  async listPayments(): Promise<PaymentRecord[]> {
    const block = await this.block();
    const count = Number(await call<bigint>(this.vaultContract, "paymentCount", [], block.number));
    if (!Number.isSafeInteger(count) || count < 0) throw new Error("Payment count is too large");
    const records: PaymentRecord[] = [];
    for (let start = 1; start <= count; start += 20) {
      const batch = [];
      for (let payId = start; payId < start + 20 && payId <= count; payId++) {
        batch.push(this.readPayment(payId, block.number));
      }
      records.push(...await Promise.all(batch));
    }
    return records;
  }

  async pay(payee: string, amountCents: number, memo = "", options?: SendOptions): Promise<PayResult> {
    assertCents(amountCents, "Amount");
    const payeeAddress = getAddress(payee);
    if (payeeAddress === ZeroAddress) throw new Error("Payee is the zero address");
    const simulated = await this.simulatePay(payeeAddress, amountCents, memo);
    if (simulated.outcome === "Paid" && amountCents >= 65_535) {
      throw new Error("Refusing to report a saturated amount as paid");
    }
    if (!options?.send) return { ...publicPay(simulated), sent: false };
    const signer = agentWallet().connect(this.provider);
    await this.guardSend(options, simulated.dryRunHash);
    if (getAddress(signer.address) !== simulated.agent) {
      throw new Error("CEILING_AGENT_KEY does not match the vault agent");
    }
    const sent = await this.vaultContract.connect(signer).getFunction("pay")
      .send(payeeAddress, simulated.amountBase, simulated.memo);
    const receipt = await sent.wait();
    if (!receipt || receipt.status !== 1) throw new Error("Payment transaction failed");
    const recorded = this.paymentFromLog(this.findEvent(receipt, this.vaultContract, "Payment"));
    if (recorded.outcome !== simulated.outcome || recorded.inputs !== simulated.inputs || recorded.payId !== simulated.payId) {
      throw new Error("Vault outcome did not match the simulation");
    }
    if (recorded.outcome === "Paid" && amountCents >= 65_535) {
      throw new Error("Vault paid a saturated amount");
    }
    return { ...publicPay(simulated), sent: true, payId: recorded.payId, transactionHash: receipt.hash };
  }

  private async simulatePay(payee: string, amountCents: number, memo: string): Promise<SimulatedPay> {
    const block = await this.block();
    const hour = Number((block.timestamp / 3_600n) % 24n);
    const currentDay = block.timestamp / 86_400n;
    const [agent, processor, circuitId, storedDay, storedSpent, storedNew, approved] = await Promise.all([
      call<string>(this.vaultContract, "agent", [], block.number),
      call<string>(this.vaultContract, "processor", [], block.number),
      call<bigint>(this.vaultContract, "circuitId", [], block.number),
      call<bigint>(this.vaultContract, "day", [], block.number),
      call<bigint>(this.vaultContract, "spent", [], block.number),
      call<bigint>(this.vaultContract, "spentNew", [], block.number),
      call<boolean>(this.vaultContract, "allowed", [payee], block.number),
    ]);
    const spent = storedDay === currentDay ? storedSpent : 0n;
    const spentNew = storedDay === currentDay ? storedNew : 0n;
    const inputs = packPolicyInputs(amountCents, spent, spentNew, approved, hour);
    const cpu = new Contract(processor, PROCESSOR_ABI, this.provider);
    let answer: number;
    try {
      const output = await cpu.getFunction("eval").staticCall(circuitId, policyInputBytes(inputs), { blockTag: block.number });
      answer = decodeChipAnswer(String(output));
    } catch (error) {
      throw new Error(revertReason(error));
    }
    const outcome = classifyPay(answer, amountCents);
    const amountBase = BigInt(amountCents) * CENT_BASE;
    const memoBytes = encodeMemo(memo);
    const agentAddress = getAddress(agent);
    let payId: bigint;
    try {
      payId = BigInt(await this.vaultContract.getFunction("pay").staticCall(
        payee, amountBase, memoBytes, { from: agentAddress, blockTag: block.number },
      ));
    } catch (error) {
      throw new Error(revertReason(error));
    }
    const traced = await this.tracePayment(agentAddress, payee, amountBase, memoBytes, block.number);
    if (traced && (traced.outcome !== outcome || traced.inputs !== inputs || traced.payId !== payId)) {
      throw new Error(`Vault trace ${traced.outcome} did not match the local simulation ${outcome}`);
    }
    return {
      payId,
      outcome,
      inputs,
      amountBase,
      approved,
      payee,
      memo: memoBytes,
      agent: agentAddress,
      dryRunHash: actionHash([
        "ceiling-pay/1", this.chainId, this.config.vault, payee, amountCents, memoBytes, outcome, inputs,
      ]),
    };
  }

  private async tracePayment(
    agent: string,
    payee: string,
    amountBase: bigint,
    memo: string,
    blockNumber: number,
  ): Promise<{ outcome: PayOutcome; inputs: bigint; payId: bigint } | undefined> {
    const data = this.vaultContract.interface.encodeFunctionData("pay", [payee, amountBase, memo]);
    let trace: CallTrace;
    try {
      trace = await this.provider.send("debug_traceCall", [
        { from: agent, to: this.config.vault, data },
        `0x${blockNumber.toString(16)}`,
        { tracer: "callTracer", tracerConfig: { withLog: true } },
      ]) as CallTrace;
    } catch {
      return undefined;
    }
    const logs = collectLogs(trace);
    if (logs.length === 0) return undefined;
    const parsed = logs.flatMap(log => {
      try {
        return [this.vaultContract.interface.parseLog({ topics: log.topics, data: log.data })];
      } catch {
        return [];
      }
    }).find(event => event?.name === "Payment");
    if (!parsed) throw new Error("Simulation trace had no Payment event");
    return this.paymentFromParsed(parsed);
  }

  private paymentFromLog(parsed: NonNullable<ReturnType<Interface["parseLog"]>>) {
    return this.paymentFromParsed(parsed);
  }

  private paymentFromParsed(parsed: NonNullable<ReturnType<Interface["parseLog"]>>) {
    const outcome = outcomeName(Number(parsed.args.outcome));
    if (outcome === "Released") throw new Error("pay recorded Released");
    return { outcome, inputs: BigInt(parsed.args.inputs), payId: BigInt(parsed.args.payId) };
  }

  private findEvent(receipt: TransactionReceipt, contract: Contract, name: string) {
    for (const log of receipt.logs) {
      let parsed: ReturnType<Interface["parseLog"]>;
      try {
        parsed = contract.interface.parseLog(log as Log);
      } catch {
        continue;
      }
      if (parsed?.name === name) return parsed;
    }
    throw new Error(`Transaction did not emit ${name}`);
  }

  private async readPayment(payId: number, blockNumber: number): Promise<PaymentRecord> {
    const result = await call<Record<string, unknown> & unknown[]>(this.vaultContract, "payment", [payId], blockNumber);
    const amountBase = BigInt((result.amount ?? result[4]) as bigint);
    const memo = String(result.memo ?? result[6]);
    return {
      payId: BigInt(payId),
      payee: getAddress(String(result.payee ?? result[0])),
      timestamp: BigInt((result.timestamp ?? result[1]) as bigint),
      outcome: outcomeName(Number(result.outcome ?? result[2])),
      approved: Boolean(result.approved ?? result[3]),
      amountBase,
      amountCents: amountBase / CENT_BASE,
      refundedBase: BigInt((result.refunded ?? result[5]) as bigint),
      memo: decodeMemo(memo),
    };
  }

  private async policiesForVault(policyCount: bigint, blockNumber: number): Promise<PolicyView[]> {
    const count = Number(policyCount);
    if (!Number.isSafeInteger(count) || count < 0) throw new Error("Policy count is too large");
    const found: PolicyView[] = [];
    for (let id = 1; id <= count; id++) {
      const policy = await call<Record<string, unknown> & unknown[]>(this.coverContract, "policy", [id], blockNumber);
      const vault = getAddress(String(policy.vault ?? policy[0]));
      if (vault !== this.config.vault) continue;
      found.push({
        id: BigInt(id),
        certId: String(policy.certId ?? policy[1]),
        limitCents: Number(policy.limit ?? policy[4]),
        remainingCents: Number(policy.remaining ?? policy[5]),
        start: BigInt((policy.start ?? policy[2]) as bigint),
        end: BigInt((policy.end ?? policy[3]) as bigint),
        firstPayId: BigInt((policy.firstPayId ?? policy[6]) as bigint),
      });
    }
    if (this.config.policyId !== undefined && !found.some(policy => policy.id === this.config.policyId)) {
      throw new Error("Configured policyId is not a policy on this vault");
    }
    return found;
  }

  private async guardSend(options: SendOptions, dryRunHash: string): Promise<void> {
    const fork = await isPinnedAnvilFork(this.provider, this.config.rpc);
    assertMayBroadcast({
      chainId: this.chainId,
      fork,
      send: true,
      confirm: options.confirm,
      dryRunHash,
    });
  }

  private async block(): Promise<{ number: number; timestamp: bigint }> {
    const number = await this.provider.getBlockNumber();
    const block = await this.provider.getBlock(number);
    if (!block) throw new Error("Missing block");
    return { number, timestamp: BigInt(block.timestamp) };
  }
}

function publicPay(simulated: SimulatedPay): Omit<PayResult, "sent" | "transactionHash"> {
  return {
    simulated: true,
    payId: simulated.payId,
    outcome: simulated.outcome,
    inputs: simulated.inputs,
    amountCents: Number(simulated.amountBase / CENT_BASE),
    amountBase: simulated.amountBase,
    approved: simulated.approved,
    payee: simulated.payee,
    memo: decodeMemo(simulated.memo),
    dryRunHash: simulated.dryRunHash,
  };
}

async function call<T>(contract: Contract, method: string, args: unknown[], blockNumber: number): Promise<T> {
  return await contract.getFunction(method).staticCall(...args, { blockTag: blockNumber }) as T;
}

function outcomeName(value: number): Outcome {
  const name = OUTCOMES[value];
  if (!name) throw new Error(`Unknown payment outcome ${value}`);
  return name;
}

function encodeMemo(memo: string): string {
  if (memo.startsWith("0x")) {
    if (!isHexString(memo, 32)) throw new Error("Hex memo must be 32 bytes");
    return memo.toLowerCase();
  }
  return encodeBytes32String(memo);
}

function decodeMemo(memo: string): string {
  try {
    return decodeBytes32String(memo);
  } catch {
    return memo;
  }
}

function actionHash(parts: readonly (string | number | bigint)[]): string {
  return keccak256(toUtf8Bytes(parts.map(part => String(part)).join("\n")));
}

function agentWallet(): Wallet {
  const key = process.env.CEILING_AGENT_KEY;
  if (typeof key !== "string" || key.length === 0) throw new Error("Set CEILING_AGENT_KEY in the environment");
  try {
    return new Wallet(key);
  } catch {
    throw new Error("CEILING_AGENT_KEY is not a valid private key");
  }
}

function revertReason(error: unknown): string {
  if (!error || typeof error !== "object") return "Contract call failed";
  const value = error as { reason?: unknown; shortMessage?: unknown; revert?: { args?: unknown[] } };
  if (typeof value.reason === "string" && value.reason.length > 0) return value.reason;
  const arg = value.revert?.args?.[0];
  if (typeof arg === "string" && arg.length > 0) return arg;
  if (typeof value.shortMessage === "string" && value.shortMessage.length > 0) {
    return value.shortMessage.split("\n")[0] ?? "Contract call failed";
  }
  return "Contract call failed";
}

function assertCents(value: number, label: string): void {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new RangeError(`${label} must be a positive whole number of cents`);
  }
}

function asInt(value: unknown, field: string): number {
  const parsed = typeof value === "number" ? value : typeof value === "string" && /^[0-9]+$/.test(value) ? Number(value) : NaN;
  if (!Number.isSafeInteger(parsed)) throw new Error(`Invalid config field: ${field}`);
  return parsed;
}

function asUint(value: unknown, field: string): bigint {
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value) || value < 0) throw new Error(`Invalid config field: ${field}`);
    return BigInt(value);
  }
  if (typeof value === "string" && /^[0-9]+$/.test(value)) return BigInt(value);
  throw new Error(`Invalid config field: ${field}`);
}

function asAddress(value: unknown, field: string): string {
  try {
    return getAddress(String(value));
  } catch {
    throw new Error(`Invalid config field: ${field}`);
  }
}

function asBytes32(value: unknown, field: string): string {
  const text = String(value);
  if (!isHexString(text, 32)) throw new Error(`Invalid config field: ${field}`);
  return text.toLowerCase();
}

interface TraceLog {
  topics?: string[];
  data?: string;
}

interface CallTrace {
  logs?: TraceLog[];
  calls?: CallTrace[];
}

function collectLogs(trace: CallTrace): { topics: string[]; data: string }[] {
  const logs: { topics: string[]; data: string }[] = [];
  for (const log of trace.logs ?? []) {
    if (Array.isArray(log.topics) && typeof log.data === "string") logs.push({ topics: log.topics, data: log.data });
  }
  for (const call of trace.calls ?? []) logs.push(...collectLogs(call));
  return logs;
}
