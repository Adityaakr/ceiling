// Flag a payee. Dry-run unless --send is set.
//
//   tsx api/keeper/flag.ts <who> <source> <evidenceFile> [--send] [--confirm <dry-run hash>]
//
// evidence = keccak256 of the raw evidence file bytes.
// Source 1 is a GoPlus address-security response. The flagger key is CEILING_FLAGGER_KEY.
import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import { parseArgs } from "node:util";
import { Interface, getAddress, keccak256 } from "ethers";
import { execute, rememberKeyEnv, revertReason, rpcUrl, scrub } from "./gate.js";

const flagInterface = new Interface(["function flag(address who, uint8 source, bytes32 evidence)"]);

export async function evidenceHash(evidenceFile: string) {
  return keccak256(await readFile(evidenceFile));
}

export async function flag(who: string, source: number, evidenceFile: string, options: {
  send?: boolean;
  confirm?: string;
  rpc?: string;
  registry?: string;
  env?: NodeJS.ProcessEnv;
} = {}) {
  if (!Number.isInteger(source) || source < 1 || source > 255) {
    throw new Error("source must be an integer from 1 to 255");
  }
  const payee = getAddress(who);
  if (payee === getAddress("0x0000000000000000000000000000000000000000")) throw new Error("Set who to a non-zero address");
  const env = options.env ?? process.env;
  const registry = options.registry ?? env.CEILING_FLAGS;
  if (!registry) throw new Error("Set CEILING_FLAGS to the FlagRegistry address");
  const evidence = await evidenceHash(evidenceFile);
  const data = flagInterface.encodeFunctionData("flag", [payee, source, evidence]);
  return execute([{to: getAddress(registry), data, label: "flag"}], {
    script: "flag",
    rpc: rpcUrl(options.rpc ?? env.XLAYER_RPC_URL),
    send: options.send === true,
    confirm: options.confirm,
    keyEnv: "CEILING_FLAGGER_KEY",
    addressEnv: "CEILING_FLAGGER",
    summary: {who: payee, source, evidence, evidenceFile, registry: getAddress(registry)},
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
  const [who, sourceText, evidenceFile] = positionals;
  if (!who || !sourceText || !evidenceFile || !/^[0-9]+$/.test(sourceText)) {
    throw new Error("Usage: flag.ts <who> <source> <evidenceFile> [--send] [--confirm <dry-run hash>]");
  }
  await flag(who, Number(sourceText), evidenceFile, {
    send: values.send,
    confirm: values.confirm,
    rpc: values.rpc,
    registry: values.registry,
  });
}

if (basename(process.argv[1] ?? "") === "flag.ts") {
  main().catch(error => {
    console.error(scrub(revertReason(error)));
    process.exitCode = 1;
  });
}
