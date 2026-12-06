import type {OutcomeName} from "./money.js";

/**
 * CE-11 (`agent/src/client.ts`, the agent SDK / MCP tool) replaces `direct-vault.ts`.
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
 * CE-13 keeper flag script. The flagger key stays in that process.
 * Source 3 is Ceiling's flag desk. `evidence` is a bytes32 hash.
 */
export interface FlagScript {
  flag(who: string, source: 3, evidence: string): Promise<{txHash: string}>;
}

export interface FlagRequest {
  ticket: "CE-13";
  who: string;
  source: 3;
  evidence: string;
}

export interface FlagRecord extends FlagRequest {
  status: "not-wired" | "sent";
  txHash: string | null;
}

/** Records the flag call. With no script, nothing is sent. */
export async function recordFlag(script: FlagScript | undefined, request: FlagRequest): Promise<FlagRecord> {
  if (!script) return {...request, status: "not-wired", txHash: null};
  const result = await script.flag(request.who, request.source, request.evidence);
  return {...request, status: "sent", txHash: result.txHash};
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
    provides: "flag(payee, source 3, evidence hash) from the flagger key, after the $5 payment is Paid",
  },
] as const;
