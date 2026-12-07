import { Interface, id } from "ethers";

// Selectors and event topics for the hardened desk (two flag confirmations,
// pull rewards, and Filed with a sealed reference). Topic 0 ignores argument names
// and the indexed keyword.

export const flaggerTimelockSeconds = 48 * 60 * 60;
export const refundWindowSeconds = 72 * 60 * 60;
export const reviewWindowSeconds = 72 * 60 * 60;
export const confirmationsRequired = 2;

export const functions = {
  flag: "flag(address,uint8,bytes32)",
  proposeFlagger: "proposeFlagger(address,bool)",
  executeFlagger: "executeFlagger(address)",
  review: "review(uint256,bool)",
  withdrawReward: "withdrawReward()",
  pausePayouts: "pausePayouts()",
  expire: "expire(uint256)",
  fileSealed: "file(uint256,uint256,uint8,bytes32)",
} as const;

export const eventTypes = {
  filed: "Filed(uint256,uint256,uint256,bytes32)",
  reviewed: "Reviewed(uint256,address,bool)",
  flagged: "Flagged(address,uint8,bytes32)",
  flaggerProposed: "FlaggerProposed(address,bool,uint64)",
  flaggerUpdated: "FlaggerUpdated(address,bool)",
  rewardPaid: "RewardPaid(address,uint256)",
  payoutsHalted: "PayoutsHalted(address,uint256)",
  vaultCreated: "VaultCreated(address,address,address,uint256)",
  payment: "Payment(uint256,address,uint256,bool,uint8,uint256,uint256)",
} as const;

export const fragments = {
  flag: "function flag(address who, uint8 source, bytes32 evidence)",
  proposeFlagger: "function proposeFlagger(address who, bool add)",
  executeFlagger: "function executeFlagger(address who)",
  review: "function review(uint256 claimId, bool ok)",
  withdrawReward: "function withdrawReward()",
  pausePayouts: "function pausePayouts()",
  expire: "function expire(uint256 policyId)",
  filed: "event Filed(uint256 indexed claimId, uint256 indexed policyId, uint256 indexed payId, bytes32 sealedRef)",
  reviewed: "event Reviewed(uint256 indexed claimId, address indexed reviewer, bool approved)",
  flagged: "event Flagged(address indexed who, uint8 indexed source, bytes32 evidence)",
  flaggerProposed: "event FlaggerProposed(address indexed who, bool add, uint64 readyAt)",
  flaggerUpdated: "event FlaggerUpdated(address indexed who, bool flaggers)",
  rewardPaid: "event RewardPaid(address indexed challenger, uint256 amount)",
  payoutsHalted: "event PayoutsHalted(address indexed guardian, uint256 until)",
  vaultCreated: "event VaultCreated(address indexed vault, address indexed owner, address indexed processor, uint256 circuitId)",
  payment: "event Payment(uint256 indexed payId, address indexed payee, uint256 amount, bool approved, uint8 outcome, uint256 inputs, uint256 indexed chip)",
} as const;

export function selector(signature: string) {
  return id(signature).slice(0, 10);
}

export function topic(signature: string) {
  return id(signature);
}

const coder = new Interface(Object.values(fragments));

export function encode(name: string, args: readonly unknown[] = []) {
  return coder.encodeFunctionData(name, [...args]);
}

export function eventTopic(name: string) {
  const event = coder.getEvent(name);
  if (!event) throw new Error(`Unknown event ${name}`);
  return event.topicHash;
}
