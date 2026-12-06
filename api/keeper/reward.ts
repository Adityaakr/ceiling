// Pull the caller's own challenge reward. withdrawReward() has no recipient.
//
//   tsx api/keeper/reward.ts [--send] [--confirm <dry-run hash>]
import { basename } from "node:path";
import { parseArgs } from "node:util";
import { getAddress } from "ethers";
import { encode } from "./abi.js";
import { execute, rememberKeyEnv, revertReason, rpcUrl, scrub } from "./gate.js";

export async function withdrawReward(options: {
  send?: boolean;
  confirm?: string;
  rpc?: string;
  registry?: string;
  env?: NodeJS.ProcessEnv;
} = {}) {
  const env = options.env ?? process.env;
  const registry = options.registry ?? env.CEILING_REGISTRY;
  if (!registry) throw new Error("Set CEILING_REGISTRY to the CertificateRegistry address");
  return execute([{to: getAddress(registry), data: encode("withdrawReward"), label: "withdrawReward"}], {
    script: "reward",
    rpc: rpcUrl(options.rpc ?? env.XLAYER_RPC_URL),
    send: options.send === true,
    confirm: options.confirm,
    keyEnv: "CEILING_CHALLENGER_KEY",
    addressEnv: "CEILING_CHALLENGER",
    summary: {registry: getAddress(registry)},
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
      registry: {type: "string"},
    },
  });
  if (positionals.length !== 0) {
    throw new Error("Usage: reward.ts [--send] [--confirm <dry-run hash>]");
  }
  await withdrawReward({
    send: values.send, confirm: values.confirm, rpc: values.rpc, registry: values.registry,
  });
}

if (basename(process.argv[1] ?? "") === "reward.ts") {
  main().catch(error => {
    console.error(scrub(revertReason(error)));
    process.exitCode = 1;
  });
}
