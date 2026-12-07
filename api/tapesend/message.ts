import {getAddress, hexlify, isHexString, keccak256} from "ethers";
import {decodeContent, encodeContent, encodePublic, parsePayload} from "../vendor/tapesend/TapeKit/send/module/src/index.js";
import {NOTICE_TYPES, type NoticeType} from "./constants.js";

export interface NoticeFields {
  type: NoticeType;
  vault: string;
  payee?: string;
  amount: bigint;
  payId?: bigint;
  policyId?: bigint;
  claimId?: bigint;
  txHash: string;
}

const subjects: Record<NoticeType, string> = {
  "new-payee": "New payee paid",
  "cover-bought": "Cover bought",
  "claim-settled": "Claim settled",
};

export function noticeId(fields: NoticeFields) {
  if (fields.type === "new-payee") {
    if (fields.payId === undefined) throw new Error("A new-payee notice needs a payment id");
    return fields.payId;
  }
  if (fields.type === "cover-bought") {
    if (fields.policyId === undefined) throw new Error("A cover-bought notice needs a policy id");
    return fields.policyId;
  }
  if (fields.claimId === undefined) throw new Error("A claim-settled notice needs a claim id");
  return fields.claimId;
}

function usdt(amount: bigint) {
  const whole = amount / 1_000_000n;
  const frac = (amount % 1_000_000n).toString().padStart(6, "0").replace(/0+$/, "").padEnd(2, "0");
  return `${whole.toString()}.${frac} USDT0`;
}

function body(fields: NoticeFields, vault: string) {
  const paid = usdt(fields.amount);
  const tx = fields.txHash;
  if (fields.type === "new-payee") {
    return `Vault ${vault} paid ${paid} to ${fields.payee} (payment ${fields.payId}). The payee was not on the allowlist. Transaction ${tx}.`;
  }
  if (fields.type === "cover-bought") {
    return `Cover bought for vault ${vault}. Policy ${fields.policyId}. Amount ${paid}. Transaction ${tx}.`;
  }
  return `Claim ${fields.claimId} settled for vault ${vault}. Payout ${paid}. Transaction ${tx}.`;
}

export function assertNotice(fields: NoticeFields): NoticeFields {
  if (!NOTICE_TYPES.includes(fields.type)) throw new Error(`Unknown notice type ${fields.type}`);
  const vault = getAddress(fields.vault);
  if (/^0x0{40}$/i.test(vault)) throw new Error("Notice vault is missing");
  const payee = fields.payee === undefined ? undefined : getAddress(fields.payee);
  if (payee && /^0x0{40}$/i.test(payee)) throw new Error("Notice payee is missing");
  if (fields.type === "new-payee" && !payee) throw new Error("A new-payee notice needs a payee");
  if (fields.amount <= 0n) throw new Error("Notice amount must be positive");
  if (!isHexString(fields.txHash, 32)) throw new Error("Notice transaction hash must be 32 bytes");
  noticeId(fields);
  return {...fields, vault, payee, txHash: fields.txHash.toLowerCase()};
}

export interface BuiltNotice {
  fields: NoticeFields;
  id: bigint;
  subject: string;
  body: string;
  content: Uint8Array;
  payload: Uint8Array;
  ceiling: Record<string, string>;
}

/** Public TAP-10 payload plus a ceiling member the hub does not interpret. */
export function buildNotice(fields: NoticeFields): BuiltNotice {
  const checked = assertNotice(fields);
  const id = noticeId(checked);
  const text = body(checked, checked.vault);
  const subject = subjects[checked.type];
  const encoded = encodeContent({subject, body: text});
  const parsed = JSON.parse(new TextDecoder().decode(encoded)) as Record<string, unknown>;
  const ceiling: Record<string, string> = {
    v: "1",
    type: checked.type,
    vault: checked.vault,
    amount: checked.amount.toString(10),
    txHash: checked.txHash,
  };
  if (checked.payee) ceiling.payee = checked.payee;
  if (checked.payId !== undefined) ceiling.payId = checked.payId.toString(10);
  if (checked.policyId !== undefined) ceiling.policyId = checked.policyId.toString(10);
  if (checked.claimId !== undefined) ceiling.claimId = checked.claimId.toString(10);
  parsed.ceiling = ceiling;
  const content = new TextEncoder().encode(JSON.stringify(parsed));
  const payload = encodePublic(content);
  return {fields: checked, id, subject, body: text, content, payload, ceiling};
}

export function readNotice(payload: Uint8Array) {
  const parsed = parsePayload(payload);
  if (parsed.kind !== "public") throw new Error("Notice payload is not public");
  const message = decodeContent(parsed.content);
  if (message.kind !== "message") throw new Error("Notice content is not a TapeSend message");
  const raw = JSON.parse(new TextDecoder().decode(parsed.content)) as {ceiling?: Record<string, string>};
  return {message, ceiling: raw.ceiling ?? null};
}

export function payloadHash(payload: Uint8Array) {
  return keccak256(payload);
}

export function payloadHex(payload: Uint8Array) {
  return hexlify(payload);
}
