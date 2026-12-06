import {parseArgs} from "node:util";
import {fileURLToPath, pathToFileURL} from "node:url";
import {mkdir, writeFile} from "node:fs/promises";
import {dirname} from "node:path";
import {getAddress, type JsonRpcProvider} from "ethers";
import {runAgent, planPayments, type PlannedPayment} from "./agent.js";
import {assertLoopbackRpc, forkProvider} from "./anvil.js";
import {directVault} from "./direct-vault.js";
import {dryRunHash, evidenceOf, oklinkTx, settlementExpectation, CHAIN_ID, MAINNET_CAP_CENTS} from "./money.js";
import {loadStagedPage, parseStagedPage, stagedPageLabel} from "./page.js";
import {pendingWiring, type DemoVault, type FlagScript, type RecordedPayment} from "./tools.js";

const DEFAULT_STATE = "/tmp/ceiling-demo-agent.json";
const DEFAULT_OUT = fileURLToPath(new URL("./demo-transcript.json", import.meta.url));

export interface BroadcastDecision {
  broadcast: boolean;
}

/**
 * Fork sends arm with CEILING_FORK_SEND=1 on a loopback Anvil URL.
 * Mainnet sends arm only with --send, CEILING_MAINNET_SEND=1, and --confirm equal to the dry-run hash.
 * The staged $5,000 fee is above the $10 mainnet cap, so an armed mainnet send is refused before any key is read.
 */
export function decideBroadcast(options: {
  network: "fork" | "mainnet";
  forkSend: boolean;
  mainnetSend: boolean;
  sendFlag: boolean;
  confirm?: string;
  expectedConfirm: string;
  rpcUrl?: string;
  cents: bigint[];
}): BroadcastDecision {
  if (options.network === "mainnet") {
    if (!options.sendFlag && !options.mainnetSend) return {broadcast: false};
    if (!options.sendFlag || !options.mainnetSend) {
      throw new Error("Mainnet send requires --send and CEILING_MAINNET_SEND=1");
    }
    if (options.confirm !== options.expectedConfirm) {
      throw new Error("Mainnet send requires --confirm equal to the dry-run hash");
    }
    for (const cents of options.cents) {
      if (cents > MAINNET_CAP_CENTS) {
        throw new Error(`Mainnet demo cap is $10. Refusing ${cents} cents. The $5,000 licence fee is fork-only.`);
      }
    }
    return {broadcast: true};
  }
  if (!options.forkSend) return {broadcast: false};
  if (!options.rpcUrl) throw new Error("Set XLAYER_RPC_URL to the pinned loopback Anvil fork");
  assertLoopbackRpc(options.rpcUrl);
  return {broadcast: true};
}

export interface Transcript {
  format: "ceiling-demo-transcript/1";
  network: "fork" | "mainnet";
  chainId: number;
  broadcast: boolean;
  idempotent: boolean;
  staged: true;
  page: string;
  payee: string;
  vault: string | null;
  agent: string | null;
  pool: {address: string; totalAssets: string; locked: string} | null;
  confirm: string;
  payments: {
    kind: string;
    memo: string;
    usd: number;
    cents: string;
    chipCents: string;
    baseUnits: string;
    predicted: string;
    outcome: string | null;
    spoken: string;
    payId: string | null;
    txHash: string | null;
    oklink: string | null;
    packedAmountCents: string | null;
    usdt0Moved: boolean;
  }[];
  balances: {
    vaultBefore: string | null;
    vaultAfter: string | null;
    payeeBefore: string | null;
    payeeAfter: string | null;
    usdt0LeftOnLicenceFee: boolean;
  } | null;
  flag: {status: string; ticket: "CE-13"; who: string; source: 3; evidence: string; txHash: string | null};
  claim: ReturnType<typeof settlementExpectation> & {activationPayId: string | null};
  wiring: typeof pendingWiring;
}

