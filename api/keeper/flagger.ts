// Execute a flagger addition or removal after the 48 hour timelock.
// The owner proposes the change. This command does not propose one.
//
//   tsx api/keeper/flagger.ts <who> [--send] [--confirm <dry-run hash>]
import { basename } from "node:path";
import { parseArgs } from "node:util";
import { getAddress } from "ethers";
import { encode, flaggerTimelockSeconds } from "./abi.js";
import { execute, rememberKeyEnv, revertReason, rpcUrl, scrub } from "./gate.js";

export async function executeFlagger(who: string, options: {
  send?: boolean;
  confirm?: string;
  rpc?: string;
  registry?: string;
  env?: NodeJS.ProcessEnv;
} = {}) {
  const account = getAddress(who);
  const env = options.env ?? process.env;
  const registry = options.registry ?? env.CEILING_FLAGS;
  if (!registry) throw new Error("Set CEILING_FLAGS to the FlagRegistry address");
  return execute([{to: getAddress(registry), data: encode("executeFlagger", [account]), label: "executeFlagger"}], {
    script: "flagger",
    rpc: rpcUrl(options.rpc ?? env.XLAYER_RPC_URL),
    send: options.send === true,
    confirm: options.confirm,
    keyEnv: "CEILING_KEEPER_KEY",
    addressEnv: "CEILING_KEEPER",
    summary: {who: account, registry: getAddress(registry), flaggerTimelockSeconds},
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
  const [who] = positionals;
  if (!who || positionals.length !== 1) {
    throw new Error("Usage: flagger.ts <who> [--send] [--confirm <dry-run hash>]");
  }
  await executeFlagger(who, {
    send: values.send, confirm: values.confirm, rpc: values.rpc, registry: values.registry,
  });
}

if (basename(process.argv[1] ?? "") === "flagger.ts") {
  main().catch(error => {
    console.error(scrub(revertReason(error)));
    process.exitCode = 1;
  });
}
