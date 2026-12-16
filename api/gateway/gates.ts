import { readFileSync } from "node:fs";

const cert = JSON.parse(
  readFileSync(new URL("../../deployments/xlayer-mainnet-cert.json", import.meta.url), "utf8"),
) as { gates?: unknown };
if (typeof cert.gates !== "number") throw new Error("deployments/xlayer-mainnet-cert.json has no gate count");

/** NAND count of the mainnet policy chip #3, read from its recorded certificate. */
export const POLICY_GATES: number = cert.gates;