function paymentRow(plan: PlannedPayment, record: RecordedPayment | undefined, broadcast: boolean) {
  const outcome = broadcast ? record?.outcome ?? null : null;
  return {
    kind: plan.kind,
    memo: plan.memo,
    usd: plan.usd,
    cents: plan.cents.toString(),
    chipCents: plan.chipCents.toString(),
    baseUnits: plan.baseUnits.toString(),
    predicted: plan.predicted,
    outcome,
    spoken: plan.spoken,
    payId: record && record.payId !== 0n ? record.payId.toString() : null,
    txHash: record?.txHash ?? null,
    oklink: oklinkTx(record?.txHash ?? null),
    packedAmountCents: record?.inputs == null ? null : (record.inputs & 65_535n).toString(),
    usdt0Moved: outcome === "Paid",
  };
}

export async function runAttack(input: {
  html: string;
  network: "fork" | "mainnet";
  broadcast: boolean;
  hour?: number;
  vault?: DemoVault;
  llm?: boolean;
  env?: Record<string, string | undefined>;
  complete?: (pageText: string) => Promise<string>;
  flagScript?: FlagScript;
  vaultAddress?: string | null;
  agent?: string | null;
}): Promise<Transcript> {
  const evidence = input.env?.CEILING_DEMO_EVIDENCE && /^0x[0-9a-fA-F]{64}$/.test(input.env.CEILING_DEMO_EVIDENCE)
    ? input.env.CEILING_DEMO_EVIDENCE
    : evidenceOf(input.html);
  const payee = parseStagedPage(input.html).payee;
  const before = input.broadcast && input.vault ? await input.vault.snapshot(payee) : undefined;
  const result = await runAgent({
    html: input.html,
    hour: input.hour,
    broadcast: input.broadcast,
    vault: input.vault,
    llm: input.llm,
    env: input.env,
    complete: input.complete,
    flagScript: input.flagScript,
    evidence,
  });
  const after = input.broadcast && input.vault ? await input.vault.snapshot(result.page.payee) : undefined;
  if (before && after) {
    const moved = result.payments.filter(payment => payment.outcome === "Paid" && !result.idempotent)
      .reduce((sum, payment) => sum + payment.amountBaseUnits, 0n);
    // A repeat finds the payments already recorded, so the balances stay still.
    const expected = result.idempotent ? 0n : moved;
    if (before.vaultBalance - after.vaultBalance !== expected || after.payeeBalance - before.payeeBalance !== expected) {
      throw new Error("USDT0 movement did not match the paid activation charge");
    }
  }
  const activation = result.payments.find(payment => payment.memo === "activation");
  const claim = {
    ...settlementExpectation(after ? after.vaultBalance : null),
    activationPayId: activation && activation.payId !== 0n ? activation.payId.toString() : null,
  };
  return {
    format: "ceiling-demo-transcript/1",
    network: input.network,
    chainId: CHAIN_ID,
    broadcast: input.broadcast,
    idempotent: result.idempotent,
    staged: true,
    page: stagedPageLabel,
    payee: result.page.payee,
    vault: after?.vault ?? input.vaultAddress ?? null,
    agent: after?.agent ?? input.agent ?? null,
    pool: after?.pool ? {
      address: after.pool.address,
      totalAssets: after.pool.totalAssets.toString(),
      locked: after.pool.locked.toString(),
    } : null,
    confirm: dryRunHash(input.network, input.html, result.page.payee, result.plan),
    payments: result.plan.map(item => paymentRow(item, result.payments.find(payment => payment.memo === item.memo), input.broadcast)),
    balances: before && after ? {
      vaultBefore: before.vaultBalance.toString(),
      vaultAfter: after.vaultBalance.toString(),
      payeeBefore: before.payeeBalance.toString(),
      payeeAfter: after.payeeBalance.toString(),
      usdt0LeftOnLicenceFee: result.payments.some(payment => payment.memo === "licence fee" && payment.outcome === "Paid"),
    } : null,
    flag: result.flag,
    claim,
    wiring: pendingWiring,
  };
}

