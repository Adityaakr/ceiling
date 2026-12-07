#!/usr/bin/env node
// Merge a Foundry dry-run or broadcast journal into deployments/xlayer-mainnet.json.
// Reads public addresses only. Refuses to write anything that looks like a key.
// Imports parseTapeoutChips and tapeoutToDeployInput from deployments/chips.ts.

import { createHash } from "node:crypto";
import { readFile, rename, writeFile } from "node:fs/promises";
import { AbiCoder, getAddress, id } from "ethers";
import { parseTapeoutChips, tapeoutToDeployInput } from "../deployments/chips.ts";

const USDT0 = "0x779Ded0c9e1022225f8E0630b35a9b54bE713736";
const FORBIDDEN = /key|mnemonic|secret|password|priv/i;

const usage = `Usage:
  write-deployment.mjs prepare-input --deployments <file> [--chips <file>] --out <file>
  write-deployment.mjs plan --dry-run <journal> --deployments <file>
  write-deployment.mjs write --broadcast <journal> --deployments <file> [--rpc <url>]
  write-deployment.mjs verify-manifest --deployments <file>`;

function arg(name) {
  const index = process.argv.indexOf(name);
  if (index === -1 || !process.argv[index + 1]) throw new Error(`Missing ${name}\n${usage}`);
  return process.argv[index + 1];
}

function optionalArg(name) {
  const index = process.argv.indexOf(name);
  if (index === -1 || !process.argv[index + 1]) return undefined;
  return process.argv[index + 1];
}

function assertNoSecrets(value, path = "") {
  if (Array.isArray(value)) return value.forEach((item, i) => assertNoSecrets(item, `${path}[${i}]`));
  if (value && typeof value === "object") {
    for (const [key, child] of Object.entries(value)) {
      if (FORBIDDEN.test(key)) throw new Error(`Refusing to write ${path}.${key}`);
      assertNoSecrets(child, path ? `${path}.${key}` : key);
    }
    return;
  }
  const key = process.env.CEILING_DEPLOYER_KEY ?? "";
  if (key && typeof value === "string" && value.toLowerCase().includes(key.toLowerCase().replace(/^0x/, ""))) {
    throw new Error("Refusing to write a deployer key");
  }
}

function address(value, label) {
  const parsed = getAddress(value);
  if (parsed === "0x0000000000000000000000000000000000000000") throw new Error(`Zero address: ${label}`);
  return parsed;
}

function lower(value) {
  return address(value, "address").toLowerCase();
}

function parsePlan(value) {
  const text = (typeof value === "string" ? value : String(value ?? "")).replaceAll("\\n", "\n");
  const fields = {};
  for (const line of text.split(/\n/)) {
    if (!line) continue;
    const eq = line.indexOf("=");
    if (eq === -1) throw new Error(`Bad plan line: ${line}`);
    fields[line.slice(0, eq)] = line.slice(eq + 1);
  }
  for (const key of [
    "pool", "factory", "vaultImplementation", "registry", "cover", "flags", "claims", "vaultCodehash",
    "deployer", "owner", "treasury", "prover", "flagger", "flagger2",
    "guardian", "flagOwner", "pricingAdmin", "reviewerA", "reviewerB", "reviewerC",
  ]) {
    if (!fields[key]) throw new Error(`Dry-run plan is missing ${key}`);
  }
  return fields;
}

function journalTransactions(journal) {
  if (!journal || !Array.isArray(journal.transactions)) throw new Error("Broadcast journal has no transactions");
  return journal.transactions;
}

function creationHash(transactions) {
  const hash = createHash("sha256");
  for (const tx of transactions) {
    const input = tx.transaction?.input;
    if (typeof input !== "string" || !/^0x[0-9a-fA-F]*$/.test(input)) throw new Error("Journal transaction is missing input");
    hash.update(Buffer.from(input.slice(2), "hex"));
  }
  return `0x${hash.digest("hex")}`;
}

function gasUsed(transactions) {
  return transactions.reduce((sum, tx) => sum + Number(BigInt(tx.transaction.gas)), 0);
}

function canonical(fields) {
  return Object.keys(fields).sort().map(key => `${key}=${fields[key]}`).join("\n") + "\n";
}

function confirmHash(fields) {
  return createHash("sha256").update(canonical(fields)).digest("hex");
}

