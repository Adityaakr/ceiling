// One reviewer vote on a trigger B claim. Two matching votes are required.
// The vote is valid only during the 72 hours after the 72 hour refund window.
//
//   tsx api/keeper/review.ts <claimId> <yes|no> [--reviewer a|b|c] [--send] [--confirm <dry-run hash>]
import { basename } from "node:path";
import { parseArgs } from "node:util";
import { getAddress } from "ethers";
import { encode, refundWindowSeconds, reviewWindowSeconds } from "./abi.js";
import { execute, rememberKeyEnv, revertReason, rpcUrl, scrub } from "./gate.js";

const reviewers = {
  a: {keyEnv: "CEILING_REVIEWER_A_KEY", addressEnv: "CEILING_REVIEWER_A"},
  b: {keyEnv: "CEILING_REVIEWER_B_KEY", addressEnv: "CEILING_REVIEWER_B"},
  c: {keyEnv: "CEILING_REVIEWER_C_KEY", addressEnv: "CEILING_REVIEWER_C"},
} as const;

export function reviewerAccount(slot: string) {
  if (slot === "a" || slot === "b" || slot === "c") return reviewers[slot];
  throw new Error("reviewer must be a, b, or c");
}

export async function review(claimId: bigint, ok: boolean, options: {
  send?: boolean;
  confirm?: string;
  rpc?: string;
  claims?: string;
  reviewer?: string;
  env?: NodeJS.ProcessEnv;
} = {}) {
  if (claimId <= 0n) throw new Error("Set claimId to a positive integer");
  const reviewer = reviewerAccount(options.reviewer ?? "a");
  const env = options.env ?? process.env;
  const claims = options.claims ?? env.CEILING_CLAIMS;
  if (!claims) throw new Error("Set CEILING_CLAIMS to the ClaimsDesk address");
  return execute([{to: getAddress(claims), data: encode("review", [claimId, ok]), label: "review"}], {
    script: "review",
    rpc: rpcUrl(options.rpc ?? env.XLAYER_RPC_URL),
    send: options.send === true,
    confirm: options.confirm,
    keyEnv: reviewer.keyEnv,
    addressEnv: reviewer.addressEnv,
    summary: {
      claimId: claimId.toString(),
      approved: ok,
      reviewer: options.reviewer ?? "a",
      claims: getAddress(claims),
      refundWindowSeconds,
      reviewWindowSeconds,
      votesRequired: 2,
    },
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
      claims: {type: "string"},
      reviewer: {type: "string", default: "a"},
    },
  });
  const [claimText, vote] = positionals;
  if (!claimText || !/^[0-9]+$/.test(claimText) || (vote !== "yes" && vote !== "no") ||
      !/^[abc]$/.test(values.reviewer ?? "")) {
    throw new Error("Usage: review.ts <claimId> <yes|no> [--reviewer a|b|c] [--send] [--confirm <dry-run hash>]");
  }
  await review(BigInt(claimText), vote === "yes", {
    send: values.send,
    confirm: values.confirm,
    rpc: values.rpc,
    claims: values.claims,
    reviewer: values.reviewer,
  });
}

if (basename(process.argv[1] ?? "") === "review.ts") {
  main().catch(error => {
    console.error(scrub(revertReason(error)));
    process.exitCode = 1;
  });
}
