import {confirmedTargets, type FlagDesk} from "./flag-desk.js";
import type {OutcomeName} from "./money.js";

/**
 * Stand-in for the vault transport.
 * TODO(CE-11, #7): replace directVault().pay with Vault.pay(payee, amountCents, memo) from agent/client.ts.
 * `amountBaseUnits` is 6-decimal USDT0. `memo` is the UTF-8 label the vault stores as bytes32.
 * The tool returns the vault's own outcome. It must not log a key.
 */
export interface CeilingPayTool {
  pay(input: {payee: string; amountBaseUnits: bigint; memo: string}): Promise<PayResult>;
}

export interface PayResult {
  payId: bigint;
  payee: string;
  outcome: OutcomeName;
  amountBaseUnits: bigint;
  memo: string;
  txHash: string;
  inputs: bigint;
}

export interface RecordedPayment {
  payId: bigint;
  payee: string;
  outcome: OutcomeName;
  amountBaseUnits: bigint;
  memo: string;
  txHash: string | null;
  inputs: bigint | null;
}

export interface PoolNumbers {
  address: string;
  totalAssets: bigint;
  locked: bigint;
}

export interface VaultSnapshot {
  vault: string;
  agent: string;
  payments: RecordedPayment[];
  spentCents: bigint;
  spentNewCents: bigint;
  vaultBalance: bigint;
  payeeBalance: bigint;
  payeeAllowed: boolean;
  pool: PoolNumbers | null;
}

/**
 * What the demo needs from a vault until CE-11 lands.
 * `pay` is the SDK/MCP seam. The snapshot is how this rehearsal stays idempotent.
 */
export interface DemoVault {
  snapshot(payee: string): Promise<VaultSnapshot>;
  pay: CeilingPayTool["pay"];
}

/**
 * CE-13 keeper flag script. Flagger keys stay in that process.
 * The script is not given an address: the desk's evidence list is the only target set.
 * Source 3 is Ceiling's flag desk. `evidence` is a bytes32 hash.
 */
export interface FlagScript {
  flag(input: {flagger: string; source: 3; evidence: string}): Promise<{txHash: string}>;
}

export interface FlagRecord {
  ticket: "CE-13";
  status: "not-wired" | "sent";
  source: 3;
  evidence: string;
  threshold: 2;
  flaggers: string[];
  targets: string[];
  flagged: string[];
  txHashes: string[];
}

/** Two distinct flaggers confirm the desk's own list. With no script, nothing is sent. */
export async function recordFlag(script: FlagScript | undefined, desk: FlagDesk, evidence: string): Promise<FlagRecord> {
  const record: FlagRecord = {
    ticket: "CE-13",
    status: "not-wired",
    source: 3,
    evidence,
    threshold: desk.threshold,
    flaggers: [...desk.flaggers],
    targets: [...desk.targets],
    flagged: [],
    txHashes: [],
  };
  if (!script) return record;
  for (const flagger of desk.flaggers) {
    const result = await script.flag({flagger, source: 3, evidence});
    record.txHashes.push(result.txHash);
  }
  record.status = "sent";
  record.flagged = [...confirmedTargets(desk, desk.flaggers)];
  return record;
}

export const pendingWiring = [
  {
    ticket: "CE-11",
    module: "agent/src/client.ts",
    replaces: "agent/demo/direct-vault.ts pay()",
    provides: "SDK and MCP vault.pay(payee, amountBaseUnits, memo) returning txHash, payId, and outcome",
  },
  {
    ticket: "CE-13",
    module: "keeper flag script",
    replaces: "recordFlag() with no script",
    provides: "two distinct flaggers confirm the desk evidence list (threshold 2, source 3); the target is not taken from the page",
  },
] as const;
