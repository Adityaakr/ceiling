import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Contract } from "ethers";
import {
  BEM, BUDGETS, CHIP_NAMES, FACTORY, ROLE_NAMES, USDT0, abi, errorText, evaluatePreflight, flagString,
  formatBalances, formatTable, makeProvider, loadRecord, parseBudget, parseRolesFile, parseStage,
  parseTapeoutState, preflightExit, redact, resolveRoles, resolveRpc, rolesFromEnv, takeFlags,
  type ChipName, type ChipReading, type DeploymentFile, type PreflightSnapshot,
  type Roles, type StageName, type Wiring, assertPublicAddress, circuitId, isLoopbackRpc,
} from "./shared.js";

const root = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const HELP = `Usage: npm run preflight -- [options]

Read-only go/no-go for the current mainnet stage. No key is read or printed.
Public desk addresses: CEILING_FLAGGER_2, CEILING_REVIEWER_A, CEILING_REVIEWER_B, CEILING_REVIEWER_C.

  --stage all|roles|fund|chips|deploy|pool|insure   default all
  --budget standard|micro   threshold profile, default standard (or CEILING_BUDGET)
  --roles <file>            public role addresses, default deployments/roles.json
  --deployments <file>      default deployments/xlayer-mainnet.json when it exists
  --rpc <url>               default XLAYER_RPC_URL or https://rpc.xlayer.tech
  --certificate <id>        check this certificate during --stage insure
  --limit <cents>           cover limit for the free-capital check (default 14000 standard, 600 micro)
`;

const FLAGS = {
  boolean: [] as const,
  value: ["stage", "budget", "roles", "deployments", "rpc", "certificate", "limit"] as const,
};

async function readJson(file: string): Promise<unknown> {
  const text = await readFile(file, "utf8");
  if (text.length > 1_000_000) throw new Error("Refusing a file larger than 1 MB");
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new Error(`${path.basename(file)} is not valid JSON`);
  }
}

function existing(file: string): string | undefined {
  return existsSync(file) ? file : undefined;
}

async function collect(snapshot: PreflightSnapshot, provider: ReturnType<typeof makeProvider>,
  deployment: DeploymentFile | undefined): Promise<void> {
  const network = await provider.getNetwork().catch(error => {
    snapshot.chainError = errorText(error);
    return undefined;
  });
  if (network) snapshot.chainId = network.chainId;
  const block = await provider.getBlock("latest").catch(error => {
    snapshot.rpcError = errorText(error);
    return undefined;
  });
  if (block) {
    snapshot.blockNumber = BigInt(block.number);
    snapshot.blockTimestamp = BigInt(block.timestamp);
  }
  const syncing = await provider.send("eth_syncing", []).catch(error => {
    snapshot.rpcError = snapshot.rpcError ?? errorText(error);
    return undefined;
  });
  if (syncing !== undefined) snapshot.syncing = syncing !== false;
  const token = new Contract(USDT0, abi.erc20, provider);
  const bem = new Contract(BEM, abi.erc20, provider);
  const [tokenCode, bemCode, usdtDecimals, bemDecimals] = await Promise.all([
    provider.getCode(USDT0).catch(() => "0x"),
    provider.getCode(BEM).catch(() => "0x"),
    token.decimals().catch(() => undefined),
    bem.decimals().catch(() => undefined),
  ]);
  snapshot.tokenCode = tokenCode !== "0x";
  snapshot.bemCode = bemCode !== "0x";
  if (usdtDecimals !== undefined) snapshot.usdtDecimals = Number(usdtDecimals);
  if (bemDecimals !== undefined) snapshot.bemDecimals = Number(bemDecimals);

  if (snapshot.roles && snapshot.bemCode) {
    const balances = {} as NonNullable<PreflightSnapshot["balances"]>;
    const failures: string[] = [];
    for (const role of ROLE_NAMES) {
      const account = snapshot.roles[role];
      try {
        const [okb, bemBalance, usdt] = await Promise.all([
          provider.getBalance(account),
          bem.balanceOf(account) as Promise<bigint>,
          token.balanceOf(account) as Promise<bigint>,
        ]);
        balances[role] = { okb, bem: BigInt(bemBalance), usdt: BigInt(usdt) };
      } catch (error) {
        failures.push(`${role}: ${errorText(error)}`);
      }
    }
    if (failures.length === 0) snapshot.balances = balances;
    else snapshot.balanceError = failures.join("; ");
  }

  if (snapshot.processor) {
    try {
      const factory = new Contract(FACTORY, abi.factory, provider);
      snapshot.processorIsCpu = Boolean(await factory.isCPU(snapshot.processor));
      const processor = new Contract(snapshot.processor, abi.processor, provider);
      snapshot.chips = await Promise.all((snapshot.chips ?? []).map(async chip => {
        try {
          const info = await processor.circuitInfo(chip.id);
          return {
            ...chip,
            nIn: Number(info[0]), nOut: Number(info[1]), nState: Number(info[2]), gates: Number(info[3]),
          } satisfies ChipReading;
        } catch (error) {
          return { ...chip, error: errorText(error) };
        }
      }));
    } catch (error) {
      snapshot.processorError = errorText(error);
    }
  }

  if (deployment) await readDeployment(snapshot, provider, deployment);
  if (snapshot.certificate && deployment) {
    try {
      const registry = new Contract(deployment.registry, abi.registry, provider);
      const valid = Boolean(await registry.isValid(snapshot.certificate.id));
      snapshot.certificate.valid = valid;
      if (valid) {
        const got = await registry.get(snapshot.certificate.id);
        snapshot.certificate.capDay = BigInt(got.limits.capDay);
      }
    } catch (error) {
      snapshot.certificate.error = errorText(error);
    }
  }
}

