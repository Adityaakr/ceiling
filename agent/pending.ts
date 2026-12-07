import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export interface PendingPay {
  id: string;
  payee: string;
  amountCents: number;
  memo: string;
  dryRunHash: string;
  vault: string;
  chainId: number;
  createdAt: string;
}

/** Directory shared by the MCP server and `ceiling approve`. Never returned to the model. */
export function pendingDirectory(configPath: string): string {
  const override = process.env.CEILING_PENDING_DIR;
  if (typeof override === "string" && override.length > 0) return override;
  return join(dirname(configPath), "ceiling-pending");
}

export function savePending(dir: string, action: Omit<PendingPay, "id" | "createdAt">): PendingPay {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const id = randomBytes(16).toString("hex");
  const record: PendingPay = { ...action, id, createdAt: new Date().toISOString() };
  const path = join(dir, `${id}.json`);
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(record)}\n`, { mode: 0o600 });
  renameSync(tmp, path);
  return record;
}

export function loadPending(dir: string, id: string): PendingPay {
  if (!/^[0-9a-f]{32}$/.test(id)) throw new Error("Unknown pending action");
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(join(dir, `${id}.json`), "utf8"));
  } catch {
    throw new Error("Unknown pending action");
  }
  if (!parsed || typeof parsed !== "object") throw new Error("Unknown pending action");
  const record = parsed as PendingPay;
  if (record.id !== id || typeof record.payee !== "string" || typeof record.dryRunHash !== "string") {
    throw new Error("Unknown pending action");
  }
  if (!Number.isSafeInteger(record.amountCents) || record.amountCents < 1) {
    throw new Error("Unknown pending action");
  }
  return record;
}

export function removePending(dir: string, id: string): void {
  if (!/^[0-9a-f]{32}$/.test(id)) throw new Error("Unknown pending action");
  rmSync(join(dir, `${id}.json`));
}
