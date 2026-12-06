import {JsonRpcProvider, Wallet, getAddress} from "ethers";
import {
  CHAIN_ID, DOCUMENTED_HUB_IMPLEMENTATION, DOCUMENTED_OPEN_FEE_WEI, HUB,
} from "./constants.js";
import {fallbackMode, FALLBACK_LABEL} from "./fallback.js";
import {assertNoSecret, decideSend, planHash} from "./gate.js";
import {containerOf, errorText, hubChanged, hubImplementation, opened, openerAt, requireChain, simulateSend, broadcastSend} from "./hub.js";
import {readJournal, writeJournal, type JournalNotice} from "./journal.js";
import {buildNotice, payloadHash, payloadHex, type NoticeFields} from "./message.js";
import {noticeKey, noticeRef} from "./ref.js";

export interface NoticeRequest extends NoticeFields {
  processor: string;
  circuitId: bigint;
}

export interface SenderIdentity {
  circuits: string;
  tokenId: bigint;
}

export interface NoticeContext {
  provider: JsonRpcProvider;
  rpcUrl: string;
  fork: boolean;
  sendFlag: boolean;
  confirm?: string;
  identity?: SenderIdentity;
  outboxPath?: string;
  env?: NodeJS.ProcessEnv;
}

export interface NoticePlan {
  chainId: string;
  hub: string;
  hubImplementation: string | null;
  documentedImplementation: string;
  hubWarning: "hub-changed" | null;
  type: string;
  id: string;
  ref: string;
  to: string | null;
  from: {circuits: string; tokenId: string; container: string | null; opened: boolean | null} | null;
  payload: string;
  openFeeWei: string;
  documentedOpenFeeWei: string;
  sendGas: string | null;
  sendError: string | null;
  mode: "tapesend" | "json";
}

function identityFromEnv(env: NodeJS.ProcessEnv): SenderIdentity | undefined {
  if (!env.CEILING_NOTICES_CIRCUITS || !env.CEILING_NOTICES_TOKEN) return undefined;
  return {circuits: getAddress(env.CEILING_NOTICES_CIRCUITS), tokenId: BigInt(env.CEILING_NOTICES_TOKEN)};
}

export async function prepareNotice(request: NoticeRequest, ctx: NoticeContext) {
  const env = ctx.env ?? process.env;
  const built = buildNotice(request);
  const ref = noticeRef(built.fields.type, built.id);
  const chainId = await requireChain(ctx.provider);
  const implementation = await hubImplementation(ctx.provider).catch(() => null);
  const warning = implementation && hubChanged(implementation) ? "hub-changed" as const : null;
  const fee = await openerAt(ctx.provider).FEE() as bigint;
  const identity = ctx.identity ?? identityFromEnv(env);
  const recipient = await containerOf(ctx.provider, getAddress(request.processor), request.circuitId);
  let from: NoticePlan["from"] = null;
  let sendGas: string | null = null;
  let sendError: string | null = null;
  if (identity) {
    const sender = await containerOf(ctx.provider, identity.circuits, identity.tokenId);
    const isOpen = await opened(ctx.provider, identity.circuits, identity.tokenId);
    from = {
      circuits: getAddress(identity.circuits),
      tokenId: identity.tokenId.toString(10),
      container: sender.container,
      opened: isOpen,
    };
    const holder = env.CEILING_DEPLOYER ?? "";
    if (holder) {
      const simulated = await simulateSend(ctx.provider, holder, {
        circuits: identity.circuits,
        tokenId: identity.tokenId,
        to: recipient.endpoint,
        ref,
        payload: built.payload,
      });
      if (simulated.ok) sendGas = simulated.gas.toString(10);
      else sendError = simulated.reason;
    } else {
      sendError = "Set CEILING_DEPLOYER to the circuit holder to estimate gas. No key is read for a dry-run.";
    }
  }
  const plan: NoticePlan = {
    chainId: chainId.toString(10),
    hub: getAddress(HUB),
    hubImplementation: implementation,
    documentedImplementation: getAddress(DOCUMENTED_HUB_IMPLEMENTATION),
    hubWarning: warning,
    type: built.fields.type,
    id: built.id.toString(10),
    ref,
    to: recipient.endpoint,
    from,
    payload: payloadHex(built.payload),
    openFeeWei: fee.toString(10),
    documentedOpenFeeWei: DOCUMENTED_OPEN_FEE_WEI.toString(10),
    sendGas,
    sendError,
    mode: fallbackMode(env) ? "json" : "tapesend",
  };
  return {built, ref, plan, hash: planHash(plan), identity, fee};
}

