import {readFile, rename, writeFile} from "node:fs/promises";
import type {Policy} from "../../chips/index.js";

export interface Job {
  id: string;
  key: string;
  owner: string;
  payer: string;
  netlistHash: string;
  params: Policy;
  gates: number;
  fee: string;
  paymentTx: string;
  scheme: "exact" | "usdt0";
  register: boolean;
  status: "paid" | "taping" | "taped" | "registered" | "signed" | "refunded" | "failed";
  day: string;
  createdAt: string;
  tapeoutTx?: string;
  circuitId?: string;
  transferTx?: string;
  certId?: string;
  signature?: string;
  registerTx?: string;
  valid?: boolean;
  certificateJson?: string;
  refundTx?: string;
  spentWei?: string;
  error?: string;
}

export interface JournalData {
  jobs: Record<string, Job>;
  byKey: Record<string, string>;
  spendWei: Record<string, string>;
  ownerDay: Record<string, number>;
}

export function emptyJournal(): JournalData {
  return {jobs: {}, byKey: {}, spendWei: {}, ownerDay: {}};
}

export interface JournalStore {
  update(fn: (data: JournalData) => Promise<void> | void): Promise<void>;
  read(): Promise<JournalData>;
}

export function memoryJournal(initial: JournalData = emptyJournal()): JournalStore {
  let current = initial;
  let tail = Promise.resolve();
  return {
    async update(fn) {
      const run = tail.then(async () => {
        await fn(current);
      });
      tail = run.then(() => undefined, () => undefined);
      await run;
    },
    async read() {
      return current;
    },
  };
}

export function fileJournal(path: string): JournalStore {
  let tail = Promise.resolve();
  async function load(): Promise<JournalData> {
    try {
      const parsed = JSON.parse(await readFile(path, "utf8")) as JournalData;
      if (!parsed || typeof parsed !== "object" || !parsed.jobs || !parsed.byKey) {
        throw new Error("Tape-out journal is unreadable");
      }
      return parsed;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return emptyJournal();
      throw error;
    }
  }
  async function save(data: JournalData) {
    const next = `${path}.tmp`;
    await writeFile(next, JSON.stringify(data, null, 2) + "\n", {mode: 0o600});
    await rename(next, path);
  }
  return {
    async update(fn) {
      const run = tail.then(async () => {
        const data = await load();
        await fn(data);
        await save(data);
      });
      tail = run.then(() => undefined, () => undefined);
      await run;
    },
    read: load,
  };
}
