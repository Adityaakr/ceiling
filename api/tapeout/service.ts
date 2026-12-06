import {randomBytes} from "node:crypto";
import {AbiCoder, getAddress, getBytes, isHexString, keccak256} from "ethers";
import {compilePolicy, decode, policyParams, type Policy} from "../../chips/index.js";
import type {Job, JournalStore} from "./journal.js";
import {exactAccept, type Settlement} from "./payment.js";

const coder = AbiCoder.defaultAbiCoder();

export const templates = {
  "api-buyer": {
    capTx: 1500, capTxNew: 500, capDay: 2000, capDayNew: 500,
    holdAbove: 1000, hourStart: 0, hourEnd: 24,
  },
  "social-tipper": {
    capTx: 1000, capTxNew: 1000, capDay: 1000, capDayNew: 1000,
    holdAbove: 500, hourStart: 0, hourEnd: 24,
  },
  "shopper": {
    capTx: 10000, capTxNew: 5000, capDay: 10000, capDayNew: 5000,
    holdAbove: 10000, hourStart: 0, hourEnd: 24,
  },
} as const;

export type TemplateId = keyof typeof templates;

export class TapeoutError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

export interface TapeoutRequest {
  owner?: string;
  template?: string;
  limits?: Partial<Policy>;
  netlist?: string;
  nIn?: number;
  nOut?: number;
  payment?: {kind?: string; txHash?: string; payload?: unknown};
  send?: boolean;
  confirm?: string;
  register?: boolean;
  failAfter?: string;
}

export interface CertificateResult {
  certId: string;
  certificateJson: string;
  signature: string;
  registerTx?: string;
  valid?: boolean;
}

export interface TapeoutChain {
  tapeoutFeeWei(): Promise<bigint>;
  prepare(gates: number): Promise<bigint>;
  usdt0(txHash: string, owner: string, amount: bigint): Promise<Settlement>;
  exact(payload: unknown, owner: string, amount: bigint): Promise<Settlement>;
  tapeout(netlist: Uint8Array, note: (tx: string) => Promise<void>): Promise<{
    circuitId: bigint; tx: string; spentWei: bigint;
  }>;
  transfer(circuitId: bigint, to: string): Promise<string>;
  certify(circuitId: bigint, netlist: Uint8Array, params: Policy, submit: boolean): Promise<CertificateResult>;
  refund(to: string, amount: bigint): Promise<string>;
}

export interface TapeoutDeps {
  chainId: bigint;
  localFork: boolean;
  forkSend: boolean;
  mainnetSend: boolean;
  operator: string;
  prover: string;
  processor: string;
  registry: string;
  vaultCodehash: string;
  usdt: string;
  fee: bigint;
  maxGates: number;
  ownerDailyLimit: number;
  dailySpendCapWei: bigint;
  testHooks: boolean;
  now: () => Date;
  log: (event: Record<string, unknown>) => void;
  redact: (text: string) => string;
  journal: JournalStore;
  chain: TapeoutChain;
}

interface Built {
  owner: string;
  netlist: Uint8Array;
  hash: string;
  params: Policy;
  gates: number;
  register: boolean;
}

const locks = new Map<string, Promise<void>>();

async function withLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const previous = locks.get(key) ?? Promise.resolve();
  let release = () => {};
  const gate = new Promise<void>(resolve => {
    release = resolve;
  });
  const tail = previous.then(() => gate);
  locks.set(key, tail);
  await previous;
  try {
    return await fn();
  } finally {
    release();
    if (locks.get(key) === tail) locks.delete(key);
  }
}

export function actionHash(input: {
  chainId: bigint; processor: string; registry: string; owner: string;
  netlistHash: string; fee: bigint; vaultCodehash: string;
}): string {
  return keccak256(coder.encode(
    ["uint256", "address", "address", "address", "bytes32", "uint256", "bytes32"],
    [input.chainId, input.processor, input.registry, input.owner, input.netlistHash, input.fee, input.vaultCodehash],
  ));
}

export function sendsAuthorized(deps: TapeoutDeps, request: TapeoutRequest, dryRunHash?: string): boolean {
  if (request.send !== true || deps.chainId !== 196n) return false;
  if (deps.localFork) return deps.forkSend;
  return deps.mainnetSend && !!dryRunHash && request.confirm?.toLowerCase() === dryRunHash.toLowerCase();
}

