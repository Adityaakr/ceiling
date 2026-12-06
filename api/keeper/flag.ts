// Flag a payee. Dry-run unless --send is set.
//
//   tsx api/keeper/flag.ts <who> <source> <evidenceFile> [--send] [--confirm <dry-run hash>]
//
// evidence = keccak256 of the raw evidence file bytes.
// Source 1 is a GoPlus address-security response. One call is one flagger confirmation.
// flaggedAt stays unset until a second listed flagger confirms. CEILING_FLAGGER_2 is that flagger.
// Changing the flagger set is a 48 hour timelock; this command does not propose flaggers.
import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import { parseArgs } from "node:util";
import { getAddress, keccak256 } from "ethers";
import { confirmationsRequired, encode, flaggerTimelockSeconds } from "./abi.js";
import { execute, rememberKeyEnv, revertReason, rpcUrl, scrub } from "./gate.js";

export async function evidenceHash(evidenceFile: string) {
  return keccak256(await readFile(evidenceFile));
}

export function flaggerAccount(slot: number) {
  if (slot === 1) return {keyEnv: "CEILING_FLAGGER_KEY", addressEnv: "CEILING_FLAGGER"};
  if (slot === 2) return {keyEnv: "CEILING_FLAGGER_2_KEY", addressEnv: "CEILING_FLAGGER_2"};
  throw new Error("flagger must be 1 or 2");
}

export async function flag(who: string, source: number, evidenceFile: string, options: {
  send?: boolean;
  confirm?: string;
  rpc?: string;
  registry?: string;
  flagger?: number;
  env?: NodeJS.ProcessEnv;
} = {}) {
  if (source !== 1 && source !== 2 && source !== 3) throw new Error("source must be 1, 2, or 3");
  const flagger = flaggerAccount(options.flagger ?? 1);
  const payee = getAddress(who);
  if (payee === getAddress("0x0000000000000000000000000000000000000000")) throw new Error("Set who to a non-zero address");
  const env = options.env ?? process.env;
  const registry = options.registry ?? env.CEILING_FLAGS;
  if (!registry) throw new Error("Set CEILING_FLAGS to the FlagRegistry address");
  const evidence = await evidenceHash(evidenceFile);
  const data = encode("flag", [payee, source, evidence]);
  return execute([{to: getAddress(registry), data, label: "flag"}], {
    script: "flag",
    rpc: rpcUrl(options.rpc ?? env.XLAYER_RPC_URL),
    send: options.send === true,
    confirm: options.confirm,
    keyEnv: flagger.keyEnv,
    addressEnv: flagger.addressEnv,
    summary: {
      who: payee, source, evidence, evidenceFile, registry: getAddress(registry),
      flagger: options.flagger ?? 1, confirmationsRequired, flaggerTimelockSeconds,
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
      registry: {type: "string"},
      flagger: {type: "string", default: "1"},
    },
  });
  const [who, sourceText, evidenceFile] = positionals;
  if (!who || !sourceText || !evidenceFile || !/^[123]$/.test(sourceText) || !/^[12]$/.test(values.flagger ?? "")) {
    throw new Error("Usage: flag.ts <who> <source> <evidenceFile> [--flagger 1|2] [--send] [--confirm <dry-run hash>]");
  }
  await flag(who, Number(sourceText), evidenceFile, {
    send: values.send,
    confirm: values.confirm,
    rpc: values.rpc,
    registry: values.registry,
    flagger: Number(values.flagger),
  });
}

if (basename(process.argv[1] ?? "") === "flag.ts") {
  main().catch(error => {
    console.error(scrub(revertReason(error)));
    process.exitCode = 1;
  });
}