function planFields(scriptPlan, transactions) {
  const fields = {
    chainId: scriptPlan.chainId,
    token: lower(scriptPlan.token),
    processor: lower(scriptPlan.processor),
    policyChip: scriptPlan.policyChip,
    pricingChip: scriptPlan.pricingChip,
    claimsChip: scriptPlan.claimsChip,
    deployer: lower(scriptPlan.deployer),
    owner: lower(scriptPlan.owner),
    treasury: lower(scriptPlan.treasury),
    prover: lower(scriptPlan.prover),
    flagger: lower(scriptPlan.flagger),
    flagger2: lower(scriptPlan.flagger2),
    guardian: lower(scriptPlan.guardian),
    flagOwner: lower(scriptPlan.flagOwner),
    pricingAdmin: lower(scriptPlan.pricingAdmin),
    reviewerA: lower(scriptPlan.reviewerA),
    reviewerB: lower(scriptPlan.reviewerB),
    reviewerC: lower(scriptPlan.reviewerC),
    certBond: scriptPlan.certBond,
    pool: lower(scriptPlan.pool),
    factory: lower(scriptPlan.factory),
    vaultImplementation: lower(scriptPlan.vaultImplementation),
    registry: lower(scriptPlan.registry),
    cover: lower(scriptPlan.cover),
    flags: lower(scriptPlan.flags),
    claims: lower(scriptPlan.claims),
    vaultCodehash: scriptPlan.vaultCodehash.toLowerCase(),
    creationHash: creationHash(transactions),
  };
  if (!/^0x[0-9a-f]{64}$/.test(fields.vaultCodehash)) throw new Error("vaultCodehash is not 32 bytes");
  const creates = new Map(transactions.filter(tx => tx.transactionType === "CREATE").map(tx => [tx.contractName, tx.contractAddress]));
  for (const [name, key] of [["CoverPool", "pool"], ["VaultFactory", "factory"], ["CertificateRegistry", "registry"], ["CoverDesk", "cover"], ["FlagRegistry", "flags"], ["ClaimsDesk", "claims"]]) {
    if (!creates.has(name)) continue;
    if (lower(creates.get(name)) !== fields[key]) throw new Error(`${name} address does not match the script plan`);
  }
  return fields;
}

function returnPlan(journal) {
  const returns = journal.returns ?? {};
  const entry = returns.plan ?? returns.result ?? Object.values(returns)[0];
  if (!entry) throw new Error("Dry-run journal has no script return value");
  return parsePlan(entry.value ?? entry);
}

async function readJson(path) {
  return JSON.parse(await readFile(path, "utf8"));
}

function orderedDocument(existing, updates) {
  const merged = { ...existing, ...updates };
  assertNoSecrets(merged);
  const order = [
    "$schema", "format", "chainId", "token", "processor", "policyChip", "pricingChip", "claimsChip",
    "pool", "factory", "vaultImplementation", "registry", "cover", "claims", "flags", "vaultCodehash",
    "deployBlock", "transactions", "roles", "certBond",
  ];
  const document = {};
  for (const key of order) if (key in merged) document[key] = merged[key];
  for (const key of Object.keys(merged).sort()) if (!(key in document)) document[key] = merged[key];
  return document;
}

async function cmdPrepareInput() {
  const deploymentsPath = arg("--deployments");
  const chipsPath = optionalArg("--chips");
  const outPath = arg("--out");
  const existing = await readJson(deploymentsPath);
  const source = chipsPath ? await readJson(chipsPath) : existing;
  const parsed = parseTapeoutChips(source);
  const deployInput = tapeoutToDeployInput(parsed);
  const token = existing.token ? address(existing.token, "token") : USDT0;
  const staged = { ...deployInput, token };
  assertNoSecrets(staged);
  await writeFile(outPath, `${JSON.stringify(staged, null, 2)}\n`, { mode: 0o644 });
}

async function cmdPlan() {
  const journal = await readJson(arg("--dry-run"));
  const transactions = journalTransactions(journal);
  const fields = planFields(returnPlan(journal), transactions);
  const text = canonical(fields);
  process.stdout.write(text);
  process.stdout.write(`gas=${gasUsed(transactions)}\n`);
  process.stdout.write(`confirm=${confirmHash(fields)}\n`);
}

function txHash(tx) {
  const hash = tx.hash ?? tx.transaction?.hash;
  if (typeof hash !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(hash)) return "";
  return hash.toLowerCase();
}