function assertCanSend(deps: TapeoutDeps, request: TapeoutRequest, dryRunHash: string) {
  if (request.send !== true) throw new TapeoutError("Dry run. Pass --send to tape out.", 403);
  if (deps.chainId !== 196n) throw new TapeoutError("Expected X Layer chain ID 196", 400);
  if (deps.localFork) {
    if (!deps.forkSend) {
      throw new TapeoutError("Fork sends require CEILING_FORK_SEND=1 on a pinned loopback Anvil fork", 403);
    }
    return;
  }
  if (!deps.mainnetSend || request.confirm?.toLowerCase() !== dryRunHash.toLowerCase()) {
    throw new TapeoutError(
      "Refusing to send on X Layer mainnet. Set CEILING_MAINNET_SEND=1, pass --send, and --confirm the dry-run hash.",
      403,
    );
  }
}

function paymentKey(payment: TapeoutRequest["payment"]): string {
  if (payment?.kind === "usdt0") {
    if (typeof payment.txHash !== "string" || !isHexString(payment.txHash, 32)) {
      throw new TapeoutError("Expected the USDT0 transfer transaction hash", 400);
    }
    return `usdt0:${payment.txHash.toLowerCase()}`;
  }
  if (payment?.kind === "x402" || payment?.kind === "exact") {
    const nonce = authorizationNonce(payment.payload);
    return `x402:${nonce.toLowerCase()}`;
  }
  throw new TapeoutError("Expected a USDT0 transfer or an x402 exact payment", 400);
}

function authorizationNonce(payload: unknown): string {
  const body = payload && typeof payload === "object" ? payload as Record<string, unknown> : {};
  const inner = body.payload && typeof body.payload === "object" ? body.payload as Record<string, unknown> : body;
  const authorization = inner.authorization && typeof inner.authorization === "object"
    ? inner.authorization as Record<string, unknown> : inner;
  const nonce = authorization.nonce;
  if (typeof nonce !== "string" || !isHexString(nonce, 32)) {
    throw new TapeoutError("x402 exact payment needs a 32-byte authorization nonce", 400);
  }
  return nonce;
}

function build(request: TapeoutRequest, maxGates: number): Built {
  if (request.netlist && request.template) {
    throw new TapeoutError("Pass a netlist or a template id, not both", 400);
  }
  if (request.nIn !== undefined && request.nIn !== 54) throw new TapeoutError("nIn must be 54", 400);
  if (request.nOut !== undefined && request.nOut !== 2) throw new TapeoutError("nOut must be 2", 400);
  let params: Policy;
  let netlist: Uint8Array;
  if (typeof request.netlist === "string") {
    if (!request.limits) throw new TapeoutError("A raw netlist needs the policy limits", 400);
    params = checkedParams(request.limits);
    netlist = parseNetlist(request.netlist);
  } else if (request.template) {
    if (!Object.hasOwn(templates, request.template)) {
      throw new TapeoutError("Unknown template. Use api-buyer, social-tipper, or shopper", 400);
    }
    params = checkedParams({...templates[request.template as TemplateId], ...request.limits});
    netlist = compilePolicy(params).netlist;
  } else {
    throw new TapeoutError("Pass a netlist or a template id", 400);
  }
  assertNandPolicy(netlist, maxGates);
  let owner: string;
  try {
    owner = getAddress(request.owner ?? "");
  } catch {
    throw new TapeoutError("Expected an owner address", 400);
  }
  return {
    owner, netlist, hash: keccak256(netlist), params, gates: netlist.length / 7,
    register: request.register !== false,
  };
}

function checkedParams(value: Partial<Policy>): Policy {
  try {
    return policyParams(value as Policy);
  } catch (error) {
    throw new TapeoutError(error instanceof Error ? error.message : "Invalid policy limits", 400);
  }
}

function parseNetlist(hex: string): Uint8Array {
  if (!isHexString(hex) || hex.length < 4) throw new TapeoutError("Expected a hex netlist", 400);
  return getBytes(hex);
}

