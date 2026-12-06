import {chmod, readFile, rename, stat, writeFile} from "node:fs/promises";
import {dirname, join} from "node:path";
import {randomBytes} from "node:crypto";

export interface JournalNotice {
  key: string;
  type: string;
  id: string;
  ref: string;
  to: string;
  payloadHash: string;
  status: "sent" | "fallback" | "sealed";
  txHash?: string;
  inboxIndex?: string;
  label?: string;
  contentKey?: string;
  at: string;
}

export interface Journal {
  v: 1;
  notices: Record<string, JournalNotice>;
  cursor?: {payment?: string; cover?: string; claim?: string};
}

const empty = (): Journal => ({v: 1, notices: {}});

async function tighten(path: string) {
  await chmod(path, 0o600);
}

export async function readJournal(path: string): Promise<Journal> {
  try {
    const parsed = JSON.parse(await readFile(path, "utf8")) as Journal;
    if (parsed.v !== 1 || !parsed.notices || typeof parsed.notices !== "object") throw new Error("Bad notice journal");
    return parsed;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return empty();
    throw error;
  }
}

export async function writeJournal(path: string, journal: Journal) {
  const tmp = join(dirname(path), `.notice-${randomBytes(6).toString("hex")}.tmp`);
  await writeFile(tmp, `${JSON.stringify(journal, null, 2)}\n`, {mode: 0o600, flag: "wx"});
  await tighten(tmp);
  await rename(tmp, path);
  await tighten(path);
}

export async function journalMode(path: string) {
  return (await stat(path)).mode & 0o777;
}