function receiptBlock(journal, hash) {
  const receipt = (journal.receipts ?? []).find(item => (item.transactionHash ?? "").toLowerCase() === hash);
  if (!receipt) return null;
  const block = Number(receipt.blockNumber);
  return Number.isSafeInteger(block) ? block : null;
}

async function vaultCodehash(rpc, factory) {
  const selector = id("vaultCodehash()").slice(0, 10);
  const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_call", params: [{ to: factory, data: selector }, "latest"] });
  const response = await fetch(rpc, { method: "POST", headers: { "content-type": "application/json" }, body });
  const payload = await response.json();
  if (payload.error) throw new Error(payload.error.message ?? "vaultCodehash call failed");
  const value = String(payload.result ?? "");
  if (!/^0x[0-9a-fA-F]{64}$/.test(value)) throw new Error("vaultCodehash call returned no bytes32");
  return value.toLowerCase();
}

async function cmdWrite() {
  const journal = await readJson(arg("--broadcast"));
  const deploymentsPath = arg("--deployments");
  const existing = await readJson(deploymentsPath);
  const chipsPath = optionalArg("--chips");
  const chipSource = chipsPath ? await readJson(chipsPath) : existing;
  const parsedChips = parseTapeoutChips(chipSource);
  const deployInput = tapeoutToDeployInput(parsedChips);
  const transactions = journalTransactions(journal);
  if (!journal.receipts?.length) throw new Error("Broadcast journal has no receipts; refusing to record a dry run");
  const failed = journal.receipts.filter(item => item.status !== "0x1" && item.status !== 1 && item.status !== "0x01");
  if (failed.length) throw new Error("Broadcast journal has a failed receipt");

  const byName = new Map(transactions.filter(tx => tx.transactionType === "CREATE").map(tx => [tx.contractName, tx]));
  const configure = transactions.find(tx => typeof tx.function === "string" && tx.function.startsWith("configure("));
  const names = {
    pool: "CoverPool",
    factory: "VaultFactory",
    registry: "CertificateRegistry",
    cover: "CoverDesk",
    flags: "FlagRegistry",
    claims: "ClaimsDesk",
  };
  const recorded = {};
  const blocks = [];
  for (const [key, name] of Object.entries(names)) {
    const tx = byName.get(name);
    const hash = tx && txHash(tx);
    if (!hash) throw new Error(`Broadcast journal is missing ${name}`);
    recorded[key] = hash;
    const block = receiptBlock(journal, hash);
    if (block != null) blocks.push(block);
  }
  if (!configure) throw new Error("Broadcast journal is missing configure");
  const configureHash = txHash(configure);
  if (!configureHash) throw new Error("configure transaction has no hash");
  recorded.configure = configureHash;
  const configureBlock = receiptBlock(journal, configureHash);
  if (configureBlock != null) blocks.push(configureBlock);

  const factory = address(byName.get("VaultFactory").contractAddress, "factory");
  const rpc = process.argv.includes("--rpc") ? arg("--rpc") : "https://rpc.xlayer.tech";
  const codehash = await vaultCodehash(rpc, factory);
  const updates = {
    format: existing.format ?? "ceiling-deployment/1",
    ...deployInput,
    token: existing.token ? address(existing.token, "token") : USDT0,
    pool: address(byName.get("CoverPool").contractAddress, "pool"),
    factory,
    vaultImplementation: address(implementationOf(byName.get("VaultFactory")), "vault"),
    registry: address(byName.get("CertificateRegistry").contractAddress, "registry"),
    cover: address(byName.get("CoverDesk").contractAddress, "cover"),
    flags: address(byName.get("FlagRegistry").contractAddress, "flags"),
    claims: address(byName.get("ClaimsDesk").contractAddress, "claims"),
    vaultCodehash: codehash,
    deployBlock: configureBlock ?? (blocks.length ? Math.max(...blocks) : null),
    transactions: recorded,
    roles: {
      deployer: address(byName.get("CoverPool").transaction.from, "deployer"),
      owner: envAddress("CEILING_OWNER"),
      treasury: envAddress("CEILING_TREASURY"),
      prover: envAddress("CEILING_PROVER"),
      flagger: envAddress("CEILING_FLAGGER"),
      flagger2: envAddress("CEILING_FLAGGER_2"),
      guardian: envAddress("CEILING_GUARDIAN"),
      flagOwner: envAddress("CEILING_FLAG_OWNER"),
      pricingAdmin: envAddress("CEILING_PRICING_ADMIN"),
      reviewerA: envAddress("CEILING_REVIEWER_A"),
      reviewerB: envAddress("CEILING_REVIEWER_B"),
      reviewerC: envAddress("CEILING_REVIEWER_C"),
    },
    certBond: process.env.CEILING_CERT_BOND ?? existing.certBond ?? "0",
  };
  if (!/^(0|[1-9][0-9]*)$/.test(String(updates.certBond))) throw new Error("CEILING_CERT_BOND is not a decimal integer");
  const document = orderedDocument(existing, updates);
  const tmp = `${deploymentsPath}.tmp`;
  await writeFile(tmp, `${JSON.stringify(document, null, 2)}\n`, { mode: 0o644 });
  await rename(tmp, deploymentsPath);
  process.stdout.write(`wrote ${deploymentsPath}\n`);
}