export async function sendNotice(request: NoticeRequest, ctx: NoticeContext) {
  const env = ctx.env ?? process.env;
  const prepared = await prepareNotice(request, ctx);
  const key = noticeKey(prepared.built.fields.type, prepared.built.id);
  const decision = decideSend({
    rpcUrl: ctx.rpcUrl,
    chainId: CHAIN_ID,
    fork: ctx.fork,
    sendFlag: ctx.sendFlag,
    confirm: ctx.confirm,
    planHash: prepared.hash,
    mainnetEnv: env.CEILING_MAINNET_SEND === "1",
    forkEnv: env.CEILING_FORK_SEND === "1",
  });
  const base = {key, plan: prepared.plan, planHash: prepared.hash, decision};

  if (fallbackMode(env)) {
    if (!ctx.sendFlag) return {...base, sent: false as const};
    if (!ctx.outboxPath) throw new Error("JSON notices need CEILING_NOTICE_OUTBOX, mode 0600, outside the repo");
    const record = await remember(ctx.outboxPath, {
      key,
      type: prepared.built.fields.type,
      id: prepared.built.id.toString(10),
      ref: prepared.ref,
      to: prepared.plan.to ?? "",
      payloadHash: payloadHash(prepared.built.payload),
      status: "fallback",
      label: FALLBACK_LABEL,
      at: new Date().toISOString(),
    });
    return {...base, record, sent: false as const};
  }

  if (decision.action !== "send") return {...base, sent: false as const};
  if (prepared.plan.sendError && !/notopened|not opened|CEILING_DEPLOYER/i.test(prepared.plan.sendError)) {
    throw new Error(prepared.plan.sendError);
  }
  if (!prepared.identity || !prepared.plan.from) throw new Error("Set the notices circuit before sending");
  if (!ctx.outboxPath) throw new Error("Set CEILING_NOTICE_OUTBOX to a path outside the repo");
  const existing = (await readJournal(ctx.outboxPath)).notices[key];
  if (existing) return {...base, record: existing, sent: false as const, duplicate: true as const};

  const openFee = prepared.plan.from.opened ? 0n : prepared.fee;
  const sender = senderAddress(env);
  const result = await broadcastSend(ctx.provider, sender, {
    circuits: prepared.identity.circuits,
    tokenId: prepared.identity.tokenId,
    to: prepared.plan.to!,
    ref: prepared.ref,
    payload: prepared.built.payload,
  }, openFee);
  const record = await remember(ctx.outboxPath, {
    key,
    type: prepared.built.fields.type,
    id: prepared.built.id.toString(10),
    ref: prepared.ref,
    to: prepared.plan.to!,
    payloadHash: payloadHash(prepared.built.payload),
    status: "sent",
    txHash: result.txHash,
    inboxIndex: result.inboxIndex.toString(10),
    at: new Date().toISOString(),
  });
  return {...base, record, sent: true as const, txHash: result.txHash, inboxIndex: result.inboxIndex};
}

function senderAddress(env: NodeJS.ProcessEnv) {
  if (env.CEILING_DEPLOYER_KEY) {
    try { return new Wallet(env.CEILING_DEPLOYER_KEY).address; }
    catch { throw new Error("CEILING_DEPLOYER_KEY is not a usable key"); }
  }
  if (!env.CEILING_DEPLOYER) throw new Error("Set CEILING_DEPLOYER or CEILING_DEPLOYER_KEY");
  return getAddress(env.CEILING_DEPLOYER);
}

async function remember(path: string, record: JournalNotice) {
  const journal = await readJournal(path);
  const prior = journal.notices[record.key];
  if (prior?.status === "sent" || prior?.status === "fallback") return prior;
  journal.notices[record.key] = record;
  await writeJournal(path, journal);
  return record;
}

export function publicResult(value: unknown, env: NodeJS.ProcessEnv = process.env) {
  const text = JSON.stringify(value, (_key, item) => typeof item === "bigint" ? item.toString(10) : item, 2);
  assertNoSecret(text, env);
  return text;
}

export function explain(error: unknown) {
  return errorText(error);
}
