import {solidityPackedKeccak256} from "ethers";
import {NOTICE_TYPES, type NoticeType} from "./constants.js";

export function noticeKey(type: NoticeType, id: bigint) {
  return `${type}:${id.toString(10)}`;
}

/**
 * Ceiling notice reference. This is keccak256 of a packed domain, type, and id.
 * It is not an SCV1 / TAP-12 reference.
 */
export function noticeRef(type: NoticeType, id: bigint) {
  if (!NOTICE_TYPES.includes(type)) throw new Error(`Unknown notice type ${type}`);
  if (id < 0n || id >= 1n << 256n) throw new RangeError("Notice id is out of range");
  return solidityPackedKeccak256(["string", "string", "uint256"], ["ceiling/notice/v1", type, id]);
}