function assertNandPolicy(netlist: Uint8Array, maxGates: number) {
  if (netlist.length === 0 || netlist.length % 7 !== 0) {
    throw new TapeoutError("Netlist must be NAND records of 7 bytes", 400);
  }
  for (let i = 0; i < netlist.length; i += 7) {
    if (netlist[i] !== 0) throw new TapeoutError("nState must be 0. Only NAND netlists are accepted", 400);
  }
  try {
    decode({nIn: 54, nOut: 2, netlist});
  } catch {
    throw new TapeoutError("nIn must be 54 and nOut must be 2", 400);
  }
  const gates = netlist.length / 7;
  if (gates > maxGates) throw new TapeoutError(`Netlist has ${gates} gates; the cap is ${maxGates}`, 400);
}

function sameRequest(job: Job, built: Built) {
  return job.owner === built.owner && job.netlistHash === built.hash &&
    job.params.capTx === built.params.capTx && job.params.capTxNew === built.params.capTxNew &&
    job.params.capDay === built.params.capDay && job.params.capDayNew === built.params.capDayNew &&
    job.params.holdAbove === built.params.holdAbove && job.params.hourStart === built.params.hourStart &&
    job.params.hourEnd === built.params.hourEnd;
}

function terminal(status: Job["status"]) {
  return status === "registered" || status === "signed" || status === "refunded" || status === "failed";
}

export function viewJob(job: Job): Record<string, unknown> {
  let certificate: unknown;
  if (job.certificateJson) {
    try {
      certificate = JSON.parse(job.certificateJson) as unknown;
    } catch {
      certificate = undefined;
    }
  }
  return {
    id: job.id, status: job.status, owner: job.owner, payer: job.payer,
    netlistHash: job.netlistHash, gates: job.gates, nIn: 54, nOut: 2, nState: 0,
    fee: job.fee, decimals: 6, scheme: job.scheme, paymentTx: job.paymentTx,
    tapeoutTx: job.tapeoutTx, circuitId: job.circuitId, transferTx: job.transferTx,
    certId: job.certId, signature: job.signature, registerTx: job.registerTx, valid: job.valid,
    refundTx: job.refundTx, error: job.error, certificateJson: job.certificateJson, certificate,
  };
}

