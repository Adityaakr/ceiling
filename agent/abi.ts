import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const cache = new Map<string, readonly object[]>();

/** Load a Foundry ABI from contracts/out, falling back to committed ABI snapshots in agent/abis. */
export function contractAbi(name: string): readonly object[] {
  const cached = cache.get(name);
  if (cached) return cached;
  const candidates = [
    join(repoRoot, "contracts", "out", `${name}.sol`, `${name}.json`),
    join(repoRoot, "agent", "abis", `${name}.json`),
  ];
  let parsed: { abi?: unknown } | undefined;
  let lastError: unknown;
  for (const path of candidates) {
    try {
      parsed = JSON.parse(readFileSync(path, "utf8")) as { abi?: unknown };
      break;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT") {
        lastError = error;
        continue;
      }
      throw error;
    }
  }
  if (!parsed) {
    if (lastError) throw new Error(`Missing ${name} ABI. Run: forge build --root contracts`);
    throw new Error(`Missing ${name} ABI. Run: forge build --root contracts`);
  }
  if (!Array.isArray(parsed.abi)) throw new Error(`Missing ${name} ABI. Run: forge build --root contracts`);
  const abi = parsed.abi as object[];
  cache.set(name, abi);
  return abi;
}
