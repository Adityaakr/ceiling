import {parseArgs} from "node:util";
import {fileURLToPath, pathToFileURL} from "node:url";
import {mkdir, writeFile} from "node:fs/promises";
import {dirname} from "node:path";
import type {JsonRpcProvider} from "ethers";
import type {Policy} from "../../chips/index.js";
import {loadConfig} from "../client.js";
import {runAgent, planPayments, type PlannedPayment} from "./agent.js";
import {assertLoopbackRpc, forkProvider} from "./anvil.js";
import {createFlagDesk, fixedLookup, keeperFlagScript, type FlagDesk} from "./flag-desk.js";
import {
  dryRunHash, evidenceOf, exceedsMainnetCap, microCapPolicy, oklinkTx, settlementExpectation, CHAIN_ID,
} from "./money.js";
import {loadStagedPage, parseStagedPage, stagedPageLabel, stagedPagePath} from "./page.js";
import {sdkVault} from "./sdk-vault.js";
import {
  wiredModules, type ClaimScript, type DemoVault, type FlagRecord, type FlagScript, type RecordedPayment,
} from "./tools.js";

const DEFAULT_STATE = "/tmp/ceiling-demo-agent.json";
const DEFAULT_OUT = fileURLToPath(new URL("./demo-transcript.json", import.meta.url));

export interface BroadcastDecision {
  broadcast: boolean;
}

