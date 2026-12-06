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
  | {kind: "sealed"};
