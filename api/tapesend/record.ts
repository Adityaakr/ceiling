import {decodeContent, parsePayload} from "../vendor/tapesend/TapeKit/send/module/src/index.js";
import {hexToBytes} from "../vendor/tapesend/TapeKit/send/module/src/bytes.js";
import {binding, commitmentId, openWithContentKey, statusOf, verdictRef} from "./commit.js";

export interface HubRecord {
  ref: string;
  payload: Uint8Array;
  from: string;
  to: string;
  inboxIndex: bigint;
  timestamp: bigint;
}

function scv(content: Uint8Array) {
  const message = decodeContent(content);
  if (message.kind !== "message") throw new Error("Record content is not a message");
  const raw = JSON.parse(new TextDecoder().decode(content)) as {scv?: Record<string, unknown>};
  return {message, scv: raw.scv ?? null};
}

function samePrefix(id: string, ref: string) {
  const left = hexToBytes(id, 32).subarray(0, 27);
  const right = hexToBytes(ref, 32).subarray(5);
  return left.length === right.length && left.every((byte, index) => byte === right[index]);
}

/** Rebuild one commitment and its designated verdict. Status names are TAP-12 section 7. */
export function rebuildRecord(input: {commitment: HubRecord; verdict?: HubRecord; now: bigint}) {
  const ref = input.commitment.ref.toLowerCase();
  const bytes = hexToBytes(ref, 32);
  const tagged = bytes[0] === 0x53 && bytes[1] === 0x43 && bytes[2] === 0x56 && bytes[3] === 0x31;
  const commitmentType = bytes[4] === 0x01;
  const promise = bytes[5] === 0x01;
  let openTime = 0n;
  for (let i = 6; i < 14; i++) openTime = (openTime << 8n) | BigInt(bytes[i] ?? 0);
  const reservedZero = bytes.subarray(14).every(byte => byte === 0);
  const openAfterSend = openTime > input.commitment.timestamp;
  let malformed = !tagged || !commitmentType || !promise || !reservedZero || !openAfterSend;
  const id = commitmentId(input.commitment.to, input.commitment.inboxIndex);
  let revealed = false;
  let designated = false;
  if (input.verdict && !malformed) {
    const verdict = input.verdict;
    designated = verdict.from.toLowerCase() === `0x${input.commitment.to.slice(-40)}`.toLowerCase()
      && verdictRef(id).toLowerCase() === verdict.ref.toLowerCase()
      && samePrefix(id, verdict.ref);
    const parsed = parsePayload(verdict.payload);
    if (parsed.kind !== "public") malformed = true;
    else {
      const body = scv(parsed.content);
      const key = typeof body.scv?.key === "string" ? body.scv.key : "";
      const outcome = body.scv?.outcome;
      if (key) {
        try {
          const content = openWithContentKey(
            input.commitment.payload,
            hexToBytes(key, 32),
            binding(input.commitment.to, input.commitment.from, input.commitment.ref),
          );
          const opened = scv(content);
          revealed = opened.scv?.type === "commitment"
            && opened.scv.kind === "promise"
            && opened.scv.open === Number(openTime);
        } catch {
          malformed = true;
        }
      }
      if ((outcome === "hit" || outcome === "miss") && !revealed) malformed = true;
      if (!designated) designated = false;
    }
  }
  return {
    id,
    openTime,
    status: statusOf({now: input.now, openTime, malformed, revealed, designatedVerdict: designated && revealed}),
  };
}
