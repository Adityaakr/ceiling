import { readFile, writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { ZeroAddress, ZeroHash, getBytes, hexlify } from "ethers";
import { compileClaims, compilePolicy, compilePricing, demoPolicy, type Chip } from "../chips/index.js";
import { certify, verify } from "./certificate.js";
import { readCircuit } from "./chain.js";

const { positionals: [command, first, second], values } = parseArgs({
  allowPositionals: true,
  options: {
    rpc: {type: "string"}, block: {type: "string"}, params: {type: "string"},
    out: {type: "string"}, "vault-codehash": {type: "string"}, netlist: {type: "string"},
  },
});
const json = async (file: string) => JSON.parse(await readFile(file, "utf8"));
const output = async (value: unknown) => {
  const body = JSON.stringify(value, null, 2) + "\n";
  if (values.out) await writeFile(values.out, body);
  else process.stdout.write(body);
};
const params = async () => values.params ? await json(values.params) : demoPolicy;
const rpc = values.rpc ?? process.env.XLAYER_RPC_URL ?? "https://rpc.xlayer.tech";
const vault = values["vault-codehash"];

async function local(file: string) {
  const raw = await json(file);
  const chip: Chip = {...raw, netlist: getBytes(raw.netlist)};
  return {chip, gates: chip.netlist.length / 7, nState: 0, processor: ZeroAddress,
    circuitImplementation: ZeroAddress, chainId: 0, block: 0, circuitId: 0};
}

if (command === "compile" && ["policy", "pricing", "claims"].includes(first)) {
  const chip = first === "policy" ? compilePolicy(await params()) :
    first === "pricing" ? compilePricing() : compileClaims();
  await output({...chip, netlist: hexlify(chip.netlist)});
} else if (command === "prove" && (values.netlist || (first && second && vault))) {
  const source = values.netlist ? await local(values.netlist) :
    await readCircuit(rpc, first, Number(second), values.block === undefined ? undefined : Number(values.block));
  await output(await certify(source, await params(), vault ?? ZeroHash));
} else if (command === "verify" && first && (values.netlist || vault)) {
  const cert = await json(first);
  const source = values.netlist ? await local(values.netlist) :
    await readCircuit(rpc, cert.processor, cert.circuitId, cert.block);
  await verify(cert, source, vault ?? ZeroHash);
  console.log("Verified P1–P6");
} else {
  console.error("Usage: compile policy|pricing|claims [--params FILE] [--out FILE]\n" +
    "       prove PROCESSOR ID --vault-codehash HASH [--block BLOCK] [--params FILE] [--out FILE]\n" +
    "       prove --netlist FILE [--params FILE] [--out FILE]\n" +
    "       verify CERT (--vault-codehash HASH | --netlist FILE)");
  process.exitCode = 1;
}