async function codeAt(provider: ReturnType<typeof makeProvider>, address: string | undefined): Promise<boolean> {
  if (!address) return false;
  const code = await provider.getCode(address);
  return code !== "0x";
}

async function readDeployment(snapshot: PreflightSnapshot, provider: ReturnType<typeof makeProvider>,
  file: DeploymentFile): Promise<void> {
  const wiring: Wiring = { code: {} };
  try {
    const cover = new Contract(file.cover, abi.cover, provider);
    const pool = new Contract(file.pool, abi.pool, provider);
    const registry = new Contract(file.registry, abi.registry, provider);
    const factory = new Contract(file.factory, abi.vaultFactory, provider);
    const claims = new Contract(file.claims, abi.claims, provider);
    const addresses = {
      token: file.token, processor: file.processor, factory: file.factory, registry: file.registry,
      cover: file.cover, claims: file.claims, pool: file.pool, flags: file.flags,
    };
    await Promise.all((Object.keys(addresses) as (keyof typeof addresses)[]).map(async key => {
      wiring.code[key] = await codeAt(provider, addresses[key]);
    }));
    const [coverFactory, coverPool, coverRegistry, coverTreasury, coverPricing, poolToken, poolCover, poolClaims,
      registryProcessor, registryProver, factoryCodehash, claimsCover, claimsFlags, claimsChip, implementation] =
      await Promise.all([
        cover.factory(), cover.pool(), cover.registry(), cover.treasury(), cover.pricingChip(),
        pool.token(), pool.coverDesk(), pool.claimsDesk(), registry.processor(), registry.prover(),
        factory.vaultCodehash(), claims.cover(), claims.flags(), claims.claimsChip(), factory.implementation(),
      ]);
    wiring.coverFactory = String(coverFactory);
    wiring.coverPool = String(coverPool);
    wiring.coverRegistry = String(coverRegistry);
    wiring.coverTreasury = String(coverTreasury);
    wiring.coverPricingChip = BigInt(coverPricing);
    wiring.poolToken = String(poolToken);
    wiring.poolCover = String(poolCover);
    wiring.poolClaims = String(poolClaims);
    wiring.registryProcessor = String(registryProcessor);
    wiring.registryProver = String(registryProver);
    wiring.factoryCodehash = String(factoryCodehash);
    wiring.claimsCover = String(claimsCover);
    wiring.claimsFlags = String(claimsFlags);
    wiring.claimsChip = BigInt(claimsChip);
    wiring.coverAdmin = await cover.admin().then(String).catch(() => undefined);
    wiring.poolGuardian = await pool.guardian().then(String).catch(() => undefined);
    const impl = new Contract(String(implementation), abi.vault, provider);
    wiring.implementationPool = String(await impl.pool());
    if (file.flags && wiring.code.flags) {
      const flags = new Contract(file.flags, abi.flags, provider);
      wiring.flagsOwner = await flags.owner().then(String).catch(() => undefined);
      if (file.flagger) {
        wiring.flaggerListed = Boolean(await flags.flaggers(file.flagger));
        const second = snapshot.roles?.flagger2 ?? file.flagger2;
        if (second) wiring.flagger2Listed = Boolean(await flags.flaggers(second));
      }
    }
    if (wiring.code.claims && snapshot.roles) {
      try {
        const desk = new Contract(file.claims, [
          "function reviewerA() view returns (address)",
          "function reviewerB() view returns (address)",
          "function reviewerC() view returns (address)",
        ], provider);
        wiring.reviewers = {
          a: String(await desk.reviewerA()),
          b: String(await desk.reviewerB()),
          c: String(await desk.reviewerC()),
        };
      } catch {
        wiring.reviewersUnavailable = true;
      }
    }
    const totalAssets = BigInt(await pool.totalAssets());
    const locked = BigInt(await pool.locked());
    snapshot.pool = {
      totalAssets, locked,
      premiumsEarned: BigInt(await pool.premiumsEarned()),
      claimsPaid: BigInt(await pool.claimsPaid()),
    };
  } catch (error) {
    wiring.error = errorText(error);
  }
  snapshot.wiring = wiring;
}

