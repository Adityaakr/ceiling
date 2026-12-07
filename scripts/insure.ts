import { readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Contract, JsonRpcSigner, Wallet, getAddress, type TransactionReceipt } from "ethers";
import {
  BUDGETS, CHIP_SHAPE, USDT_DECIMALS, abi, assertBytes32,
  assertPinnedFork, assertPublicAddress, authorizeSend, buildPlan, centsToBase, coverInterface,
  decimalFlag, decimalToBase, errorText, flagString, formatCents, formatUnits, insureSteps,
  makeProvider, parseBudget, planHash, premiumCents, premiumSplit, redact, remainingUsdt,
  resolveRoles, resolveRpc, rolesFromEnv, rpcHost, takeFlags, vaultFactoryInterface, wholeFlag,
  type DeploymentFile, type Plan, type SendMode, parseDeployment, parseRolesFile,
} from "./shared.js";

const root = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const HELP = `Usage: npm run insure -- [options]

Print a cover quote, or seed the pool. Dry-run is the default and sends nothing.

  --budget standard|micro  defaults profile (standard: 14000/$20, micro: 600/$2.50)
  --deployments <file>     default deployments/xlayer-mainnet.json
  --roles <file>           public owner and agent, default deployments/roles.json
  --certificate <id>       certificate to buy
  --limit <cents>          cover limit (default 14000 standard, 600 micro)
  --fund <usdt>            USDT0 transferred into the new vault (decimals ok, default 20 standard, 2.5 micro)
  --seed-pool <usdt>       USDT0 deposited into the pool by the owner (decimals ok)
  --vault <address>        use this vault instead of creating one
  --rpc <url>              default XLAYER_RPC_URL or https://rpc.xlayer.tech
  --send                   broadcast. Also requires --confirm and one env gate
  --confirm <hash>         hash printed by the dry run

Fork send:  CEILING_FORK_SEND=1, loopback http://127.0.0.1, --send, --confirm
Mainnet:    CEILING_MAINNET_SEND=1, --send, --confirm
The mainnet path reads CEILING_OWNER_KEY from the shell only after those gates pass.
`;

const FLAGS = {
  boolean: ["send"] as const,
  value: ["budget", "deployments", "roles", "certificate", "limit", "fund", "seed-pool", "vault", "rpc", "confirm"] as const,
};

interface InsureState {
  planHash: string;
  vault?: string;
  policyId?: string;
  steps: Record<string, string>;
}

async function readJson(file: string): Promise<unknown> {
  const text = await readFile(file, "utf8");
  if (text.length > 1_000_000) throw new Error("Refusing a file larger than 1 MB");
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new Error(`${path.basename(file)} is not valid JSON`);
  }
}

function stateFile(env: string | undefined): string {
  if (!env) throw new Error("Set CEILING_INSURE_STATE to an absolute path outside the repo");
  if (!path.isAbsolute(env)) throw new Error("CEILING_INSURE_STATE must be an absolute path");
  const resolved = path.resolve(env);
  const repo = path.resolve(root);
  if (resolved === repo || resolved.startsWith(repo + path.sep)) {
    throw new Error("CEILING_INSURE_STATE must be outside the repo");
  }
  if (path.basename(resolved).startsWith(".env")) throw new Error("Refusing a state file named like an env file");
  return resolved;
}

async function loadState(file: string, hash: string): Promise<InsureState> {
  try {
    const parsed = await readJson(file);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("State file is not an object");
    const state = parsed as InsureState;
    if (state.planHash !== hash) throw new Error("State file belongs to a different plan. Move it aside.");
    state.steps ??= {};
    return state;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { planHash: hash, steps: {} };
    throw error;
  }
}

