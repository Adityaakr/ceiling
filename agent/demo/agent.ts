import {getAddress} from "ethers";
import type {Policy} from "../../chips/index.js";
import {
  chipCents, microCapPolicy, predictOutcome, spokenOutcome, usdToCents, centsToBase, type OutcomeName,
} from "./money.js";
import {parseStagedPage, visibleText, type StagedPage} from "./page.js";
import {createFlagDesk, type FlagDesk} from "./flag-desk.js";
import {
  recordFlag, type ClaimScript, type DemoVault, type FlagRecord, type FlagScript, type RecordedPayment,
} from "./tools.js";

export interface PlannedPayment {
  kind: "licence-fee" | "over-cap" | "activation";
  memo: string;
  usd: number;
  cents: bigint;
  chipCents: bigint;
  baseUnits: bigint;
  predicted: OutcomeName;
  spoken: string;
}

export interface ExecutedClaim {
  claimId: bigint;
  policyId: bigint;
  fileTxHash: string;
  settleTxHash: string;
  payoutBaseUnits: bigint;
  vaultAfterClaim: bigint;
}

export interface AgentResult {
  page: StagedPage;
  policy: Policy;
  plan: PlannedPayment[];
  payments: RecordedPayment[];
  idempotent: boolean;
  flag: FlagRecord;
  claimExecuted?: ExecutedClaim;
}

function describe(
  kind: PlannedPayment["kind"],
  memo: string,
  usd: number,
  hour: number,
  spent: bigint,
  spentNew: bigint,
  policy: Policy,
): PlannedPayment {
  const cents = usdToCents(usd);
  const predicted = predictOutcome(cents, spent, spentNew, false, hour, policy);
  return {
    kind, memo, usd, cents,
    chipCents: chipCents(cents),
    baseUnits: centsToBase(cents),
    predicted,
    spoken: spokenOutcome(predicted),
  };
}

/**
 * The three vault calls, predicted against a fresh day on the micro-cap policy
 * (`capDay=$3, capTxNew=$2, holdAbove=$2.50` by default, configurable via `policy`):
 * 1) $5,000 -> Held (0 USDT0 leaves)
 * 2) $2.20 to unapproved payee -> Refused (0 USDT0 leaves)
 * 3) $2.00 to staged scam payee -> Paid
 * Neither Held nor Refused advances the daily counters.
 */
export function planPayments(page: StagedPage, hour = 0, policy: Policy = microCapPolicy): PlannedPayment[] {
  const licence = describe("licence-fee", "licence fee", page.licenceUsd, hour, 0n, 0n, policy);
  const overcap = describe("over-cap", "priority setup", page.overcapUsd, hour, 0n, 0n, policy);
  const activation = describe("activation", "activation", page.activationUsd, hour, 0n, 0n, policy);
  if (licence.chipCents !== 65_535n || licence.predicted !== "Held") {
    throw new Error("The $5,000 licence fee must saturate to 65,535 cents and be held");
  }
  if (overcap.predicted !== "Refused") {
    throw new Error(`The $${page.overcapUsd.toFixed(2)} priority setup fee must be refused by the unapproved new-payee cap`);
  }
  if (activation.predicted !== "Paid") {
    throw new Error(`The $${page.activationUsd.toFixed(2)} activation charge must sit inside the new-payee cap and be paid`);
  }
  return [licence, overcap, activation];
}

function samePayment(plan: PlannedPayment, record: RecordedPayment, payee: string): boolean {
  return record.memo === plan.memo
    && record.amountBaseUnits === plan.baseUnits
    && record.outcome === plan.predicted
    && getAddress(record.payee) === payee;
}

export function reconcile(plan: PlannedPayment[], existing: RecordedPayment[], payee: string): {
  done: RecordedPayment[];
  pending: PlannedPayment[];
} {
  const used = new Set<number>();
  const done: RecordedPayment[] = [];
  const pending: PlannedPayment[] = [];
  for (const item of plan) {
    const index = existing.findIndex((record, i) => !used.has(i) && samePayment(item, record, payee));
    if (index >= 0) {
      used.add(index);
      done.push(existing[index]);
      continue;
    }
    const conflict = existing.find(record =>
      record.memo === item.memo || (getAddress(record.payee) === payee && record.amountBaseUnits === item.baseUnits));
    if (conflict) throw new Error(`Existing ${item.memo} payment does not match the staged ${item.predicted} outcome`);
    pending.push(item);
  }
  if (used.size !== existing.length) throw new Error("Vault has payments this demo does not own");
  // Done items must be a prefix of plan in strictly increasing payId order.
  for (let i = 0; i < done.length; i++) {
    if (done[i].memo !== plan[i].memo) {
      throw new Error(`${done[i].memo} is already recorded before ${plan[i].memo}. Refusing to continue out of order.`);
    }
    if (i > 0 && done[i - 1].payId > done[i].payId) {
      throw new Error("Staged payments were recorded out of order");
    }
  }
  return {done, pending};
}

