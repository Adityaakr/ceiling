import {decodeContent, parsePayload} from "../api/vendor/tapesend/TapeKit/send/module/src/index.js";
import {keccak256} from "../api/vendor/tapesend/TapeKit/kernel/src/keccak.js";

function digestOf(refHex, payload) {
  const ref = new Uint8Array(32);
  const body = refHex.slice(2);
  for (let i = 0; i < 32; i++) ref[i] = Number.parseInt(body.slice(i * 2, i * 2 + 2), 16);
  const inner = keccak256(payload);
  const packed = new Uint8Array(64);
  packed.set(ref, 0);
  packed.set(inner, 32);
  let hex = "0x";
  for (const byte of keccak256(packed)) hex += byte.toString(16).padStart(2, "0");
  return hex;
}

globalThis.ceilingTapeSend = {decodeContent, parsePayload, digestOf};