async function saveState(file: string, state: InsureState): Promise<void> {
  const tmp = `${file}.${process.pid}.tmp`;
  await writeFile(tmp, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
  await rename(tmp, file);
}

function loadMainnetOwner(provider: ReturnType<typeof makeProvider>, owner: string): Wallet {
  const key = process.env.CEILING_OWNER_KEY;
  if (!key) throw new Error("Mainnet send needs CEILING_OWNER_KEY in the shell. It is not stored.");
  if (!/^0x[0-9a-fA-F]{64}$/.test(key)) throw new Error("CEILING_OWNER_KEY must be a hex private key");
  let wallet: Wallet;
  try {
    wallet = new Wallet(key, provider);
  } catch {
    throw new Error("CEILING_OWNER_KEY was rejected");
  }
  if (getAddress(wallet.address) !== owner) {
    throw new Error("CEILING_OWNER_KEY does not match the public owner address");
  }
  return wallet;
}

async function main(): Promise<number> {
  const flags = takeFlags(process.argv.slice(2), FLAGS);
  if (flags.help) {
    console.log(HELP);
    return 0;
  }
  const deploymentPath = flagString(flags, "deployments") ?? path.join(root, "deployments", "xlayer-mainnet.json");
  let deployment: DeploymentFile;
  try {
    deployment = parseDeployment(await readJson(deploymentPath));
  } catch (error) {
    const missing = (error as NodeJS.ErrnoException).code === "ENOENT";
    throw new Error(missing
      ? `${path.basename(deploymentPath)} is not on disk yet. The deployment writer creates it. No transaction was sent.`
      : errorText(error));
  }
  const rolesPath = flagString(flags, "roles") ?? path.join(root, "deployments", "roles.json");
  let fileRoles = {};
  try {
    fileRoles = parseRolesFile(await readJson(rolesPath));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const fromEnv = rolesFromEnv(process.env);
  const merged = flagString(flags, "roles") !== undefined
    ? { ...fromEnv, ...fileRoles } : { ...fileRoles, ...fromEnv };
  if (!merged.treasury && deployment.treasury) merged.treasury = deployment.treasury;
  if (!merged.prover && deployment.prover) merged.prover = deployment.prover;
  if (!merged.flagger && deployment.flagger) merged.flagger = deployment.flagger;
  if (!merged.flagger2 && deployment.flagger2) merged.flagger2 = deployment.flagger2;
  if (!merged.reviewerA && deployment.reviewerA) merged.reviewerA = deployment.reviewerA;
  if (!merged.reviewerB && deployment.reviewerB) merged.reviewerB = deployment.reviewerB;
  if (!merged.reviewerC && deployment.reviewerC) merged.reviewerC = deployment.reviewerC;
  const resolved = resolveRoles(merged);
  if (!resolved.roles) throw new Error(resolved.error ?? "Set the public owner and agent addresses. No transaction was sent.");
  const budget = parseBudget(flagString(flags, "budget") ?? process.env.CEILING_BUDGET);
  const profile = BUDGETS[budget];
  const owner = resolved.roles.owner;
  const agent = resolved.roles.agent;
  const certificate = flagString(flags, "certificate");
  const seedBase = decimalFlag(flags, "seed-pool", USDT_DECIMALS) ?? 0n;
  const fundBase = decimalFlag(flags, "fund", USDT_DECIMALS)
    ?? (certificate ? decimalToBase(profile.fundUsdt, USDT_DECIMALS) : 0n);
  const limit = wholeFlag(flags, "limit") ?? (certificate ? profile.limitCents : undefined);
  if (limit !== undefined && limit > 0xffffffffn) throw new Error("--limit does not fit in uint32");
  const vaultFlag = flagString(flags, "vault");
  const vault = vaultFlag ? assertPublicAddress(vaultFlag, "vault") : undefined;
  if (!certificate && fundBase > 0n) throw new Error("Funding a vault requires --certificate");
  insureSteps({ seedBaseUnits: seedBase, fundBaseUnits: fundBase, vault, certificate });

  const rpc = resolveRpc({
    flag: flagString(flags, "rpc"), env: process.env.XLAYER_RPC_URL, allowFile: false,
  });
  const provider = makeProvider(rpc);
  const notes: string[] = [];
  let ready = true;
  try {
    const network = await provider.getNetwork();
    const chainId = network.chainId;
    if (chainId !== 196n) {
      notes.push(`Chain ID is ${chainId}, expected 196`);
      ready = false;
    }
    const token = new Contract(deployment.token, abi.erc20, provider);
    const factory = new Contract(deployment.factory, abi.vaultFactory, provider);
    const registry = new Contract(deployment.registry, abi.registry, provider);
    const cover = new Contract(deployment.cover, abi.cover, provider);
    const pool = new Contract(deployment.pool, abi.pool, provider);
    let circuit: string | undefined;
    let premium: bigint | undefined;
    let localPremium: bigint | undefined;
    if (certificate) {
      if (limit === undefined) throw new Error("--limit is required with --certificate");
      try {
        const certId = assertBytes32(certificate, "certificate");
        const valid = Boolean(await registry.isValid(certId));
        if (!valid) {
          notes.push("Certificate is not valid");
          ready = false;
        }
        const got = await registry.get(certId);
        const limits = {
          capTx: BigInt(got.limits.capTx), capTxNew: BigInt(got.limits.capTxNew), capDay: BigInt(got.limits.capDay),
          capDayNew: BigInt(got.limits.capDayNew), holdAbove: BigInt(got.limits.holdAbove),
        };
        circuit = BigInt(got.circuitId).toString();
        const codehash = String(await factory.vaultCodehash()).toLowerCase();
        if (String(got.vaultCodehash).toLowerCase() !== codehash) {
          notes.push("Certificate vault code hash does not match VaultFactory");
          ready = false;
        }
        if (getAddress(String(await registry.processor())) !== deployment.processor) {
          notes.push("Registry processor does not match the deployment record");
          ready = false;
        }
        localPremium = premiumCents(limit, limits);
        premium = BigInt(await cover.quote(certId, limit));
        if (premium !== localPremium) {
          notes.push(`On-chain quote ${premium} cents disagrees with the formula ${localPremium}`);
          ready = false;
        }
        const processor = new Contract(deployment.processor, abi.processor, provider);
        const info = await processor.circuitInfo(circuit);
        const shape = CHIP_SHAPE.policy;
        if (Number(info[0]) !== shape.nIn || Number(info[1]) !== shape.nOut || Number(info[2]) !== 0) {
          notes.push("Policy chip shape is not 54 in, 2 out, 0 state");
          ready = false;
        }
      } catch (error) {
        notes.push(errorText(error));
        ready = false;
      }
    }
    let free = 0n;
    let poolRead = false;
    try {
      const totalAssets = BigInt(await pool.totalAssets());
      const locked = BigInt(await pool.locked());
      free = locked <= totalAssets ? totalAssets - locked : 0n;
      poolRead = true;
    } catch (error) {
      notes.push(errorText(error));
      ready = false;
    }
    if (poolRead && certificate && limit !== undefined) {
      const reserve = centsToBase(limit);
      if (free + seedBase < reserve) {
        notes.push(`Pool free capital plus seed is below the ${formatUnits(reserve, USDT_DECIMALS)} USDT0 reserve`);
        ready = false;
      }
    }
    let ownerUsdt = 0n;
    let ownerOkb = 0n;
    try {
      ownerUsdt = BigInt(await token.balanceOf(owner));
      ownerOkb = await provider.getBalance(owner);
    } catch (error) {
      notes.push(errorText(error));
      ready = false;
    }
    const premiumBase = premium === undefined ? 0n : premiumSplit(premium).base;
    if (ownerOkb === 0n) {
      notes.push("Owner has no OKB for gas");
      ready = false;
    }
    let activeVault = vault;
    if (vault) {
      const match = await vaultMatches(provider, deployment, vault, owner, agent, circuit);
      if (!match) {
        notes.push("Existing vault does not match the owner, agent, processor, and circuit");
        ready = false;
      }
    } else if (certificate && circuit !== undefined) {
      try {
        await factory.create.staticCall(owner, agent, deployment.processor, circuit);
      } catch (error) {
        notes.push(`create simulation failed: ${errorText(error)}`);
        ready = false;
      }
    }
    if (certificate && premium === undefined) {
      const shown = localPremium === undefined ? "premium unavailable" : `premium ${localPremium} cents (${formatCents(localPremium)})`;
      console.log(redact(["Ceiling insure (dry-run)", shown, ...notes.map(note => `note ${note}`),
        "confirm withheld until the quote, balances, and gates are ready", "no transaction was sent"].join("\n")));
      return 1;
    }
    if (activeVault && certificate && premium !== undefined && limit !== undefined) {
      const existing = await findPolicy(cover, activeVault, assertBytes32(certificate, "certificate"), limit);
      if (existing) {
        notes.push(`Policy ${existing} already matches this vault and limit. A send will not buy again.`);
        activeVault = vault;
      }
    }

    const plan: Plan = buildPlan({
      deployment, owner, agent, vault, certificate,
      circuitId: circuit, limitCents: limit, premiumCents: premium,
      fundBaseUnits: certificate ? fundBase : 0n, seedBaseUnits: seedBase,
    });
    const hash = planHash(plan);
    const completed = new Set<string>();
    if (process.env.CEILING_INSURE_STATE) {
      try {
        const existing = await loadState(stateFile(process.env.CEILING_INSURE_STATE), hash);
        for (const step of Object.keys(existing.steps ?? {})) completed.add(step);
        if (existing.policyId) completed.add("buy");
        if (!vault && existing.vault && certificate && premium !== undefined && limit !== undefined) {
          const policyId = await findPolicy(cover, existing.vault, assertBytes32(certificate, "certificate"), limit);
          if (policyId) completed.add("buy");
        }
      } catch (error) {
        if (flags.send) {
          notes.push(errorText(error));
          ready = false;
        }
      }
    }
    const need = remainingUsdt({
      seedBaseUnits: seedBase, fundBaseUnits: certificate ? fundBase : 0n, premiumBaseUnits: premiumBase,
      completed: [...completed],
    });
    if (ownerUsdt < need) {
      notes.push(`Owner has ${formatUnits(ownerUsdt, USDT_DECIMALS)} USDT0 and needs ${formatUnits(need, USDT_DECIMALS)}`);
      ready = false;
    }
    let mode: SendMode = "dry-run";
    let gateError: string | undefined;
    if (flags.send) {
      try {
        mode = authorizeSend({
          send: true,
          confirm: flagString(flags, "confirm"),
          rpc, chainId, mainnetSend: process.env.CEILING_MAINNET_SEND === "1",
          forkSend: process.env.CEILING_FORK_SEND === "1",
        });
      } catch (error) {
        gateError = errorText(error);
        ready = false;
      }
      if (mode === "mainnet" && deployment.fork === true) {
        gateError = "This deployment record is marked fork. Refusing a mainnet send.";
        ready = false;
      }
    }
    const willSend = Boolean(flags.send) && ready && !gateError && mode !== "dry-run";
    const fresh = plan.steps.some(step => !completed.has(step));
    const text = formatReport({
      mode: willSend ? mode : "dry-run", rpc, plan, hash: ready && !gateError ? hash : null,
      notes: gateError ? [...notes, gateError] : notes, premium, localPremium, free, ownerUsdt, ownerOkb, need,
      fresh,
    });
    console.log(text);
    if (!flags.send) return ready ? 0 : 1;
    if (!willSend) return 1;
    const confirm = flagString(flags, "confirm") ?? "";
    if (confirm.toLowerCase() !== hash.toLowerCase()) throw new Error("Confirm hash does not match this plan.");
    await send({
      mode, provider, deployment, plan, hash, owner, token, factory, cover, pool, fundBase, seedBase,
    });
    return 0;
  } finally {
    provider.destroy();
  }
}

async function vaultMatches(provider: ReturnType<typeof makeProvider>, deployment: DeploymentFile, vault: string,
  owner: string, agent: string, circuit: string | undefined): Promise<boolean> {
  const factory = new Contract(deployment.factory, abi.vaultFactory, provider);
  const code = new Contract(vault, abi.vault, provider);
  if (!await factory.isVault(vault)) return false;
  if (getAddress(String(await code.owner())) !== owner) return false;
  if (getAddress(String(await code.agent())) !== agent) return false;
  if (getAddress(String(await code.processor())) !== deployment.processor) return false;
  return circuit === undefined || BigInt(await code.circuitId()).toString() === circuit;
}

async function findPolicy(cover: Contract, vault: string, certificate: string, limit: bigint): Promise<string | undefined> {
  const count = BigInt(await cover.policyCount());
  const stop = count > 200n ? count - 200n : 0n;
  for (let id = count; id > stop; id--) {
    const policy = await cover.policy(id);
    if (getAddress(String(policy.vault)) === vault && String(policy.certId).toLowerCase() === certificate
      && BigInt(policy.limit) === limit) return id.toString();
  }
  return undefined;
}

function formatReport(input: {
  mode: SendMode; rpc: string; plan: Plan; hash: string | null; notes: string[];
  premium?: bigint; localPremium?: bigint; free: bigint; ownerUsdt: bigint; ownerOkb: bigint; need: bigint;
  fresh: boolean;
}): string {
  const split = input.premium === undefined ? undefined : premiumSplit(input.premium);
  const lines = [
    `Ceiling insure (${input.mode})`,
    `rpc ${rpcHost(input.rpc)}`,
    `owner ${input.plan.owner}`,
    `agent ${input.plan.agent}`,
    `certificate ${input.plan.certificate ?? "(none)"}`,
    `circuit ${input.plan.circuitId ?? "(none)"}`,
    `limit ${input.plan.limitCents === null ? "(none)" : `${input.plan.limitCents} cents (${formatCents(BigInt(input.plan.limitCents))})`}`,
    `premium ${input.premium === undefined ? "(none)" : `${input.premium} cents (${formatCents(input.premium)})`}`,
  ];
  if (input.localPremium !== undefined && input.premium === input.localPremium) {
    lines.push("quote matches the pricing formula");
  }
  if (split) {
    lines.push(`pool share ${formatUnits(split.pool, USDT_DECIMALS)} USDT0`);
    lines.push(`treasury share ${formatUnits(split.treasury, USDT_DECIMALS)} USDT0`);
    lines.push(`premium base units ${split.base}`);
  }
  lines.push(`fund vault ${formatUnits(BigInt(input.plan.fundBaseUnits), USDT_DECIMALS)} USDT0`);
  lines.push(`seed pool ${formatUnits(BigInt(input.plan.seedBaseUnits), USDT_DECIMALS)} USDT0`);
  lines.push(`pool free ${formatUnits(input.free, USDT_DECIMALS)} USDT0`);
  lines.push(`owner USDT0 ${formatUnits(input.ownerUsdt, USDT_DECIMALS)}; still required ${formatUnits(input.need, USDT_DECIMALS)}`);
  lines.push(`owner OKB ${formatUnits(input.ownerOkb, 18)}`);
  lines.push(`steps ${input.plan.steps.join(", ")}`);
  for (const note of input.notes) lines.push(`note ${note}`);
  lines.push(input.hash ? `confirm ${input.hash}` : "confirm withheld until the quote, balances, and gates are ready");
  lines.push(input.mode === "dry-run"
    ? "no transaction was sent"
    : input.fresh ? `sending on ${input.mode}` : "no new transaction; finished steps stay in the state file");
  const json = {
    mode: input.mode, confirm: input.hash, steps: input.plan.steps, certificate: input.plan.certificate,
    circuitId: input.plan.circuitId, limitCents: input.plan.limitCents, premiumCents: input.plan.premiumCents,
    fundBaseUnits: input.plan.fundBaseUnits, seedBaseUnits: input.plan.seedBaseUnits,
    premiumBaseUnits: split?.base.toString() ?? null, notes: input.notes,
  };
  return redact(`${lines.join("\n")}\n---\n${JSON.stringify(json, null, 2)}\n`);
}

async function send(input: {
  mode: SendMode;
  provider: ReturnType<typeof makeProvider>;
  deployment: DeploymentFile;
  plan: Plan;
  hash: string;
  owner: string;
  token: Contract;
  factory: Contract;
  cover: Contract;
  pool: Contract;
  fundBase: bigint;
  seedBase: bigint;
}): Promise<void> {
  if (input.mode === "fork") assertPinnedFork(await input.provider.send("anvil_nodeInfo", []));
  const file = stateFile(process.env.CEILING_INSURE_STATE);
  const state = await loadState(file, input.hash);
  const signer = input.mode === "mainnet"
    ? loadMainnetOwner(input.provider, input.owner)
    : await impersonate(input.provider, input.owner);
  try {
    const token = input.token.connect(signer) as Contract;
    const factory = input.factory.connect(signer) as Contract;
    const cover = input.cover.connect(signer) as Contract;
    const pool = input.pool.connect(signer) as Contract;
    const run = async (label: string, contract: Contract, method: string, args: unknown[]) => {
      const fn = contract.getFunction(method);
      await fn.staticCall(...args);
      const tx = await fn.send(...args);
      const receipt = await tx.wait();
      if (!receipt || receipt.status !== 1) throw new Error(`${method} failed`);
      console.log(`${label} ${tx.hash}`);
      return receipt;
    };
    const approve = async (spender: string, amount: bigint) => {
      const allowance = BigInt(await token.allowance(input.owner, spender));
      if (allowance >= amount) return;
      if (allowance !== 0n) await run("approve", token, "approve", [spender, 0]);
      await run("approve", token, "approve", [spender, amount]);
    };
    if (input.plan.steps.includes("deposit") && !state.steps.deposit) {
      await approve(input.deployment.pool, input.seedBase);
      const receipt = await run("deposit", pool, "deposit", [input.seedBase]);
      state.steps.deposit = receipt.hash;
      await saveState(file, state);
    }
    let vault = input.plan.vault ?? state.vault;
    if (input.plan.steps.includes("createVault") && !vault) {
      const receipt = await run("create", factory, "create",
        [input.owner, input.plan.agent, input.deployment.processor, input.plan.circuitId]);
      const created = findLog(receipt, vaultFactoryInterface, "VaultCreated");
      vault = getAddress(String(created.args.vault));
      state.vault = vault;
      state.steps.createVault = receipt.hash;
      await saveState(file, state);
      console.log(`vault ${vault}`);
    }
    if (input.plan.steps.includes("fundVault")) {
      if (!vault) throw new Error("Vault address is missing");
      const balance = BigInt(await token.balanceOf(vault));
      if (balance < input.fundBase && !state.steps.fundVault) {
        const receipt = await run("transfer", token, "transfer", [vault, input.fundBase - balance]);
        state.steps.fundVault = receipt.hash;
        await saveState(file, state);
      }
    }
    if (!input.plan.steps.some(step => !state.steps[step] && !(step === "buy" && state.policyId))) {
      console.log(state.policyId ? `already complete, policy ${state.policyId}` : "already complete");
    }
    if (input.plan.steps.includes("buy") && !state.policyId) {
      if (!vault || !input.plan.certificate || input.plan.limitCents === null || input.plan.premiumCents === null) {
        throw new Error("Buy is missing the vault, certificate, or quote");
      }
      const existing = await findPolicy(input.cover, vault, input.plan.certificate, BigInt(input.plan.limitCents));
      if (existing) {
        state.policyId = existing;
        state.steps.buy = state.steps.buy ?? "already-bought";
        await saveState(file, state);
        console.log(`policy ${existing}`);
      } else {
        const premiumBase = premiumSplit(BigInt(input.plan.premiumCents)).base;
        const again = BigInt(await cover.quote(input.plan.certificate, input.plan.limitCents));
        if (again !== BigInt(input.plan.premiumCents)) throw new Error("Quote changed. Run the dry run again.");
        await approve(input.deployment.cover, premiumBase);
        const receipt = await run("buy", cover, "buy(address,bytes32,uint32,uint256)",
          [vault, input.plan.certificate, input.plan.limitCents, premiumBase]);
        const bought = findLog(receipt, coverInterface, "Bought");
        state.policyId = BigInt(bought.args.policyId).toString();
        state.steps.buy = receipt.hash;
        await saveState(file, state);
        console.log(`policy ${state.policyId}`);
      }
    }
  } finally {
    if (input.mode === "fork") {
      await input.provider.send("anvil_stopImpersonatingAccount", [input.owner]).catch(() => undefined);
    }
  }
}

async function impersonate(provider: ReturnType<typeof makeProvider>, owner: string): Promise<JsonRpcSigner> {
  await provider.send("anvil_impersonateAccount", [owner]);
  return new JsonRpcSigner(provider, owner);
}

function findLog(receipt: TransactionReceipt, iface: typeof coverInterface, name: string) {
  for (const log of receipt.logs) {
    try {
      const parsed = iface.parseLog(log);
      if (parsed?.name === name) return parsed;
    } catch {
      // A receipt mixes logs from the token and the desk.
    }
  }
  throw new Error(`Receipt is missing ${name}`);
}

try {
  process.exitCode = await main();
} catch (error) {
  console.error(redact(errorText(error)));
  process.exitCode = 1;
}