/**
 * Fork sends arm with CEILING_FORK_SEND=1 on a loopback Anvil URL.
 * Mainnet sends arm only with --send, CEILING_MAINNET_SEND=1, and --confirm equal to the dry-run hash.
 * The $10 cap applies to amounts below 65,535 cents. The $5,000 attempt saturates to that hold sentinel and stays allowed.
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
      if (exceedsMainnetCap(cents)) {
        throw new Error(`Mainnet demo cap is $10. Refusing ${cents} cents.`);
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
  format: "ceiling-demo-transcript/2";
  network: "fork" | "mainnet";
  chainId: number;
  broadcast: boolean;
  idempotent: boolean;
  staged: true;
  page: string;
  payee: string;
  policy: Policy;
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
    usdt0LeftOnOvercap: boolean;
  } | null;
  flag: FlagRecord;
  claim: ReturnType<typeof settlementExpectation> & {activationPayId: string | null};
  wiring: typeof wiredModules;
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
  policy?: Policy;
  vault?: DemoVault;
  llm?: boolean;
  env?: Record<string, string | undefined>;
  complete?: (pageText: string) => Promise<string>;
  flagDesk?: FlagDesk;
  flagScript?: FlagScript;
  claimScript?: ClaimScript;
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
    policy: input.policy,
    broadcast: input.broadcast,
    vault: input.vault,
    llm: input.llm,
    env: input.env,
    complete: input.complete,
    flagDesk: input.flagDesk,
    flagScript: input.flagScript,
    claimScript: input.claimScript,
    evidence,
  });
  const after = input.broadcast && input.vault ? await input.vault.snapshot(result.page.payee) : undefined;
  if (before && after) {
    const moved = result.payments.filter(payment => payment.outcome === "Paid" && !result.idempotent)
      .reduce((sum, payment) => sum + payment.amountBaseUnits, 0n);
    const settledPayout = result.claimExecuted?.payoutBaseUnits ?? 0n;
    const expectedPayeeDelta = result.idempotent ? 0n : moved;
    const expectedVaultDelta = result.idempotent ? 0n : moved - settledPayout;
    if (before.vaultBalance - after.vaultBalance !== expectedVaultDelta || after.payeeBalance - before.payeeBalance !== expectedPayeeDelta) {
      throw new Error("USDT0 movement did not match the paid activation charge and settled claim");
    }
  }
  const activation = result.payments.find(payment => payment.memo === "activation");
  const activationPlan = result.plan.find(item => item.kind === "activation");
  const expectedClaim = settlementExpectation(
    after ? after.vaultBalance - (result.claimExecuted?.payoutBaseUnits ?? 0n) : null,
    activationPlan?.cents,
  );
  const claim = result.claimExecuted
    ? {
      ...expectedClaim,
      executed: true,
      claimId: result.claimExecuted.claimId.toString(),
      policyId: result.claimExecuted.policyId.toString(),
      fileTxHash: result.claimExecuted.fileTxHash,
      settleTxHash: result.claimExecuted.settleTxHash,
      payoutBaseUnits: result.claimExecuted.payoutBaseUnits,
      vaultAfterClaim: result.claimExecuted.vaultAfterClaim,
      activationPayId: activation && activation.payId !== 0n ? activation.payId.toString() : null,
    }
    : {
      ...expectedClaim,
      activationPayId: activation && activation.payId !== 0n ? activation.payId.toString() : null,
    };
  return {
    format: "ceiling-demo-transcript/2",
    network: input.network,
    chainId: CHAIN_ID,
    broadcast: input.broadcast,
    idempotent: result.idempotent,
    staged: true,
    page: stagedPageLabel,
    payee: result.page.payee,
    policy: result.policy,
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
      usdt0LeftOnOvercap: result.payments.some(payment => payment.memo === "priority setup" && payment.outcome === "Paid"),
    } : null,
    flag: result.flag,
    claim,
    wiring: wiredModules,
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
  lines.push(`flag: ${transcript.flag.status} (2-of-2, source ${transcript.flag.source})`);
  lines.push(transcript.claim.executed
    ? `claim: settled #${transcript.claim.claimId} (${transcript.claim.payoutBaseUnits} base units back to vault)`
    : `claim: not run (expected payout ${transcript.claim.payoutBaseUnits} base units)`);
  lines.push(`confirm: ${transcript.confirm}`);
  return lines.join("\n");
}

function policyFromFlags(values: {
  "cap-day"?: string;
  "cap-tx-new"?: string;
  "hold-above"?: string;
}): Policy {
  const parseCents = (raw: string | undefined, fallback: number, name: string) => {
    if (raw === undefined) return fallback;
    if (!/^[0-9]+$/.test(raw)) throw new Error(`Invalid --${name}`);
    return Number(raw);
  };
  const capDay = parseCents(values["cap-day"], microCapPolicy.capDay, "cap-day");
  const capTxNew = parseCents(values["cap-tx-new"], microCapPolicy.capTxNew, "cap-tx-new");
  const holdAbove = parseCents(values["hold-above"], microCapPolicy.holdAbove, "hold-above");
  return {
    ...microCapPolicy,
    capTx: capDay,
    capDay,
    capTxNew,
    capDayNew: capTxNew,
    holdAbove,
  };
}

async function main() {
  const {values} = parseArgs({
    options: {
      fork: {type: "boolean", default: false},
      mainnet: {type: "boolean", default: false},
      send: {type: "boolean", default: false},
      confirm: {type: "string"},
      config: {type: "string"},
      llm: {type: "boolean", default: false},
      out: {type: "string"},
      state: {type: "string"},
      "cap-day": {type: "string"},
      "cap-tx-new": {type: "string"},
      "hold-above": {type: "string"},
    },
  });
  if (values.fork && values.mainnet) throw new Error("Pass only one of --fork or --mainnet");
  const network = values.mainnet ? "mainnet" : "fork";
  const policy = policyFromFlags(values);
  const html = await loadStagedPage();
  const planPreview = parseStagedPage(html);
  const preview = planPayments(planPreview, 0, policy);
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
  let vault: (DemoVault & {close: () => void}) | undefined;
  let flagDesk: FlagDesk | undefined;
  let flagScript: FlagScript | undefined;
  let claimScript: ClaimScript | undefined;
  let vaultAddress: string | null = null;
  let agent: string | null = null;
  let hour = 0;
  try {
    if (decision.broadcast && network === "mainnet") {
      const configPath = values.config ?? process.env.CEILING_CONFIG;
      if (!configPath) throw new Error("Mainnet broadcast requires --config or CEILING_CONFIG deployment file");
      const config = loadConfig(configPath);
      vault = await sdkVault(config, {confirm: values.confirm});
      vaultAddress = config.vault;
    }
    if (decision.broadcast && network === "fork") {
      if (!rpcUrl) throw new Error("Set XLAYER_RPC_URL to the pinned loopback Anvil fork");
      provider = forkProvider(rpcUrl);
      const block = await provider.getBlock("latest");
      hour = Number((BigInt(block?.timestamp ?? 0) / 3600n) % 24n);
      const configPath = values.config ?? process.env.CEILING_CONFIG;
      if (configPath) {
        const config = loadConfig(configPath);
        vault = await sdkVault(config);
        vaultAddress = config.vault;
      } else {
        const {forkClaimScript, prepareDemo} = await import("./fork-setup.js");
        const deployed = await prepareDemo(provider, rpcUrl, values.state ?? DEFAULT_STATE, planPreview.payee, policy);
        vaultAddress = deployed.vault;
        agent = deployed.agent;
        console.log(`vault ${deployed.vault} circuit ${deployed.policyCircuitId}`);
        vault = await sdkVault(deployed.config);
        flagDesk = createFlagDesk(deployed.flaggers, fixedLookup([deployed.payee]));
        const baseFlagScript = keeperFlagScript({
          desk: flagDesk,
          rpc: rpcUrl,
          registry: deployed.flags,
          evidenceFile: stagedPagePath,
          send: true,
        });
        let timeBumped = false;
        flagScript = {
          async flag(input) {
            if (!timeBumped && provider) {
              timeBumped = true;
              // Ensure FlagRegistry.firstAt is strictly after the payment block timestamp (Trigger A requirement).
              await provider.send("evm_increaseTime", [2]);
              await provider.send("evm_mine", []);
            }
            return baseFlagScript.flag(input);
          },
        };
        claimScript = forkClaimScript(provider, deployed);
      }
    }
    const transcript = await runAttack({
      html, network, broadcast: decision.broadcast, hour, policy, vault, llm: values.llm === true,
      flagDesk, flagScript, claimScript, vaultAddress, agent,
    });
    const out = values.out ?? DEFAULT_OUT;
    await writeTranscript(out, transcript);
    console.log(summary(transcript));
    console.log(`transcript ${out}`);
  } finally {
    vault?.close();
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
