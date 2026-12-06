import {getAddress, hexlify, isHexString} from "ethers";
import {encodeContent, encodePublic} from "../vendor/tapesend/TapeKit/send/module/src/index.js";
import {bytesToHex} from "../vendor/tapesend/TapeKit/send/module/src/bytes.js";
import {verdictRef} from "./commit.js";

export type VerdictOutcome = "hit" | "miss" | "undecidable";

/** Two matching review votes decide. Anything else stays undecidable. */
export function outcomeFor(approvals: number, rejections: number): VerdictOutcome {
  if (approvals >= 2 && rejections < 2) return "hit";
  if (rejections >= 2 && approvals < 2) return "miss";
  return "undecidable";
}

export interface VerdictSource {
  name: string;
  value: string;
  at: number;
  url?: string;
}

export function claimsDeskSource(claimId: bigint, ok: boolean, at: number, txHash?: string): VerdictSource {
  const source: VerdictSource = {
    name: "ClaimsDesk",
    value: `${claimId.toString(10)}:${ok}`,
    at,
  };
  if (txHash) source.url = `https://www.oklink.com/xlayer/tx/${txHash}`;
  return source;
}

export function buildVerdict(input: {
  commitmentId: string;
  commitment: {chainId: number; to: string; inboxIndex: number};
  outcome: VerdictOutcome;
  contentKey?: Uint8Array;
  sources?: VerdictSource[];
  reason?: string;
  body: string;
}) {
  if ((input.outcome === "hit" || input.outcome === "miss") && !input.contentKey) {
    throw new Error("A hit or miss verdict needs the commitment content key");
  }
  if ((input.outcome === "hit" || input.outcome === "miss") && (!input.sources || input.sources.length === 0)) {
    throw new Error("A hit or miss verdict needs sources");
  }
  const encoded = encodeContent({subject: "Verdict", body: input.body});
  const parsed = JSON.parse(new TextDecoder().decode(encoded)) as Record<string, unknown>;
  const scv: Record<string, unknown> = {
    v: 1,
    type: "verdict",
    commitment: {
      chainId: input.commitment.chainId,
      to: input.commitment.to.toLowerCase(),
      inboxIndex: input.commitment.inboxIndex,
    },
    outcome: input.outcome,
  };
  if (input.contentKey) scv.key = bytesToHex(input.contentKey);
  if (input.sources) scv.sources = input.sources;
  if (input.reason) scv.reason = input.reason;
  parsed.scv = scv;
  const content = new TextEncoder().encode(JSON.stringify(parsed));
  return {ref: verdictRef(input.commitmentId), payload: encodePublic(content), content};
}

export function publicVerdict(input: {
  commitmentId: string;
  to: string;
  inboxIndex: bigint;
  approvals: number;
  rejections: number;
  contentKey?: Uint8Array;
  claimId: bigint;
  at: number;
  reviewTx?: string;
  reason?: string;
}) {
  const outcome = outcomeFor(input.approvals, input.rejections);
  const ok = outcome === "hit";
  const body = outcome === "undecidable"
    ? input.reason ?? "The claim is not decided."
    : outcome === "hit"
      ? "Approved. The payment was not intended by the owner."
      : "Rejected. The reviewers did not approve the claim.";
  return buildVerdict({
    commitmentId: input.commitmentId,
    commitment: {chainId: 196, to: input.to, inboxIndex: Number(input.inboxIndex)},
    outcome,
    contentKey: outcome === "undecidable" ? undefined : input.contentKey,
    sources: outcome === "undecidable" ? undefined : [claimsDeskSource(input.claimId, ok, input.at, input.reviewTx)],
    reason: outcome === "undecidable" ? body : undefined,
    body,
  });
}

export function assertAddress(value: string) {
  const address = getAddress(value);
  if (/^0x0{40}$/i.test(address)) throw new Error("Address is missing");
  return address;
}

export function assertTx(value: string) {
  if (!isHexString(value, 32)) throw new Error("Transaction hash must be 32 bytes");
  return value.toLowerCase();
}

export function contentKeyHex(bytes: Uint8Array) {
  return hexlify(bytes);
}
