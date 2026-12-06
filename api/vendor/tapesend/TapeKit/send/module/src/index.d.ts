export class TapeSendError extends Error {
  code: string;
  constructor(code: string, message: string);
}

export function encodeContent(message: {
  subject?: string;
  body: string;
  ts?: number;
  attachments?: unknown[];
}): Uint8Array;

export function decodeContent(bytes: Uint8Array):
  | {
    kind: "message";
    subject: string;
    body: string;
    ts: number | null;
    attachments: object[];
    badAttachments: number;
  }
  | {kind: "unsupported"; value: object};

export function encodePublic(content: Uint8Array): Uint8Array;

export function parsePayload(payload: Uint8Array):
  | {kind: "public"; content: Uint8Array}
  | {
    kind: "sealed";
    E: Uint8Array;
    N: Uint8Array;
    commit: Uint8Array;
    slots: {fingerprint: Uint8Array; wrapped: Uint8Array}[];
    P: Uint8Array;
    S: Uint8Array;
    C: Uint8Array;
  };

export function keyDerivationText(input: {
  tokenId: bigint | number | string;
  cpuIndex: bigint | number | string;
  container: string;
  holder: string;
  hub: string;
  chainId?: number;
  keyIndex?: number;
}): string;

export function isDeterministic(signatureA: string | Uint8Array, signatureB: string | Uint8Array): boolean;

export function deriveKeyPair(input: {
  signature: string | Uint8Array;
  holder: string;
  tokenId: bigint | number | string;
  cpuIndex: bigint | number | string;
  container: string;
  hub: string;
  chainId?: number;
  keyIndex?: number;
}): {secretKey: Uint8Array; publicKey: Uint8Array; text: string};

export function messageId(chainId: number | bigint, hub: string, to: string, inboxIndex: number | bigint): string;

export function seal(input: {
  content: Uint8Array;
  recipients: Uint8Array[];
  to: string;
  from: string;
  hub: string;
  ref?: string | Uint8Array;
  chainId?: number;
  random?: (bytes: number) => Uint8Array;
}): Uint8Array;

export function openPayload(input: {
  payload: Uint8Array;
  secretKey?: Uint8Array;
  to: string;
  from: string;
  hub: string;
  ref?: string | Uint8Array;
  chainId?: number;
}): {kind: "public" | "sealed"; content: Uint8Array};
