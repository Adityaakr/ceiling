import {Contract, Interface, JsonRpcProvider, getAddress, id} from "ethers";
import {MAINNET_LOG_WINDOW, type NoticeType} from "./constants.js";
import {isLoopback} from "./gate.js";
import type {NoticeFields} from "./message.js";

const payment = new Interface([
  "event Payment(uint256 indexed payId, address indexed payee, uint256 amount, bool approved, uint8 outcome, uint256 inputs, uint256 indexed chip)",
]);
const bought = new Interface([
  "event Bought(uint256 indexed policyId, address indexed vault, bytes32 indexed certId, uint32 limit, uint256 premium)",
]);
const settled = new Interface([
  "event Settled(uint256 indexed claimId, uint256 payout)",
]);

export const paymentTopic = id("Payment(uint256,address,uint256,bool,uint8,uint256,uint256)");
export const boughtTopic = id("Bought(uint256,address,bytes32,uint32,uint256)");
export const settledTopic = id("Settled(uint256,uint256)");

const PAID = 1;

export function logPageSize(rpcUrl: string) {
  return isLoopback(rpcUrl) ? 5_000 : MAINNET_LOG_WINDOW;
}

export function logPages(fromBlock: number, toBlock: number, size: number) {
  if (!Number.isInteger(fromBlock) || !Number.isInteger(toBlock) || fromBlock < 0 || toBlock < fromBlock) {
    throw new RangeError("Bad log range");
  }
  if (!Number.isInteger(size) || size < 1) throw new RangeError("Bad log page");
  const pages: {fromBlock: number; toBlock: number}[] = [];
  for (let start = fromBlock; start <= toBlock; start += size) {
    pages.push({fromBlock: start, toBlock: Math.min(toBlock, start + size - 1)});
  }
  return pages;
}

export interface KeeperLog {
  address: string;
  topics: string[];
  data: string;
  transactionHash: string;
}

export interface KeeperHit {
  type: NoticeType;
  fields: NoticeFields;
  processor?: string;
  circuitId?: bigint;
  vault: string;
}

export function classifyKeeperLog(log: KeeperLog, contracts: {cover?: string; claims?: string}): KeeperHit | null {
  const topic = log.topics[0]?.toLowerCase();
  if (topic === paymentTopic) {
    const parsed = payment.parseLog({topics: log.topics, data: log.data});
    if (!parsed) return null;
    const approved = Boolean(parsed.args.approved);
    const outcome = Number(parsed.args.outcome);
    if (approved || outcome !== PAID) return null;
    return {
      type: "new-payee",
      vault: getAddress(log.address),
      circuitId: parsed.args.chip as bigint,
      fields: {
        type: "new-payee",
        vault: getAddress(log.address),
        payee: getAddress(parsed.args.payee as string),
        amount: parsed.args.amount as bigint,
        payId: parsed.args.payId as bigint,
        txHash: log.transactionHash,
      },
    };
  }
  if (topic === boughtTopic && contracts.cover && getAddress(log.address) === getAddress(contracts.cover)) {
    const parsed = bought.parseLog({topics: log.topics, data: log.data});
    if (!parsed) return null;
    const vault = getAddress(parsed.args.vault as string);
    return {
      type: "cover-bought",
      vault,
      fields: {
        type: "cover-bought",
        vault,
        amount: parsed.args.premium as bigint,
        policyId: parsed.args.policyId as bigint,
        txHash: log.transactionHash,
      },
    };
  }
  if (topic === settledTopic && contracts.claims && getAddress(log.address) === getAddress(contracts.claims)) {
    const parsed = settled.parseLog({topics: log.topics, data: log.data});
    if (!parsed) return null;
    return {
      type: "claim-settled",
      vault: "",
      fields: {
        type: "claim-settled",
        vault: "0x0000000000000000000000000000000000000000",
        amount: parsed.args.payout as bigint,
        claimId: parsed.args.claimId as bigint,
        txHash: log.transactionHash,
      },
    };
  }
  return null;
}

const vaultAbi = ["function processor() view returns (address)", "function circuitId() view returns (uint256)"];
const claimsAbi = ["function claims(uint256) view returns (uint256 policyId, uint256 payId, uint32 paidCents)"];
const coverAbi = ["function policy(uint256) view returns (address vault, bytes32 certId, uint64 start, uint64 end, uint32 limit, uint32 remaining, uint256 firstPayId)"];

export async function hydrateHit(provider: JsonRpcProvider, hit: KeeperHit, contracts: {cover: string; claims: string}) {
  let vault = hit.vault;
  if (hit.type === "claim-settled") {
    const claimId = hit.fields.claimId!;
    const claim = await new Contract(contracts.claims, claimsAbi, provider).claims(claimId);
    const policy = await new Contract(contracts.cover, coverAbi, provider).policy(claim.policyId as bigint);
    vault = getAddress(policy.vault as string);
    hit.fields.vault = vault;
    hit.fields.policyId = claim.policyId as bigint;
    hit.fields.payId = claim.payId as bigint;
    hit.vault = vault;
  }
  if (hit.circuitId === undefined || !hit.processor) {
    const code = new Contract(vault, vaultAbi, provider);
    hit.processor = getAddress(await code.processor() as string);
    if (hit.circuitId === undefined) hit.circuitId = await code.circuitId() as bigint;
  }
  return hit;
}

export async function scanKeeper(options: {
  provider: JsonRpcProvider;
  rpcUrl: string;
  fromBlock: number;
  toBlock: number;
  cover: string;
  claims: string;
  vaults?: string[];
}) {
  const size = logPageSize(options.rpcUrl);
  const hits: KeeperHit[] = [];
  for (const page of logPages(options.fromBlock, options.toBlock, size)) {
    const range = {fromBlock: page.fromBlock, toBlock: page.toBlock};
    const paymentFilter = options.vaults?.length ? {...range, address: options.vaults, topics: [paymentTopic]} : {...range, topics: [paymentTopic]};
    const [payments, covers, claims] = await Promise.all([
      options.provider.getLogs(paymentFilter),
      options.provider.getLogs({...range, address: options.cover, topics: [boughtTopic]}),
      options.provider.getLogs({...range, address: options.claims, topics: [settledTopic]}),
    ]);
    for (const log of [...payments, ...covers, ...claims]) {
      const hit = classifyKeeperLog({
        address: log.address,
        topics: log.topics as string[],
        data: log.data,
        transactionHash: log.transactionHash,
      }, {cover: options.cover, claims: options.claims});
      if (hit) hits.push(await hydrateHit(options.provider, hit, {cover: options.cover, claims: options.claims}));
    }
  }
  return hits;
}