function resolveProcessor(deployment: DeploymentFile | undefined, tapeout: ReturnType<typeof parseTapeoutState> | undefined,
  envAddress: string | undefined): { processor?: string; note?: string } {
  const sources: { name: string; value?: string }[] = [];
  if (deployment) sources.push({ name: "deployment", value: deployment.processor });
  if (tapeout?.processor) sources.push({ name: "tape-out state", value: tapeout.processor });
  if (envAddress) sources.push({ name: "CEILING_PROCESSOR", value: assertPublicAddress(envAddress, "CEILING_PROCESSOR") });
  const first = sources[0];
  if (!first?.value) return {};
  const other = sources.slice(1).find(source => source.value !== first.value);
  if (other) return { note: `processor disagrees between ${first.name} and ${other.name}` };
  return { processor: first.value };
}

function resolveChip(name: ChipName, deployment: DeploymentFile | undefined,
  tapeout: ReturnType<typeof parseTapeoutState> | undefined, envValue: string | undefined):
  { id?: string; note?: string } {
  const field = `${name}Chip` as "pricingChip" | "claimsChip" | "policyChip";
  const sources: { name: string; value?: string }[] = [];
  if (deployment?.circuits?.[name]) sources.push({ name: "circuits", value: deployment.circuits[name] });
  if (deployment?.[field]) sources.push({ name: "deployment", value: deployment[field] });
  if (tapeout?.chips[name]) sources.push({ name: "tape-out state", value: tapeout.chips[name] });
  if (envValue) sources.push({ name: `CEILING_${name.toUpperCase()}_CHIP`, value: circuitId(envValue, name) });
  const first = sources[0];
  if (!first?.value) return {};
  const other = sources.slice(1).find(source => source.value !== first.value);
  if (other) return { note: `${name} id disagrees between ${first.name} and ${other.name}` };
  return { id: first.value };
}

function mergeTapeout(record: ReturnType<typeof parseTapeoutState> | undefined,
  journal: ReturnType<typeof parseTapeoutState> | undefined):
  { value?: ReturnType<typeof parseTapeoutState>; note?: string } {
  if (!record) return { value: journal };
  if (!journal) return { value: record };
  if (record.processor && journal.processor && record.processor !== journal.processor) {
    return { note: "processor disagrees between the deployment record and the tape-out state" };
  }
  for (const name of CHIP_NAMES) {
    if (record.chips[name] && journal.chips[name] && record.chips[name] !== journal.chips[name]) {
      return { note: `${name} id disagrees between the deployment record and the tape-out state` };
    }
  }
  return { value: { processor: record.processor ?? journal.processor, chips: { ...journal.chips, ...record.chips } } };
}

