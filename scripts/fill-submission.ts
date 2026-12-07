import { realpathSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { getAddress, isHexString } from "ethers";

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
  deweb: string | null;
  tapeName: string | null;
  demoVideo: string | null;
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

export function loadDeployment(value: unknown): Deployment {
  const hits = placeholderPaths(value);
  if (hits.length > 0) throw new PlaceholderError(hits);
  const root = needRecord(value, "(root)");
  if (root.status === "placeholder") throw new PlaceholderError(["status"]);
  if (root.status !== "fixture" && root.status !== "recorded") throw new Error("Expected status fixture or recorded");
  if (root.chainId !== 196) throw new Error("Expected X Layer chain ID 196");
  if (typeof root.fork !== "boolean") throw new Error("Expected fork to be a boolean");
  if (typeof root.network !== "string" || root.network.length === 0) throw new Error("Expected a network name");
  const circuits = needRecord(root.circuits, "circuits");
  const access = needRecord(root.access, "access");
  const token = address(needString(root, "token", "token"), "token");
  if (token !== USDT0) throw new Error("Expected X Layer USDT0 as token");
  const repo = needString(access, "repo", "access.repo");
  if (!repo.startsWith("https://")) throw new Error("Expected an https repo URL");
  return {
    network: root.network,
    chainId: 196,
    fork: root.fork,
    status: root.status,
    note: needString(root, "note", "note"),
    token,
    processor: address(needString(root, "processor", "processor"), "processor"),
    circuits: {
      pricing: circuitId(circuits.pricing, "circuits.pricing"),
      claims: circuitId(circuits.claims, "circuits.claims"),
      policyFrom: circuitId(circuits.policyFrom, "circuits.policyFrom"),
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
      deweb: optionalString(access.deweb, "access.deweb"),
      tapeName: optionalString(access.tapeName, "access.tapeName"),
      demoVideo: optionalString(access.demoVideo, "access.demoVideo"),
    },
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
  const where = origin(deployment);
  const deweb = missing(access.deweb, "not published. The page source is app/index.html.");
  const tape = missing(access.tapeName, "not bound");
  const video = missing(access.demoVideo, "Not recorded yet.");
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
      "Ceiling reads an agent's spending rules from a TapeOut policy chip, proves a daily ceiling, and sells discretionary cover for up to seven days of that ceiling in USDT0. On main, the vault asks the chip before paying, CoverDesk quotes through the pricing chip, and ClaimsDesk pays a flagged payment from a fully reserved pool. Trigger B is on open pull request #4 and is fork-demonstrated by Foundry tests that warp the clock. It is not a finished mainnet payout: review opens only after a 72-hour refund window, so it cannot complete before the 7 December 2026 deadline. The X Layer fork test on that branch settles trigger A.",
    ),
    row(
      "Target users and how to reach them",
      "Owners of agents that spend money, plus the platforms that host those agents and the liquidity providers who fund the pool. The plan reaches owners through the event community, OKX AI listings, an Onchain OS skill, and x402 directories. Those listings, the skill, and the x402 endpoint are not in this tree. Liquidity providers are reached through X Layer channels once a pool is deployed.",
    ),
    row(
      "Revenue model",
      "CoverDesk sends 15% of each premium to the treasury (contracts/src/CoverDesk.sol). The plan also prices a flat $1 setup fee and $5 per certificate for a chip built elsewhere. Those two fees are not functions in this tree.",
    ),
    row(
      "Why users pay and keep using",
      "Standard business policies now exclude AI. At the v1 rate in docs/PLAN.md, a week of cover is about 5% to 11% of one day's ceiling, and CoverDesk locks the cover for seven days. A public certificate is the check a counterparty can run. There is no live OKX AI badge yet.",
    ),
    row(
      "Processor and circuit IDs",
      `Processor ${deployment.processor}; pricing chip #${circuits.pricing}; claims chip #${circuits.claims}; policy chips #${circuits.policyFrom} onward. ${where}`,
    ),
    row(
      "Access link",
      `Repo: [GitHub repository](${access.repo}). DeWEB: ${deweb} Tape name: ${tape}.`,
    ),
    row(
      "TapeOut features used",
      "In this repository: NAND netlists (chips/netlist.ts), eval on pay, quote, and settle (contracts/src/CeilingVault.sol, CoverDesk.sol, ClaimsDesk.sol), and P1-P6 proofs (prover/proof.ts). chips/tapeout.ts rehearses tape-out on a fork. There is no tape-out contract. A flat-fee tape-out service is an operator wallet in api/, and that directory is not in this tree. Open pull request #4 stores an optional sealedRef on file and does not post a TAP-12 hub record. Containers, a published DeWEB site, TapeSend, TapeCode, FabX-style REF cells, and x402 are not in this tree.",
    ),
    row(
      "Built during the event",
      "Yes. This repository was started for X Layer TapeOut Accelerate (deadline 7 December 2026, 23:59 UTC). The chips, prover, contracts, and single-file app were written for the event. Mainnet tape-out, a live site, and a paid mainnet claim are not done. Trigger B cannot finish on mainnet before that deadline.",
    ),
    row("Demo video", video),
    "",
    "## Judging map",
    "",
    "| Criterion | What Ceiling shows | Evidence a judge can open |",
    "| --- | --- | --- |",
    row(
      "User value and commercial potential",
      "Discretionary cover for a bound an insurer can check, with a 15% treasury share coded on main. Not a regulated insurance product, and not yet a mainnet book of business.",
      "docs/PLAN.md. contracts/src/CoverDesk.sol. No mainnet premium or paid claim is in this deployments file.",
    ),
    row(
      "Innovation",
      "The prover checks six properties of a NAND policy chip. Anyone can challenge a registered certificate on main. A browser re-check is not in the app.",
      "prover/proof.ts. prover/cli.ts. contracts/src/CertificateRegistry.sol challenge. app/index.html reads the stored certificate and does not re-prove it.",
    ),
    row(
      "Ecosystem integration",
      "Pay, quote, and settle call eval. USDT0 is the pool and premium token. DeWEB publishing, TapeSend, TAP-12 hub records, and x402 are planned. Pull request #4 adds a bytes32 sealedRef hook only.",
      `${where} Processor ${deployment.processor}. Pricing chip ${circuits.pricing}. Claims chip ${circuits.claims}. Policy chips from ${circuits.policyFrom}. USDT0 ${deployment.token}.`,
    ),
    row(
      "Product readiness and UX",
      "The single-file app can create a vault, quote and buy cover, read a certificate, deposit, and file or settle a trigger A claim. It does not tape out a chip and it does not buy cover over x402.",
      "app/index.html. app/build.mjs. The fork fixture has the address keys the builder reads. The mainnet example is not a build input until its placeholders are gone.",
    ),
    row(
      "Demo video",
      "The shot list is docs/VIDEO_SHOTLIST.md. The $5,000 attempt is Held, not a refusal. The attack is staged. Trigger B is not a finished mainnet scene.",
      video,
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
    "",
    "## What this draft does not claim",
    "",
    "- The $5,000 demo payment is Held. It is not a refusal. A separate $5.01 payment on the demo policy is the one the rehearsal marks Refused.",
    "- Trigger B is fork-demonstrated by Foundry tests that warp the clock on open pull request #4. The X Layer fork test on that branch settles trigger A. A live trigger B payout cannot finish before the deadline.",
    "- x402, a published DeWEB site, TapeCode, a REF cell library, containers, TapeSend, and TAP-12 hub records are not in this tree.",
    "- The app does not re-run the proof in the browser.",
    "- Accepted v1 limits are in docs/AUDIT-REPORT.md. Cover purchases can lock free pool capital. LP pricing ignores unearned premium and pending claims. The term cap, the breaker baseline, trigger lock-in, a flagger threshold fixed at 2, and an event-only sealedRef stay in v1. H-01 and the other listed fixes are landing on pull request #4 and are not on main.",
    "- Do not paste fixture addresses into the form as live mainnet addresses. Regenerate from deployments/xlayer-mainnet.json after that file exists.",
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
