import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const cache = new Map<string, readonly object[]>();

/** Load a Foundry ABI from contracts/out. Run `forge build --root contracts` first. */
export function contractAbi(name: string): readonly object[] {
  const cached = cache.get(name);
  if (cached) return cached;
  const path = join(repoRoot, "contracts", "out", `${name}.sol`, `${name}.json`);
  let parsed: { abi?: unknown };
  try {
    parsed = JSON.parse(readFileSync(path, "utf8")) as { abi?: unknown };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") throw new Error(`Missing ${name} ABI. Run: forge build --root contracts`);
    throw error;
  }
  if (!Array.isArray(parsed.abi)) throw new Error(`Missing ${name} ABI. Run: forge build --root contracts`);
  const abi = parsed.abi as object[];
  cache.set(name, abi);
  return abi;
}