async function main(): Promise<number> {
  const flags = takeFlags(process.argv.slice(2), FLAGS);
  if (flags.help) {
    console.log(HELP);
    return 0;
  }
  const stage: StageName = parseStage(flagString(flags, "stage"));
  const budget = parseBudget(flagString(flags, "budget") ?? process.env.CEILING_BUDGET);
  const rolesPath = flagString(flags, "roles") ?? existing(path.join(root, "deployments", "roles.json"));
  const deploymentPath = flagString(flags, "deployments")
    ?? existing(path.join(root, "deployments", "xlayer-mainnet.json"));
  const fileRoles = rolesPath ? parseRolesFile(await readJson(rolesPath)) : {};
  const explicitRoles = flagString(flags, "roles") !== undefined;
  let deployment: DeploymentFile | undefined;
  let deploymentError: string | undefined;
  let tapeoutOnly = false;
  let recordChips: ReturnType<typeof parseTapeoutState> | undefined;
  if (deploymentPath) {
    try {
      const loaded = loadRecord(await readJson(deploymentPath));
      deployment = loaded.deployment;
      tapeoutOnly = loaded.tapeoutOnly;
      if (loaded.processor || Object.keys(loaded.chips).length > 0) {
        recordChips = { processor: loaded.processor, chips: loaded.chips };
      }
    } catch (error) {
      deploymentError = errorText(error);
    }
  }
  const tapeoutPath = process.env.CEILING_TAPEOUT_STATE;
  const journal = tapeoutPath ? parseTapeoutState(await readJson(tapeoutPath)) : undefined;
  const mergedTape = mergeTapeout(recordChips, journal);
  const tapeout = mergedTape.value;
  const fromEnv = rolesFromEnv(process.env);
  const merged: Partial<Roles> = explicitRoles ? { ...fromEnv, ...fileRoles } : { ...fileRoles, ...fromEnv };
  if (!merged.treasury && deployment?.treasury) merged.treasury = deployment.treasury;
  if (!merged.prover && deployment?.prover) merged.prover = deployment.prover;
  if (!merged.flagger && deployment?.flagger) merged.flagger = deployment.flagger;
  if (!merged.flagger2 && deployment?.flagger2) merged.flagger2 = deployment.flagger2;
  if (!merged.reviewerA && deployment?.reviewerA) merged.reviewerA = deployment.reviewerA;
  if (!merged.reviewerB && deployment?.reviewerB) merged.reviewerB = deployment.reviewerB;
  if (!merged.reviewerC && deployment?.reviewerC) merged.reviewerC = deployment.reviewerC;
  const resolved = resolveRoles(merged);
  const processor = deploymentError ? {} : resolveProcessor(deployment, tapeout, process.env.CEILING_PROCESSOR);
  const chipNotes: string[] = mergedTape.note ? [mergedTape.note] : [];
  const chips: ChipReading[] = [];
  if (!processor.note) {
    for (const name of CHIP_NAMES) {
      const envName = `CEILING_${name.toUpperCase()}_CHIP`;
      const resolvedChip = resolveChip(name, deployment, tapeout, process.env[envName]);
      if (resolvedChip.note) chipNotes.push(resolvedChip.note);
      else if (resolvedChip.id) chips.push({ name, id: resolvedChip.id });
    }
  }
  const limit = flagString(flags, "limit");
  if (limit !== undefined && !/^\d+$/.test(limit)) throw new Error("--limit must be a whole number of cents");
  const rpc = resolveRpc({
    flag: flagString(flags, "rpc"),
    env: process.env.XLAYER_RPC_URL,
    file: deployment?.readRpc,
    allowFile: true,
  });
  const snapshot: PreflightSnapshot = {
    nowSeconds: BigInt(Math.floor(Date.now() / 1000)),
    roles: resolved.roles,
    rolesError: resolved.error,
    processor: processor.processor,
    processorError: processor.note,
    chips,
    chipNote: chipNotes.join("; ") || undefined,
    deployment,
    deploymentError,
    tapeoutOnly,
    limitCents: limit === undefined ? BUDGETS[budget].limitCents : BigInt(limit),
    budget,
    forkRpc: isLoopbackRpc(rpc),
  };
  const certificate = flagString(flags, "certificate");
  if (certificate) snapshot.certificate = { id: certificate, valid: false };
  const provider = makeProvider(rpc);
  try {
    if (snapshot.forkRpc) {
      try {
        const info = await provider.send("anvil_nodeInfo", []);
        const forkBlock = Number(info?.forkConfig?.forkBlockNumber);
        snapshot.pinnedFork = Number.isSafeInteger(forkBlock) && forkBlock > 0;
      } catch {
        snapshot.pinnedFork = false;
      }
    }
    await collect(snapshot, provider, deployment);
    const checks = evaluatePreflight(snapshot, stage);
    console.log(redact(formatTable(checks)));
    if (snapshot.roles && snapshot.balances && snapshot.bemDecimals !== undefined) {
      console.log(redact(formatBalances(snapshot.roles, snapshot.balances, snapshot.bemDecimals)));
    }
    const code = preflightExit(checks);
    console.log(`\npreflight: ${code === 0 ? "GO" : "NO-GO"}`);
    return code;
  } finally {
    provider.destroy();
  }
}

try {
  process.exitCode = await main();
} catch (error) {
  console.error(redact(errorText(error)));
  process.exitCode = 1;
}
