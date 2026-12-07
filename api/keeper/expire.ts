// Release cover that is past its claim window. Dry-run unless --send is set.
//
//   tsx api/keeper/expire.ts [--send] [--confirm <dry-run hash>]
//
// A policy is included when end is set, block time is at least end + CLAIM_WINDOW,
// and remaining is still above zero. Anyone can send expire. CEILING_KEEPER_KEY is the sender.
import { basename } from "node:path";
import { parseArgs } from "node:util";
import { Contract, getAddress } from "ethers";
import { encode } from "./abi.js";
import { connect, emit, execute, rememberKeyEnv, resolveMode, revertReason, rpcUrl, scrub } from "./gate.js";
const coverAbi = [
  "function policyCount() view returns (uint256)",
  "function CLAIM_WINDOW() view returns (uint256)",
  "function pool() view returns (address)",
  "function policy(uint256) view returns (address vault, bytes32 certId, uint64 start, uint64 end, uint32 limit, uint32 remaining, uint256 firstPayId)",
];
const poolAbi = ["function claimsDesk() view returns (address)"];
const claimsAbi = ["function hasOpenClaim(uint256) view returns (bool)"];

export function isExpirable(policy: {end: bigint; remaining: bigint}, now: bigint, claimWindow: bigint, hasOpenClaim = false) {
  return policy.end !== 0n && now >= policy.end + claimWindow && policy.remaining > 0n && !hasOpenClaim;
}

export async function expirablePolicies(rpc: string, coverAddress: string) {
  const {provider, chainId} = await connect(rpc);
  try {
    const cover = new Contract(getAddress(coverAddress), coverAbi, provider);
    const [count, claimWindow, poolAddress, block] = await Promise.all([
      cover.policyCount() as Promise<bigint>,
      cover.CLAIM_WINDOW() as Promise<bigint>,
      cover.pool() as Promise<string>,
      provider.getBlock("latest"),
    ]);
    if (!block) throw new Error("Missing latest block");
    const pool = new Contract(getAddress(poolAddress), poolAbi, provider);
    const claimsAddress = await pool.claimsDesk() as string;
    const claims = claimsAddress !== "0x0000000000000000000000000000000000000000"
      ? new Contract(getAddress(claimsAddress), claimsAbi, provider)
      : undefined;
    const now = BigInt(block.timestamp);
    const policies = [];
    for (let policyId = 1n; policyId <= count; policyId++) {
      const item = await cover.policy(policyId);
      const policy = {end: item.end as bigint, remaining: item.remaining as bigint};
      if (!isExpirable(policy, now, claimWindow)) continue;
      if (claims && await claims.hasOpenClaim(policyId) as boolean) continue;
      policies.push({
        policyId: policyId.toString(),
        vault: getAddress(item.vault),
        end: policy.end.toString(),
        remaining: policy.remaining.toString(),
      });
    }
    return {chainId, now, claimWindow, policies};
  } finally {
    provider.destroy();
  }
}

export async function expire(options: {
  send?: boolean;
  confirm?: string;
  rpc?: string;
  cover?: string;
  env?: NodeJS.ProcessEnv;
} = {}) {
  const env = options.env ?? process.env;
  const coverAddress = options.cover ?? env.CEILING_COVER;
  if (!coverAddress) throw new Error("Set CEILING_COVER to the CoverDesk address");
  const rpc = rpcUrl(options.rpc ?? env.XLAYER_RPC_URL);
  const found = await expirablePolicies(rpc, coverAddress);
  const summary = {
    cover: getAddress(coverAddress),
    blockTimestamp: found.now.toString(),
    claimWindow: found.claimWindow.toString(),
    policies: found.policies,
  };
  if (found.policies.length === 0) {
    const mode = options.send ? resolveMode({send: true, confirm: options.confirm, rpc}, env) : "dry-run";
    const report = {...summary, script: "expire", mode, chainId: found.chainId.toString(), transactions: []};
    emit(report);
    return report;
  }
  const calls = found.policies.map(policy => ({
    to: getAddress(coverAddress),
    data: encode("expire", [BigInt(policy.policyId)]),
    label: `expire ${policy.policyId}`,
  }));
  return execute(calls, {
    script: "expire",
    rpc,
    send: options.send === true,
    confirm: options.confirm,
    keyEnv: "CEILING_KEEPER_KEY",
    addressEnv: "CEILING_KEEPER",
    summary,
    env,
  });
}

async function main() {
  rememberKeyEnv();
  const {positionals, values} = parseArgs({
    allowPositionals: true,
    options: {
      send: {type: "boolean", default: false},
      confirm: {type: "string"},
      rpc: {type: "string"},
      cover: {type: "string"},
    },
  });
  if (positionals.length !== 0) throw new Error("Usage: expire.ts [--send] [--confirm <dry-run hash>]");
  await expire({send: values.send, confirm: values.confirm, rpc: values.rpc, cover: values.cover});
}

if (basename(process.argv[1] ?? "") === "expire.ts") {
  main().catch(error => {
    console.error(scrub(revertReason(error)));
    process.exitCode = 1;
  });
}