export function createTapeoutService(deps: TapeoutDeps) {
  const fee = deps.fee.toString();

  async function jobFor(key: string) {
    const data = await deps.journal.read();
    const id = data.byKey[key];
    return id ? data.jobs[id] : undefined;
  }

  async function quote(built: Built, dryRun: string, tapeoutFeeWei: bigint) {
    return {
      httpStatus: 402,
      body: {
        status: "quoted",
        scheme: "exact",
        network: "eip155:196",
        asset: deps.usdt,
        payTo: deps.operator,
        fee,
        decimals: 6,
        tapeoutFeeWei: tapeoutFeeWei.toString(),
        dryRunHash: dryRun,
        gates: built.gates,
        nIn: 54,
        nOut: 2,
        nState: 0,
        owner: built.owner,
        netlistHash: built.hash,
        accepts: [exactAccept(deps.operator, deps.usdt, deps.fee)],
        usdt0: {token: deps.usdt, to: deps.operator, amount: fee, idempotency: "transaction hash"},
      } as Record<string, unknown>,
    };
  }

  async function settle(request: TapeoutRequest, owner: string): Promise<Settlement> {
    const payment = request.payment;
    if (payment?.kind === "usdt0") return deps.chain.usdt0(String(payment.txHash), owner, deps.fee);
    return deps.chain.exact(payment?.payload, owner, deps.fee);
  }

  async function refundJob(job: Job, reason: string): Promise<Job> {
    const error = deps.redact(reason);
    if (job.refundTx || job.status === "refunded") return job;
    try {
      const refundTx = await deps.chain.refund(job.payer, deps.fee);
      let saved = job;
      await deps.journal.update(data => {
        const current = data.jobs[job.id] ?? job;
        current.status = "refunded";
        current.refundTx = refundTx;
        current.error = error;
        data.jobs[job.id] = current;
        saved = current;
      });
      deps.log({event: "refunded", id: job.id, owner: job.owner, refundTx, error});
      return saved;
    } catch (refundError) {
      const refundMessage = deps.redact(refundError instanceof Error ? refundError.message : String(refundError));
      let saved = job;
      await deps.journal.update(data => {
        const current = data.jobs[job.id] ?? job;
        current.status = "failed";
        current.error = deps.redact(`${error}; refund failed: ${refundMessage}`);
        data.jobs[job.id] = current;
        saved = current;
      });
      deps.log({event: "refund-failed", id: job.id, owner: job.owner, error: saved.error});
      return saved;
    }
  }

  async function rejectPaid(settlement: Settlement, built: Built, day: string, reason: string, status: number) {
    const job = await createJob(settlement, built, day);
    const refunded = await refundJob(job, reason);
    return {httpStatus: status, body: viewJob(refunded)};
  }

  async function createJob(settlement: Settlement, built: Built, day: string): Promise<Job> {
    const job: Job = {
      id: randomBytes(16).toString("hex"),
      key: settlement.key,
      owner: built.owner,
      payer: settlement.payer,
      netlistHash: built.hash,
      params: built.params,
      gates: built.gates,
      fee,
      paymentTx: settlement.txHash,
      scheme: settlement.scheme,
      register: built.register,
      status: "paid",
      day,
      createdAt: deps.now().toISOString(),
    };
    await deps.journal.update(data => {
      data.jobs[job.id] = job;
      data.byKey[job.key] = job.id;
      const bucket = `${built.owner.toLowerCase()}|${day}`;
      data.ownerDay[bucket] = (data.ownerDay[bucket] ?? 0) + 1;
    });
    deps.log({event: "paid", id: job.id, owner: job.owner, scheme: job.scheme, paymentTx: job.paymentTx});
    return job;
  }

  async function finish(job: Job, built: Built): Promise<{httpStatus: number; body: Record<string, unknown>}> {
    try {
      if (!job.circuitId) {
        if (job.tapeoutTx) throw new Error("Tape-out was already submitted for this payment");
        const taped = await deps.chain.tapeout(built.netlist, async tx => {
          await deps.journal.update(data => {
            const current = data.jobs[job.id];
            if (!current) return;
            current.status = "taping";
            current.tapeoutTx = tx;
          });
        });
        await deps.journal.update(data => {
          const current = data.jobs[job.id];
          if (!current) return;
          current.status = "taped";
          current.tapeoutTx = taped.tx;
          current.circuitId = taped.circuitId.toString();
          current.spentWei = taped.spentWei.toString();
          const spent = BigInt(data.spendWei[job.day] ?? "0") + taped.spentWei;
          data.spendWei[job.day] = spent.toString();
        });
        job = {...job, status: "taped", tapeoutTx: taped.tx, circuitId: taped.circuitId.toString(),
          spentWei: taped.spentWei.toString()};
        deps.log({event: "taped", id: job.id, circuitId: job.circuitId, tapeoutTx: job.tapeoutTx});
      }
      if (!job.transferTx && job.circuitId) {
        const transferTx = await deps.chain.transfer(BigInt(job.circuitId), job.owner);
        await deps.journal.update(data => {
          const current = data.jobs[job.id];
          if (current) current.transferTx = transferTx;
        });
        job = {...job, transferTx};
        deps.log({event: "transferred", id: job.id, circuitId: job.circuitId, transferTx, owner: job.owner});
      }
      if (!job.certId && job.circuitId) {
        const certified = await deps.chain.certify(BigInt(job.circuitId), built.netlist, built.params, job.register);
        const status = certified.registerTx ? "registered" as const : "signed" as const;
        await deps.journal.update(data => {
          const current = data.jobs[job.id];
          if (!current) return;
          current.status = status;
          current.certId = certified.certId;
          current.signature = certified.signature;
          current.registerTx = certified.registerTx;
          current.valid = certified.valid;
          current.certificateJson = certified.certificateJson;
        });
        job = {...job, status, ...certified};
        deps.log({event: status, id: job.id, certId: certified.certId, valid: certified.valid,
          registerTx: certified.registerTx});
      }
      return {httpStatus: 200, body: viewJob(job)};
    } catch (error) {
      const refunded = await refundJob(job, error instanceof Error ? error.message : String(error));
      return {httpStatus: refunded.status === "failed" ? 500 : 200, body: viewJob(refunded)};
    }
  }

  return {
    async get(id: string) {
      const data = await deps.journal.read();
      const direct = data.jobs[id];
      if (direct) return {httpStatus: 200, body: viewJob(direct)};
      const byPayment = isHexString(id, 32) ? data.byKey[`usdt0:${id.toLowerCase()}`] : undefined;
      if (byPayment && data.jobs[byPayment]) return {httpStatus: 200, body: viewJob(data.jobs[byPayment])};
      return {httpStatus: 404, body: {error: "Unknown tape-out"}};
    },

    async handle(request: TapeoutRequest) {
      if (getAddressSafe(request.owner) === deps.prover) {
        throw new TapeoutError("Owner must not be the prover", 400);
      }
      let built: Built;
      try {
        built = build(request, deps.maxGates);
      } catch (error) {
        if (!(error instanceof TapeoutError)) throw error;
        if (request.payment && request.owner && sendsAuthorized(deps, request)) {
          try {
            const owner = getAddress(request.owner);
            const key = paymentKey(request.payment);
            const message = error.message;
            return await withLock(key, async () => {
              const existing = await jobFor(key);
              if (existing) return {httpStatus: 400, body: viewJob(existing)};
              const settlement = await settle(request, owner);
              const day = deps.now().toISOString().slice(0, 10);
              const placeholder: Built = {
                owner, netlist: new Uint8Array(), hash: keccak256(new Uint8Array()),
                params: {...templates["api-buyer"]}, gates: 0, register: false,
              };
              return await rejectPaid(settlement, placeholder, day, message, 400);
            });
          } catch {
            // The payment itself is not a fee transfer, so there is nothing to return.
          }
        }
        throw error;
      }
      if (built.owner === deps.prover) throw new TapeoutError("Owner must not be the prover", 400);
      const dryRun = actionHash({
        chainId: deps.chainId, processor: deps.processor, registry: deps.registry,
        owner: built.owner, netlistHash: built.hash, fee: deps.fee, vaultCodehash: deps.vaultCodehash,
      });
      const tapeoutFeeWei = await deps.chain.tapeoutFeeWei();
      if (!request.payment || request.send !== true) return quote(built, dryRun, tapeoutFeeWei);
      assertCanSend(deps, request, dryRun);
      const key = paymentKey(request.payment);
      return withLock(key, async () => {
        const existing = await jobFor(key);
        if (existing) {
          if (!sameRequest(existing, built)) {
            throw new TapeoutError("This payment was already used for a different tape-out", 409);
          }
          if (existing.tapeoutTx && !existing.circuitId && !terminal(existing.status)) {
            const refunded = await refundJob(existing, "Tape-out was already submitted for this payment");
            return {httpStatus: 200, body: viewJob(refunded)};
          }
          if (terminal(existing.status)) {
            deps.log({event: "replay", id: existing.id, status: existing.status});
            return {httpStatus: 200, body: viewJob(existing)};
          }
          return finish(existing, built);
        }
        const settlement = await settle(request, built.owner);
        if (settlement.key !== key) throw new TapeoutError("Payment idempotency key mismatch", 400);
        const day = deps.now().toISOString().slice(0, 10);
        const data = await deps.journal.read();
        const used = data.ownerDay[`${built.owner.toLowerCase()}|${day}`] ?? 0;
        if (used >= deps.ownerDailyLimit) {
          return rejectPaid(settlement, built, day, "Daily tape-out limit for this owner has been reached", 429);
        }
        const spent = BigInt(data.spendWei[day] ?? "0");
        let chainFee: bigint;
        try {
          chainFee = await deps.chain.prepare(built.gates);
        } catch (error) {
          const message = error instanceof Error ? error.message : "Operator cannot tape out";
          return rejectPaid(settlement, built, day, message, 400);
        }
        if (spent + chainFee > deps.dailySpendCapWei) {
          return rejectPaid(settlement, built, day, "Daily operator spend cap has been reached", 429);
        }
        const job = await createJob(settlement, built, day);
        if (deps.testHooks && request.failAfter === "payment") {
          const refunded = await refundJob(job, "Injected failure after payment");
          return {httpStatus: 200, body: viewJob(refunded)};
        }
        return finish(job, built);
      });
    },
  };
}

function getAddressSafe(value: string | undefined) {
  try {
    return getAddress(value ?? "");
  } catch {
    return undefined;
  }
}