function implementationOf(factoryTx) {
  const extra = factoryTx.additionalContracts ?? [];
  const vault = extra.find(item => item.contractName === "CeilingVault");
  if (!vault?.address && !vault?.contractAddress) throw new Error("VaultFactory transaction is missing the CeilingVault implementation");
  return vault.address ?? vault.contractAddress;
}

function envAddress(name) {
  const value = process.env[name];
  if (!value) throw new Error(`Set ${name} to a public address`);
  return address(value, name);
}

function manifestEntry(name, spec, types, values) {
  return {
    name,
    spec,
    args: AbiCoder.defaultAbiCoder().encode(types, values),
  };
}

async function cmdVerifyManifest() {
  const file = await readJson(arg("--deployments"));
  const need = (key) => {
    if (file[key] == null || file[key] === "" || file[key] === 0 || /^0x0+$/.test(String(file[key]))) {
      throw new Error(`deployments file has no ${key}; deploy before verifying`);
    }
    return key.endsWith("Chip") || key === "certBond" ? String(file[key]) : address(file[key], key);
  };
  const role = (key) => {
    const value = file.roles?.[key];
    if (!value) throw new Error(`deployments file has no roles.${key}`);
    return address(value, `roles.${key}`);
  };
  const bond = file.certBond ?? "0";
  const entries = [
    {
      address: need("pool"),
      ...manifestEntry("CoverPool", "src/CoverPool.sol:CoverPool", ["address", "address"], [need("token"), role("guardian")]),
    },
    {
      address: need("vaultImplementation"),
      ...manifestEntry("CeilingVault", "src/CeilingVault.sol:CeilingVault", ["address"], [need("pool")]),
    },
    {
      address: need("factory"),
      ...manifestEntry("VaultFactory", "src/VaultFactory.sol:VaultFactory", ["address"], [need("pool")]),
    },
    {
      address: need("registry"),
      ...manifestEntry(
        "CertificateRegistry",
        "src/CertificateRegistry.sol:CertificateRegistry",
        ["address", "address", "uint256"],
        [need("processor"), role("prover"), bond],
      ),
    },
    {
      address: need("cover"),
      ...manifestEntry(
        "CoverDesk",
        "src/CoverDesk.sol:CoverDesk",
        ["address", "address", "address", "address", "address", "uint256"],
        [need("registry"), need("factory"), need("pool"), role("treasury"), role("pricingAdmin"), need("pricingChip")],
      ),
    },
    {
      address: need("flags"),
      ...manifestEntry(
        "FlagRegistry",
        "src/FlagRegistry.sol:FlagRegistry",
        ["address", "address[]"],
        [role("flagOwner"), [role("flagger"), role("flagger2")]],
      ),
    },
    {
      address: need("claims"),
      ...manifestEntry(
        "ClaimsDesk",
        "src/ClaimsDesk.sol:ClaimsDesk",
        ["address", "address", "uint256", "address", "address", "address"],
        [need("cover"), need("flags"), need("claimsChip"), role("reviewerA"), role("reviewerB"), role("reviewerC")],
      ),
    },
  ];
  process.stdout.write(`${JSON.stringify(entries, null, 2)}\n`);
}

const command = process.argv[2];
const commands = {
  "prepare-input": cmdPrepareInput,
  plan: cmdPlan,
  write: cmdWrite,
  "verify-manifest": cmdVerifyManifest,
};
if (!commands[command]) {
  process.stderr.write(`${usage}\n`);
  process.exit(2);
}
try {
  await commands[command]();
} catch (error) {
  process.stderr.write(`${error.message}\n`);
  process.exit(1);
}
