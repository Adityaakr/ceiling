import {Interface} from "ethers";

/**
 * The only CoverDesk ABI the operator encodes.
 *
 * L-07 (PR #4, not merged) adds a final `uint256 maxPremium` to `buy` and
 * reverts when the on-chain premium is higher. M-04 makes `buy` revert while
 * the guardian pause is active. Replace this `buy` fragment when that
 * selector is final. `buyArguments` then appends the premium quoted to the
 * payer, in USDT0 base units.
 */
export const COVER_DESK_ABI = [
  "function quote(bytes32 certId, uint32 limit) view returns (uint256)",
  "function buy(address vault, bytes32 certId, uint32 limit) returns (uint256)",
  "function factory() view returns (address)",
  "function pool() view returns (address)",
  "function registry() view returns (address)",
  "event Bought(uint256 indexed policyId, address indexed vault, bytes32 indexed certId, uint32 limit, uint256 premium)",
];

const buyInputs = new Interface(COVER_DESK_ABI).getFunction("buy")!.inputs.length;

/** `maxPremium` is the premium quoted to the payer, in 6-decimal base units. */
export function buyArguments(
  vault: string,
  certId: string,
  limit: number,
  maxPremium: bigint,
  inputs = buyInputs,
): unknown[] {
  const args: unknown[] = [vault, certId, limit];
  if (inputs >= 4) args.push(maxPremium);
  return args;
}
