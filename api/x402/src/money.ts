import {AbiCoder, getAddress, id, keccak256, toUtf8Bytes} from "ethers";

/** One USDT cent is 10,000 base units of 6-decimal USDT0. */
export const CENT = 10_000n;
export const USDT0 = getAddress("0x779Ded0c9e1022225f8E0630b35a9b54bE713736");
export const NETWORK = "eip155:196";
export const CHAIN_ID = 196;
export const SCHEME = "exact";
export const X402_VERSION = 2;

const domainType = id("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)");

export function toBaseUnits(cents: bigint): bigint {
  return cents * CENT;
}

export function domainSeparator(name: string, version: string, token: string): string {
  const coded = AbiCoder.defaultAbiCoder().encode(
    ["bytes32", "bytes32", "bytes32", "uint256", "address"],
    [domainType, keccak256(toUtf8Bytes(name)), keccak256(toUtf8Bytes(version)), CHAIN_ID, getAddress(token)],
  );
  return keccak256(coded);
}