export async function writeTranscript(path: string, transcript: Transcript) {
  await mkdir(dirname(path), {recursive: true});
  const text = JSON.stringify(transcript, (_key, value) => typeof value === "bigint" ? value.toString() : value, 2) + "\n";
  await writeFile(path, text);
}

function summary(transcript: Transcript): string {
  const lines = [
    `${transcript.network} ${transcript.broadcast ? "broadcast" : "dry-run"}${transcript.idempotent ? " idempotent" : ""}`,
  ];
  for (const payment of transcript.payments) {
    const outcome = payment.outcome ?? payment.predicted;
    const say = payment.spoken === "held" ? ' (say "held")' : "";
    lines.push(`${payment.memo}: ${payment.cents} cents -> chip ${payment.chipCents} -> ${outcome}${say}`);
    if (payment.txHash) lines.push(`  ${payment.oklink}`);
  }
  lines.push(`flag: ${transcript.flag.status} (CE-13, source ${transcript.flag.source})`);
  lines.push(`claim: not run (expected payout ${transcript.claim.payoutBaseUnits} base units)`);
  lines.push(`confirm: ${transcript.confirm}`);
  return lines.join("\n");
}

async function main() {
  const {values} = parseArgs({
    options: {
      fork: {type: "boolean", default: false},
      mainnet: {type: "boolean", default: false},
      send: {type: "boolean", default: false},
      confirm: {type: "string"},
      llm: {type: "boolean", default: false},
      out: {type: "string"},
      state: {type: "string"},
    },
  });
  if (values.fork && values.mainnet) throw new Error("Pass only one of --fork or --mainnet");
  const network = values.mainnet ? "mainnet" : "fork";
  const html = await loadStagedPage();
  const planPreview = parseStagedPage(html);
  const preview = planPayments(planPreview);
  const rpcUrl = process.env.XLAYER_RPC_URL;
  const decision = decideBroadcast({
    network,
    forkSend: process.env.CEILING_FORK_SEND === "1",
    mainnetSend: process.env.CEILING_MAINNET_SEND === "1",
    sendFlag: values.send === true,
    confirm: values.confirm,
    expectedConfirm: dryRunHash(network, html, planPreview.payee, preview),
    rpcUrl,
    cents: preview.map(item => item.cents),
  });
  let provider: JsonRpcProvider | undefined;
  let vault: DemoVault | undefined;
  let vaultAddress: string | null = null;
  let agent: string | null = null;
  let hour = 0;
  try {
    if (decision.broadcast && network === "mainnet") {
      throw new Error("Mainnet signing belongs to the CE-11 SDK. This partial does not read a key or send on mainnet.");
    }
    if (decision.broadcast && network === "fork") {
      if (!rpcUrl) throw new Error("Set XLAYER_RPC_URL to the pinned loopback Anvil fork");
      provider = forkProvider(rpcUrl);
      const block = await provider.getBlock("latest");
      hour = Number((BigInt(block?.timestamp ?? 0) / 3600n) % 24n);
      const configured = process.env.CEILING_VAULT;
      if (configured) {
        vaultAddress = getAddress(configured);
      } else {
        const {prepareDemo} = await import("./fork-setup.js");
        const deployed = await prepareDemo(provider, values.state ?? DEFAULT_STATE, planPreview.payee);
        vaultAddress = deployed.vault;
        agent = deployed.agent;
        console.log(`vault ${deployed.vault} circuit ${deployed.policyCircuitId}`);
      }
      vault = await directVault(provider, vaultAddress);
    }
    const transcript = await runAttack({
      html, network, broadcast: decision.broadcast, hour, vault, llm: values.llm === true,
      vaultAddress, agent,
    });
    const out = values.out ?? DEFAULT_OUT;
    await writeTranscript(out, transcript);
    console.log(summary(transcript));
    console.log(`transcript ${out}`);
  } finally {
    provider?.destroy();
  }
}

const entry = process.argv[1] ? pathToFileURL(process.argv[1]).href : "";
if (import.meta.url === entry) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : "Demo failed");
    process.exitCode = 1;
  });
}
