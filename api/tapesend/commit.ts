import {randomBytes} from "node:crypto";
import {getAddress, hexlify} from "ethers";
import {xchacha20poly1305} from "@noble/ciphers/chacha.js";
import {sha256} from "@noble/hashes/sha2.js";
import {
  deriveKeyPair, encodeContent, isDeterministic, keyDerivationText, messageId, parsePayload, seal,
} from "../vendor/tapesend/TapeKit/send/module/src/index.js";
import {addressBytes, ascii, concat, equalBytes, hexToBytes} from "../vendor/tapesend/TapeKit/send/module/src/bytes.js";
import {endpointBytes} from "../vendor/tapesend/TapeKit/send/module/src/payload.js";
import {HUB} from "./constants.js";

export const REFUND_WINDOW_SECONDS = 72n * 60n * 60n;
const GRACE_SECONDS = 7n * 24n * 60n * 60n;

export function claimText(payId: bigint, vault: string, payee: string) {
  return `payment ${payId.toString(10)} from vault ${getAddress(vault)} to ${getAddress(payee)} was not intended by the owner`;
}

/** SCV1 commitment ref: promise, open time, 18 reserved zero bytes. */
export function commitmentRef(openTime: bigint) {
  if (openTime <= 0n || openTime >= 1n << 64n) throw new RangeError("Open time does not fit in uint64");
  const ref = new Uint8Array(32);
  ref.set([0x53, 0x43, 0x56, 0x31, 0x01, 0x01]);
  let value = openTime;
  for (let i = 13; i >= 6; i--) {
    ref[i] = Number(value & 0xffn);
    value >>= 8n;
  }
  return hexlify(ref);
}

export function commitmentId(to: string, inboxIndex: bigint) {
  return messageId(196, getAddress(HUB), to.toLowerCase(), inboxIndex);
}

/** First 27 bytes of the commitment id, record type verdict. */
export function verdictRef(id: string) {
  const raw = hexToBytes(id, 32);
  const ref = new Uint8Array(32);
  ref.set([0x53, 0x43, 0x56, 0x31, 0x03]);
  ref.set(raw.subarray(0, 27), 5);
  return hexlify(ref);
}

export function binding(to: string, from: string, ref: string, chainId = 196) {
  return concat(
    ascii("TAP-10/X/v2"),
    endpointBytes(to, chainId),
    endpointBytes(from, chainId),
    hexToBytes(ref, 32),
    addressBytes(HUB),
  );
}

/** Decrypt a sealed payload with the revealed content key. This is TAP-12 section 4.4, using the vendored parser. */
export function openWithContentKey(payload: Uint8Array, contentKey: Uint8Array, bound: Uint8Array) {
  const parsed = parsePayload(payload);
  if (parsed.kind !== "sealed") throw new Error("Commitment payload is not sealed");
  const commit = sha256(concat(ascii("TAP-10/commit/v2"), contentKey));
  if (!equalBytes(commit, parsed.commit)) throw new Error("Content key does not match the sealed commitment");
  return xchacha20poly1305(contentKey, parsed.N, concat(parsed.P, parsed.S, bound)).decrypt(parsed.C);
}

export interface SealedCommitment {
  ref: string;
  payload: Uint8Array;
  contentKey: Uint8Array;
  openTime: bigint;
  body: string;
}

export function sealCommitment(input: {
  payId: bigint;
  vault: string;
  payee: string;
  openTime: bigint;
  to: string;
  from: string;
  judgeKey: Uint8Array;
  authorKey: Uint8Array;
}) {
  const body = claimText(input.payId, input.vault, input.payee);
  const encoded = encodeContent({subject: "Not intended", body});
  const parsed = JSON.parse(new TextDecoder().decode(encoded)) as Record<string, unknown>;
  const openTime = Number(input.openTime);
  parsed.scv = {
    v: 1,
    type: "commitment",
    kind: "promise",
    open: openTime,
    nonce: hexlify(randomBytes(16)),
  };
  const content = new TextEncoder().encode(JSON.stringify(parsed));
  const ref = commitmentRef(input.openTime);
  const draws: Uint8Array[] = [];
  const payload = seal({
    content,
    recipients: [input.judgeKey, input.authorKey],
    to: input.to,
    from: input.from,
    hub: getAddress(HUB),
    ref,
    chainId: 196,
    random: (size) => {
      const bytes = randomBytes(size);
      draws.push(bytes);
      return bytes;
    },
  });
  if (draws.length !== 3 || draws[2]?.length !== 32) {
    throw new Error("TapeSend seal did not draw the content key");
  }
  const contentKey = draws[2]!;
  openWithContentKey(payload, contentKey, binding(input.to, input.from, ref));
  return {ref, payload, contentKey, openTime: input.openTime, body} satisfies SealedCommitment;
}

export async function deriveJudgeKey(input: {
  sign: (text: string) => Promise<string>;
  tokenId: bigint;
  cpuIndex: bigint;
  container: string;
  holder: string;
}) {
  const fields = {
    tokenId: input.tokenId,
    cpuIndex: input.cpuIndex,
    container: input.container,
    holder: input.holder,
    hub: getAddress(HUB),
    chainId: 196,
    keyIndex: 0,
  };
  const text = keyDerivationText(fields);
  const first = await input.sign(text);
  const second = await input.sign(text);
  if (!isDeterministic(first, second)) throw new Error("The holder wallet is not deterministic");
  return deriveKeyPair({...fields, signature: first});
}

export function statusOf(input: {
  now: bigint;
  openTime: bigint;
  malformed: boolean;
  revealed: boolean;
  designatedVerdict: boolean;
}) {
  if (input.malformed) return "malformed" as const;
  if (!input.revealed) {
    if (input.now < input.openTime) return "sealed" as const;
    if (input.now < input.openTime + GRACE_SECONDS) return "due" as const;
    return "unrevealed" as const;
  }
  return input.designatedVerdict ? "judged" as const : "revealed" as const;
}