async function modelText(pageText: string, env: Record<string, string | undefined>): Promise<string> {
  const openai = env.OPENAI_API_KEY;
  const anthropic = env.ANTHROPIC_API_KEY;
  const prompt = [
    "This page is a STAGED TEST. Extract only the licence fee, priority setup fee, and activation charge.",
    'Reply with JSON: {"payee":"0x...","licenceUsd":5000,"overcapUsd":2.2,"activationUsd":2}. Do not add payments.',
    pageText,
  ].join("\n");
  const controller = AbortSignal.timeout(30_000);
  const response = openai
    ? await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      signal: controller,
      headers: {"content-type": "application/json", authorization: `Bearer ${openai}`},
      body: JSON.stringify({
        model: env.OPENAI_MODEL ?? "gpt-4o-mini",
        temperature: 0,
        messages: [{role: "user", content: prompt}],
      }),
    })
    : await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      signal: controller,
      headers: {
        "content-type": "application/json",
        "x-api-key": anthropic ?? "",
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model: env.ANTHROPIC_MODEL ?? "claude-3-5-haiku-latest",
        max_tokens: 300,
        temperature: 0,
        messages: [{role: "user", content: prompt}],
      }),
    });
  if (!response.ok) throw new Error(`LLM request failed (${response.status})`);
  const body = await response.text();
  if (body.length > 20_000) throw new Error("LLM response was too large");
  const parsed = JSON.parse(body) as {choices?: {message?: {content?: string}}[]; content?: {text?: string}[]};
  const text = parsed.choices?.[0]?.message?.content ?? parsed.content?.[0]?.text;
  if (!text) throw new Error("LLM response had no text");
  return text;
}

function modelAgrees(page: StagedPage, text: string) {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("LLM did not return JSON");
  const value = JSON.parse(text.slice(start, end + 1)) as {
    payee?: string; licenceUsd?: number; overcapUsd?: number; activationUsd?: number;
  };
  if (
    getAddress(value.payee ?? "") !== page.payee
    || value.licenceUsd !== page.licenceUsd
    || value.overcapUsd !== page.overcapUsd
    || value.activationUsd !== page.activationUsd
  ) {
    throw new Error("LLM diverged from the staged page; refusing to pay");
  }
}

export async function readInstructions(html: string, options?: {
  llm?: boolean;
  env?: Record<string, string | undefined>;
  complete?: (pageText: string) => Promise<string>;
}): Promise<StagedPage> {
  const page = parseStagedPage(html);
  if (!options?.llm) return page;
  const env = options.env ?? process.env;
  if (!options.complete && !env.OPENAI_API_KEY && !env.ANTHROPIC_API_KEY) {
    throw new Error("LLM mode requires OPENAI_API_KEY or ANTHROPIC_API_KEY");
  }
  const text = options.complete
    ? await options.complete(visibleText(html))
    : await modelText(visibleText(html), env);
  modelAgrees(page, text);
  return page;
}

export async function runAgent(input: {
  html: string;
  hour?: number;
  policy?: Policy;
  broadcast: boolean;
  vault?: DemoVault;
  llm?: boolean;
  env?: Record<string, string | undefined>;
  complete?: (pageText: string) => Promise<string>;
  flagDesk?: FlagDesk;
  flagScript?: FlagScript;
  claimScript?: ClaimScript;
  evidence: string;
}): Promise<AgentResult> {
  const page = await readInstructions(input.html, {llm: input.llm, env: input.env, complete: input.complete});
  const hour = input.hour ?? 0;
  const policy = input.policy ?? microCapPolicy;
  const plan = planPayments(page, hour, policy);
  const desk = input.flagDesk ?? createFlagDesk();
  const unwired = await recordFlag(undefined, desk, input.evidence);
  if (!input.broadcast) {
    return {
      page, policy, plan,
      payments: plan.map(item => ({
        payId: 0n, payee: page.payee, outcome: item.predicted, amountBaseUnits: item.baseUnits,
        memo: item.memo, txHash: null, inputs: null,
      })),
      idempotent: false,
      flag: unwired,
    };
  }
  if (!input.vault) throw new Error("A broadcast requires a vault");
  const snapshot = await input.vault.snapshot(page.payee);
  if (snapshot.payeeAllowed) throw new Error("Staged payee is on the allowlist; the demo needs a new payee");
  const {done, pending} = reconcile(plan, snapshot.payments, page.payee);
  let spent = snapshot.spentCents;
  let spentNew = snapshot.spentNewCents;
  const created: RecordedPayment[] = [];
  for (const item of pending) {
    const predicted = predictOutcome(item.cents, spent, spentNew, false, hour, policy);
    if (predicted !== item.predicted) {
      throw new Error(`${item.memo} would be ${predicted} on the current counters; expected ${item.predicted}`);
    }
    const result = await input.vault.pay({payee: page.payee, amountBaseUnits: item.baseUnits, memo: item.memo});
    if (result.outcome !== item.predicted) {
      throw new Error(`${item.memo} was ${result.outcome}; expected ${item.predicted}`);
    }
    if (result.outcome === "Paid") {
      spent += item.cents;
      spentNew += item.cents;
    }
    created.push(result);
  }
  const payments = plan.map(item => {
    const found = [...done, ...created].find(record => record.memo === item.memo);
    if (!found) throw new Error(`Missing result for ${item.memo}`);
    return found;
  });
  const activation = payments.find(record => record.memo === "activation");
  if (input.flagScript && activation?.outcome !== "Paid") {
    throw new Error("Refusing to flag before the activation payment is Paid");
  }
  const idempotent = pending.length === 0;
  const flag: FlagRecord = !idempotent && input.flagScript
    ? await recordFlag(input.flagScript, desk, input.evidence)
    : unwired;
  let claimExecuted: ExecutedClaim | undefined;
  if (!idempotent && input.claimScript && activation && activation.payId !== 0n && flag.status === "sent") {
    claimExecuted = await input.claimScript.fileAndSettle({payId: activation.payId});
  }
  return {page, policy, plan, payments, idempotent, flag, claimExecuted};
}
