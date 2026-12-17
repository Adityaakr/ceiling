import { readFileSync, realpathSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { getAddress, isHexString, keccak256 } from "ethers";
import { compilePolicy, policyParams } from "../chips/index.js";

const USDT0 = getAddress("0x779Ded0c9e1022225f8E0630b35a9b54bE713736");
const PLACEHOLDER = /0x(?:\.\.\.|…)/u;

export class PlaceholderError extends Error {
  readonly paths: string[];

  constructor(paths: string[]) {
    super(`Refusing to write the submission: a 0x... placeholder remains in ${paths.join(", ")}`);
    this.name = "PlaceholderError";
    this.paths = paths;
  }
}

export interface Access {
  repo: string;
  vercel?: string | null;
  gateway?: string | null;
  deweb: string | null;
  tapeName: string | null;
  demoVideo: string | null;
}

export interface MainnetEvidence {
  certId?: string;
  certTx?: string;
  vault?: string;
  policyId?: number;
  deployBlock?: number;
  dewebContainer?: string;
  dewebSha256?: string;
  dewebServerFileUrl?: string;
  txs?: Record<string, string>;
}

export interface Deployment {
  network: string;
  chainId: number;
  fork: boolean;
  status: "placeholder" | "fixture" | "recorded";
  note: string;
  token: string;
  processor: string;
  circuits: { pricing: number; claims: number; policyFrom: number };
  factory: string;
  registry: string;
  cover: string;
  pool: string;
  claims: string;
  flags: string;
  vaultCodehash: string;
  access: Access;
  /** NAND count compiled from the certified template, or null when the file names none. */
  policyGates: number | null;
  evidence?: MainnetEvidence;
}

export function placeholderPaths(value: unknown, path = ""): string[] {
  const hits: string[] = [];
  const visit = (current: unknown, here: string) => {
    if (typeof current === "string") {
      if (PLACEHOLDER.test(current)) hits.push(here || "(root)");
      return;
    }
    if (Array.isArray(current)) {
      current.forEach((item, index) => visit(item, `${here}[${index}]`));
      return;
    }
    if (current && typeof current === "object") {
      for (const [key, item] of Object.entries(current)) visit(item, here ? `${here}.${key}` : key);
    }
  };
  visit(value, path);
  return hits;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function needRecord(value: unknown, path: string): Record<string, unknown> {
  if (!isRecord(value)) throw new Error(`Expected an object at ${path}`);
  return value;
}

function needString(record: Record<string, unknown>, key: string, path: string): string {
  const value = record[key];
  if (typeof value !== "string" || value.length === 0) throw new Error(`Expected a string at ${path}`);
  return value;
}

function optionalString(value: unknown, path: string): string | null {
  if (value === null) return null;
  if (typeof value !== "string" || value.length === 0) throw new Error(`Expected a string or null at ${path}`);
  return value;
}

function circuitId(value: unknown, path: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) {
    throw new Error(`Expected a circuit id at ${path}`);
  }
  return value;
}

function address(value: string, path: string): string {
  if (!isHexString(value, 20)) throw new Error(`Expected a 20-byte address at ${path}`);
  const checksum = getAddress(value);
  if (/^0x0{40}$/i.test(checksum)) throw new Error(`Zero address at ${path}`);
  return checksum;
}

function codehash(value: string, path: string): string {
  if (!isHexString(value, 32) || /^0x0{64}$/i.test(value)) throw new Error(`Expected a code hash at ${path}`);
  return value.toLowerCase();
}

/** Compiles the certified policy template and refuses a file whose recorded netlist hash is another chip's. */
function policyGates(root: Record<string, unknown>): number | null {
  const template = isRecord(root.certificate) ? root.certificate.template : undefined;
  if (typeof template !== "string") return null;
  const { templates } = JSON.parse(readFileSync(new URL("../deployments/templates.json", import.meta.url), "utf8")) as {
    templates: { id: string; params: Parameters<typeof policyParams>[0] }[];
  };
  const match = templates.find(item => item.id === template);
  if (!match) throw new Error(`Unknown policy template ${template}`);
  const { netlist } = compilePolicy(policyParams(match.params));
  const recorded = isRecord(root.netlistHashes) ? root.netlistHashes.policy : undefined;
  if (recorded !== undefined && recorded !== keccak256(netlist)) {
    throw new Error("netlistHashes.policy does not match the compiled policy template");
  }
  return netlist.length / 7;
}

export function loadDeployment(value: unknown): Deployment {
  const hits = placeholderPaths(value);
  if (hits.length > 0) throw new PlaceholderError(hits);
  const root = needRecord(value, "(root)");
  if (root.status === "placeholder") throw new PlaceholderError(["status"]);
  if (root.status !== "fixture" && root.status !== "recorded") throw new Error("Expected status fixture or recorded");
  if (root.chainId !== 196) throw new Error("Expected X Layer chain ID 196");
  if (typeof root.fork !== "boolean") throw new Error("Expected fork to be a boolean");
  if (typeof root.network !== "string" || root.network.length === 0) throw new Error("Expected a network name");
  const circuits = isRecord(root.circuits) ? root.circuits : null;
  const pricingId = circuits && typeof circuits.pricing === "number"
    ? circuitId(circuits.pricing, "circuits.pricing")
    : circuitId(root.pricingChip, "pricingChip");
  const claimsId = circuits && typeof circuits.claims === "number"
    ? circuitId(circuits.claims, "circuits.claims")
    : circuitId(root.claimsChip, "claimsChip");
  const policyFromId = circuits && typeof circuits.policyFrom === "number"
    ? circuitId(circuits.policyFrom, "circuits.policyFrom")
    : circuitId(root.policyChip, "policyChip");
  const access = needRecord(root.access, "access");
  const token = address(needString(root, "token", "token"), "token");
  if (token !== USDT0) throw new Error("Expected X Layer USDT0 as token");
  const repo = needString(access, "repo", "access.repo");
  if (!repo.startsWith("https://")) throw new Error("Expected an https repo URL");
  const dewebRec = isRecord(root.deweb) ? root.deweb : null;
  const certRec = isRecord(root.certificate) ? root.certificate : null;
  const demoRec = isRecord(root.liveDemo) ? root.liveDemo : null;
  const txMap: Record<string, string> = {};
  if (isRecord(root.txs)) {
    for (const [k, v] of Object.entries(root.txs)) if (typeof v === "string") txMap[`tapeout.${k}`] = v;
  }
  if (isRecord(root.transactions)) {
    for (const [k, v] of Object.entries(root.transactions)) if (typeof v === "string") txMap[`deploy.${k}`] = v;
  }
  if (certRec && typeof certRec.registerTx === "string") txMap["cert.register"] = certRec.registerTx;
  if (demoRec && isRecord(demoRec.insureTxs)) {
    for (const [k, v] of Object.entries(demoRec.insureTxs)) if (typeof v === "string") txMap[`insure.${k}`] = v;
  }
  if (demoRec && Array.isArray(demoRec.payments)) {
    for (const p of demoRec.payments) {
      if (isRecord(p) && typeof p.label === "string" && typeof p.tx === "string") {
        txMap[`attack.${p.label}`] = p.tx;
      }
    }
  }
  if (demoRec && isRecord(demoRec.flags)) {
    for (const [k, v] of Object.entries(demoRec.flags)) {
      if (isRecord(v) && typeof v.tx === "string") txMap[`flag.${k}`] = v.tx;
    }
  }
  if (demoRec && isRecord(demoRec.claim)) {
    if (typeof demoRec.claim.fileTx === "string") txMap["claim.file"] = demoRec.claim.fileTx;
    if (typeof demoRec.claim.settleTx === "string") txMap["claim.settle"] = demoRec.claim.settleTx;
  }
  if (dewebRec && Array.isArray(dewebRec.sent)) {
    for (const item of dewebRec.sent) {
      if (isRecord(item) && typeof item.method === "string" && typeof item.hash === "string") {
        if (item.method === "open" || item.method === "bind") txMap[`deweb.${item.method}`] = item.hash;
      }
    }
  }
  const evidence: MainnetEvidence | undefined = Object.keys(txMap).length > 0 ? {
    certId: typeof root.certId === "string" ? root.certId : undefined,
    certTx: certRec && typeof certRec.registerTx === "string" ? certRec.registerTx : undefined,
    vault: typeof root.vault === "string" ? address(root.vault, "vault") : undefined,
    policyId: typeof root.policyId === "number" ? root.policyId : undefined,
    deployBlock: typeof root.deployBlock === "number" ? root.deployBlock : undefined,
    dewebContainer: dewebRec && typeof dewebRec.container === "string" ? address(dewebRec.container, "deweb.container") : undefined,
    dewebSha256: dewebRec && typeof dewebRec.sha256 === "string" ? dewebRec.sha256 : undefined,
    dewebServerFileUrl: dewebRec && typeof dewebRec.serverFileUrl === "string" ? dewebRec.serverFileUrl : undefined,
    txs: txMap,
  } : undefined;
  return {
    network: root.network,
    chainId: 196,
    fork: root.fork,
    status: root.status,
    note: needString(root, "note", "note"),
    token,
    processor: address(needString(root, "processor", "processor"), "processor"),
    circuits: {
      pricing: pricingId,
      claims: claimsId,
      policyFrom: policyFromId,
    },
    factory: address(needString(root, "factory", "factory"), "factory"),
    registry: address(needString(root, "registry", "registry"), "registry"),
    cover: address(needString(root, "cover", "cover"), "cover"),
    pool: address(needString(root, "pool", "pool"), "pool"),
    claims: address(needString(root, "claims", "claims"), "claims"),
    flags: address(needString(root, "flags", "flags"), "flags"),
    vaultCodehash: codehash(needString(root, "vaultCodehash", "vaultCodehash"), "vaultCodehash"),
    access: {
      repo,
      vercel: access.vercel !== undefined ? optionalString(access.vercel, "access.vercel") : null,
      gateway: access.gateway !== undefined ? optionalString(access.gateway, "access.gateway") : null,
      deweb: optionalString(access.deweb ?? (dewebRec?.gatewayUrl ?? null), "access.deweb"),
      tapeName: optionalString(access.tapeName ?? (dewebRec?.name ?? null), "access.tapeName"),
      demoVideo: optionalString(access.demoVideo, "access.demoVideo"),
    },
    policyGates: policyGates(root),
    evidence,
  };
}

function cell(value: string): string {
  return value.replaceAll("|", "\\|").replaceAll("\n", " ").replaceAll(/\s+/g, " ").trim();
}

function row(...cells: string[]): string {
  return `| ${cells.map(cell).join(" | ")} |`;
}

function origin(deployment: Deployment): string {
  if (deployment.status === "recorded" && !deployment.fork) return "Recorded mainnet values from this file.";
  if (deployment.fork) return "Fixture or fork values from this file. Not an X Layer mainnet deployment.";
  return "Values from this file. This file is not marked as a fork and is not marked recorded.";
}

function missing(value: string | null, absent: string): string {
  return value ?? absent;
}

export function renderSubmission(deployment: Deployment, sourceLabel: string): string {
  const { circuits, access } = deployment;
  const nand = deployment.policyGates === null ? "" : `${deployment.policyGates}-NAND `;
  const isRecordedMainnet = deployment.status === "recorded" && !deployment.fork;
  const where = origin(deployment);
  const deweb = access.deweb
    ? `[${access.deweb}](${access.deweb})`
    : "not published yet (single-file source builds from app/index.html for TapeKit DeWEB SHA-256 verification).";
  const tape = missing(access.tapeName, "not bound yet");
  const video = access.demoVideo
    ? `[${access.demoVideo}](${access.demoVideo})`
    : "Not uploaded yet (3-minute EN+ZH shot list in docs/VIDEO_SHOTLIST.md).";
  const deployQualifier = isRecordedMainnet
    ? "Recorded X Layer mainnet deployment from this file."
    : "This draft uses fork/fixture addresses; regenerate from deployments/xlayer-mainnet.json after mainnet deploy.";
  const lines = [
    "# Ceiling submission draft",
    "",
    `Generated by \`scripts/fill-submission.ts\` from \`${sourceLabel}\`.`,
    "",
    where,
    "",
    `Network \`${deployment.network}\`. Chain ID ${deployment.chainId}. Fork: ${deployment.fork ? "yes" : "no"}. Status: \`${deployment.status}\`.`,
    "",
    deployment.note,
    "",
    "Ceiling sells discretionary cover, not a regulated insurance contract. Use insurance only to name the category other carriers are leaving.",
    "",
    "## Form answers",
    "",
    "| Field | Answer |",
    "| --- | --- |",
    row("Project", "Ceiling: cover for AI agents, priced by proof"),
    row(
      "Product",
      `Ceiling reads an AI agent's spending rules from a ${nand}TapeOut policy chip on X Layer, proves a worst-case daily ceiling across all 2^54 inputs (P1-P7, including P7: pay <= holdAbove), and sells discretionary USDT0 cover for up to 7 days of that ceiling. Every money path calls eval() on-chain: CeilingVault checks the policy chip on pay, CoverDesk quotes through the shared pricing chip (with maxPremium slippage protection), and ClaimsDesk computes payouts through the shared claims chip from a fully reserved pool (locked <= totalAssets). Trigger A (payee flagged after payment by 2-of-N listed flaggers, H-01 hardened in PR #4 commit 720b462) settles live; Trigger B (not intended, 72-hour refund window + 2-of-3 review) is fork-demonstrated by time-warped Foundry tests and cannot finish on mainnet before the 7 December 2026 deadline.`,
    ),
    row(
      "Target users and how to reach them",
      "Owners of autonomous agents that spend USDT0 (API buyers, shoppers, social tippers, trading keepers), agent platforms/wallets (OKX AI listings, Onchain OS skills, x402 directories), and stablecoin liquidity providers. Launch GTM starts with live TapeOut Accelerate agent teams: docs/OUTREACH_CERTS.md documents read-only X Layer mainnet inspections at block 77,854,323 of Latch, Bastion Warden, TapeFlow, ChipShop (OrderGuard), and TapeTip (Cerebr), with ready-to-send offers of a free P1-P7 verification certificate and free 1-week launch cover to onboard at least 3 external agents right after mainnet deploy. [docs/market.md](market.md) sizes each segment with dated sources (41,708 addresses made an x402 payment in the 30 days to 16 December 2026; 16,528 agents registered on X Layer), shows the TAM/SAM/SOM arithmetic and names 10 target design partners. None is a customer yet.",
    ),
    row(
      "Revenue model",
      "CoverDesk routes 15% of every USDT0 premium to the treasury and 85% to the LP cover pool (contracts/src/CoverDesk.sol). Pricing chip formula: max($0.50, (L >> 7) + (A + B) * (L >> 8)) per 7-day term. Planned post-launch lines in docs/PLAN.md add a flat $1 agent setup fee and $5 external-chip certificates over x402.",
    ),
    row(
      "Why users pay and keep using",
      "Traditional insurers (Great American, Chubb, W. R. Berkley; Jan 2026 ISO AI exclusion) are writing AI out of policies because models are black boxes. Ceiling prices discretionary cover from a provable chip bound: 7 days of cover costs roughly 5% to 11% of one day's ceiling (minimum $0.50 on micro-cap policies such as $1.50 cover), tighter policy chips earn cheaper quotes, cover renews weekly, and any counterparty can re-verify P1-P7 in their own browser via window.ceilingRecheck.",
    ),
    row(
      "Processor and circuit IDs",
      `Processor ${deployment.processor}; pricing chip #${circuits.pricing}; claims chip #${circuits.claims}; policy chips #${circuits.policyFrom} onward. ${where}`,
    ),
    row(
      "Access link",
      [
        `Repo: [GitHub repository](${access.repo}).`,
        access.vercel ? `Dashboard: [ceiling-cover.vercel.app](${access.vercel}).` : "",
        access.gateway ? `ChatGPT Dots / MCP Gateway: [Railway gateway](${access.gateway}).` : "",
        `DeWEB: ${deweb}`,
        `Tape name: ${tape}.`,
      ].filter(Boolean).join(" "),
    ),
    row(
      "TapeOut features used",
      "Own TapeOut processor and NAND-only combinational circuits (chips/netlist.ts, chips/index.ts); on-chain eval() in CeilingVault.pay, CoverDesk.quote/buy, and ClaimsDesk.settle; TAP-02 netlist verification with P1-P7 SAT proofs (prover/proof.ts and in-browser window.ceilingRecheck); single-file DeWEB app built for byte-for-byte TapeKit SHA-256 verification; optional bytes32 sealedRef hook in PR #4 (event-only in v1; full TAP-12 hub records, REF cell library, and TapeCode site remain planned per docs/PLAN.md).",
    ),
    row(
      "Built during the event",
      `Yes. Built from scratch for X Layer TapeOut Accelerate (deadline 7 December 2026, 23:59 UTC): chips compiler, P1-P7 SAT prover, 7 hardened Solidity contracts (PR #4 freeze 720b462), flagship landing + in-browser proof app, staged attack demo, audit sync, and external mainnet chip inspection pack. ${deployQualifier} Trigger B cannot complete on mainnet before the deadline because of its 72-hour refund window.`,
    ),
    row("Demo video", video),
    "",
    "## Judging map",
    "",
    "| Criterion | What Ceiling shows | Evidence a judge can open |",
    "| --- | --- | --- |",
    row(
      "User value and commercial potential",
      "Answers a public insurance gap (Lobstar Wilde, Grok, carrier AI exclusions) with provable discretionary cover, 15% treasury fee share, $20-budget micro-cap mainnet economics ($1.675 pool, $1.50 cover, $0.50 premium), and verified GTM outreach to 5 live X Layer TapeOut teams.",
      "[docs/market.md](market.md). docs/PLAN.md. docs/OUTREACH_CERTS.md. contracts/src/CoverDesk.sol. docs/AUDIT-REPORT.md.",
    ),
    row(
      "Innovation",
      `Formal SAT verification of P1-P7 over all 2^54 inputs of a ${nand}spending-policy chip—re-checkable locally in the browser (window.ceilingRecheck), from CLI, or via permissionless on-chain CertificateRegistry.challenge (slashing the bond on any counterexample, including P7 pay > holdAbove in PR #4 720b462).`,
      "prover/proof.ts. prover/cli.ts. contracts/src/CertificateRegistry.sol. docs/AUDIT-REPORT.md (synced to 720b462).",
    ),
    row(
      "Ecosystem integration",
      "TapeOut eval() on every payment, quote, and claim; X Layer USDT0 (0x779Ded0c9e1022225f8E0630b35a9b54bE713736); DeWEB SHA-256 single-file app; live read-only inspection of external X Layer TapeOut processors (Latch, Bastion Warden, TapeFlow, ChipShop/OrderGuard, TapeTip/Cerebr) at block 77,854,323.",
      `${where} Processor ${deployment.processor}. Pricing chip #${circuits.pricing}. Claims chip #${circuits.claims}. Policy chips from #${circuits.policyFrom}. docs/OUTREACH_CERTS.md.`,
    ),
    row(
      "Product readiness and UX",
      "Flagship landing page, in-browser P1-P7 SAT re-check (window.ceilingRecheck), one-sitting vault/cover/pool/claim flow, and full security disclosure of fixed findings (PR #4 720b462) and accepted v1 limitations.",
      "app/index.html. app/build.mjs. docs/AUDIT-REPORT.md. scripts/fill-submission.ts (fail-closed placeholder guard).",
    ),
    row(
      "Demo video",
      "3-minute EN+ZH walkthrough: landing page problem/market, live window.ceilingRecheck P1-P7 browser proof, $1.675 pool / $1.50 cover / $0.50 premium micro-cap cover, 3-payment staged attack ($5,000 Held, $1.50 Refused, $1.25 Paid -> 2-of-2 flag -> $0.25 settled on OKLink), pool solvency (locked <= totalAssets), DeWEB SHA-256, and external TapeOut chip certs.",
      `docs/VIDEO_SHOTLIST.md. ${video}`,
    ),
    "",
    "## Values read from the deployments file",
    "",
    "| Key | Value |",
    "| --- | --- |",
    row("Processor", deployment.processor),
    row("Pricing chip", String(circuits.pricing)),
    row("Claims chip", String(circuits.claims)),
    row("First policy chip", String(circuits.policyFrom)),
    row("USDT0", `${deployment.token} (X Layer USDT0, not a Ceiling deployment)`),
    row("Vault factory", deployment.factory),
    row("Certificate registry", deployment.registry),
    row("Cover desk", deployment.cover),
    row("Pool", deployment.pool),
    row("Claims desk", deployment.claims),
    row("Flag registry", deployment.flags),
    row("Vault code hash", deployment.vaultCodehash),
    ...(deployment.evidence?.certId ? [row("Certificate ID (P1-P7)", deployment.evidence.certId)] : []),
    ...(deployment.evidence?.vault ? [row("Insured agent vault", deployment.evidence.vault)] : []),
    ...(deployment.evidence?.policyId ? [row("Active cover policy ID", String(deployment.evidence.policyId))] : []),
    ...(deployment.evidence?.deployBlock ? [row("Deploy block", String(deployment.evidence.deployBlock))] : []),
    ...(deployment.evidence?.dewebContainer ? [row("DeWEB container", deployment.evidence.dewebContainer)] : []),
    ...(deployment.evidence?.dewebSha256 ? [row("DeWEB bundle SHA-256", deployment.evidence.dewebSha256)] : []),
    ...(deployment.evidence?.dewebServerFileUrl ? [row("DeWEB verified HTML", `[${deployment.evidence.dewebServerFileUrl}](${deployment.evidence.dewebServerFileUrl})`)] : []),
    ...(deployment.evidence?.txs && Object.keys(deployment.evidence.txs).length > 0 ? [
      "",
      "## Live X Layer mainnet transactions (OKLink)",
      "",
      "| Action | Transaction |",
      "| --- | --- |",
      ...Object.entries(deployment.evidence.txs).map(([label, hash]) =>
        row(label, `[${hash}](https://www.oklink.com/xlayer/tx/${hash})`),
      ),
    ] : []),
    "",
    "## AI-native verification and ChatGPT Dots interop",
    "",
    "Ceiling ships interactive agent interoperability and zero-wallet verification surfaces for both human reviewers and frontier AI judges:",
    "",
    "| Surface | Path / Command | What it proves |",
    "| --- | --- | --- |",
    "| ChatGPT Dots Showcase | [ceiling-cover.vercel.app/#section-dots](https://ceiling-cover.vercel.app/#section-dots) & [Connect Hub](https://ceiling-cover.vercel.app/#/app/connect) | 30-second always-on ChatGPT Dots setup over Streamable HTTP MCP (`POST /mcp`) and OpenAPI 3.1 (`mode: chain`, `chainId: 196`), plus interactive `$5,000 Held` / `$1.50 Refused` / `$1.25 Paid -> +$0.25 Settled` scenario switcher compatible with Claude, Codex, and OKX Onchain OS. |",
    "| 6/6 Live Mainnet Self-Audit | [ceiling-cover.vercel.app/#/app/audit](https://ceiling-cover.vercel.app/#/app/audit) | Zero-wallet, `$0`-spend browser panel verifying Processor `#499` & 3 chips, live in-browser P1–P7 CDCL SAT re-check, 100% full-reserve pool solvency (`locked <= totalAssets`), 3-outcome vault ledger + Trigger A settlement, live MCP gateway (`200 OK`), and on-chain TapeOut DeWEB (`3.2.499.tape`). |",
    "| One-Command CLI Judge Verifier | `npm run verify:judge` | Independent read-only verifier (`7/7 CHECKS PASSED`, zero private keys, `$0` spend) combining live X Layer mainnet RPC checks, fresh Z3 5.5.0 SMT P1–P7 re-proofs, byte-for-byte DeWEB SHA-256 verification, and gateway discovery checks. |",
    "| AI-Native Discovery & Skill Pack | `/llms.txt`, `/.well-known/agent-card.json`, `/.well-known/mcp.json`, `AGENTS.md`, `skills/ceiling/SKILL.md` | Machine-readable LLM index, A2A agent card, MCP discovery manifest (served on Vercel and Railway), root reviewer guide, and multi-harness agent skill for ChatGPT Dots, Claude Code, Codex, and OKX Onchain OS. |",
    "",
    "## What this draft does not claim",
    "",
    "- The $5,000 staged attack attempt is **Held** (Outcome.Held = 2, 0 USDT0 moved), never Refused. The separate $1.50 attempt is **Refused** (Outcome.Refused = 0), and the $1.25 attempt is **Paid** (Outcome.Paid = 1), settling $0.25 back to the vault after the $1 deductible.",
    "- Trigger B (not intended, 72-hour refund window + 2-of-3 reviewer sign-off) is fork-demonstrated by time-warped Foundry unit tests in PR #4 (`720b462`) and is not a finished mainnet payout before the 7 December 2026 deadline. Trigger A is the live end-to-end settlement path.",
    "- Accepted v1 limitations stay disclosed in `docs/AUDIT-REPORT.md`: M-02 (cover front-running locks free capital), M-03 (LP pricing ignores unearned premium and pending claims; mitigated at launch by sole team LP), L-01/L-02 (per-policy settle-time claim cap), L-04 (daily breaker baseline), L-08 (trigger lock-in), fixed 2-of-N flagger threshold, event-only `sealedRef`, owner key excluded from cover, and unsealed TapeOut factory (`isSealed() == false` at block 77,854,323). H-01, M-01, M-04, M-05, M-06, L-03, L-05, L-06, L-07 (`maxPremium`), and L-09/P7 are fixed in PR #4 (`720b462`).",
    "- External TapeOut teams documented in `docs/OUTREACH_CERTS.md` are verified live on-chain circuit inspections with launch cover offers—do not claim they have already bought mainnet policies until those policies exist on-chain.",
    isRecordedMainnet
      ? "- Addresses above were read from a recorded mainnet deployments file; verify each transaction hash on OKLink before submitting."
      : "- Do not paste fixture addresses into the submission form as live mainnet addresses. Regenerate `docs/SUBMISSION.md` from `deployments/xlayer-mainnet.json` (`status: \"recorded\"`, `fork: false`) after mainnet deploy.",
    "",
  ];
  const markdown = `${lines.join("\n")}`;
  const left = placeholderPaths(markdown);
  if (left.length > 0) throw new PlaceholderError(["rendered submission"]);
  return markdown;
}

export function displayPath(file: string): string {
  const rel = relative(process.cwd(), resolve(file));
  return (rel.startsWith("..") ? resolve(file) : rel).split("\\").join("/");
}

export async function submissionFromFile(file: string): Promise<string> {
  const parsed: unknown = JSON.parse(await readFile(file, "utf8"));
  return renderSubmission(loadDeployment(parsed), displayPath(file));
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  let outPath = "docs/SUBMISSION.md";
  const positionals: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === "--out") {
      outPath = args[index + 1] ?? "";
      if (!outPath) throw new Error("Missing path after --out");
      index += 1;
      continue;
    }
    positionals.push(args[index] ?? "");
  }
  if (positionals.length !== 1 || !positionals[0]) {
    throw new Error("Usage: tsx scripts/fill-submission.ts <deployments.json> [--out docs/SUBMISSION.md]");
  }
  await writeFile(outPath, await submissionFromFile(positionals[0]));
}

const entry = process.argv[1] ? realpathSync(process.argv[1]) : "";
const self = realpathSync(fileURLToPath(import.meta.url));
if (entry === self) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
