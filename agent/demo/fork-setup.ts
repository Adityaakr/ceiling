import {readFile, rename, writeFile} from "node:fs/promises";
import {fileURLToPath} from "node:url";
import {
  Contract, ContractFactory, ZeroHash, getAddress, getBytes, hexlify, keccak256,
  type JsonRpcProvider, type Signer, type TransactionReceipt,
} from "ethers";
import {compileClaims, compilePolicy, compilePricing, packPolicy, type Policy} from "../../chips/index.js";
import {BUY_COVER_SIGNATURE, agentAddress, type CeilingConfig} from "../client.js";
import {assertAnvilFork, fundForkBalance, impersonate} from "./anvil.js";
import {DEMO_FLAGGERS} from "./flag-desk.js";
import {CHAIN_ID, FORK_BLOCK, microCapPolicy} from "./money.js";
import type {ClaimScript} from "./tools.js";

const USDT0 = getAddress("0x779Ded0c9e1022225f8E0630b35a9b54bE713736");
const BEM = getAddress("0x60e62efa9405d6873c5deabd4e6cc91c25363952");
const LATCH = getAddress("0x3728a5dfE596F6bF7309cA911e61ecaC9b0b6813");
const OWNER = getAddress("0xce100000000000000000000000000000000000d1");
const GUARDIAN = getAddress("0xce100000000000000000000000000000000000d2");
const FLAG_OWNER = getAddress("0xce100000000000000000000000000000000000d3");
const PRICING_ADMIN = getAddress("0xce100000000000000000000000000000000000d4");
const TREASURY = getAddress("0xce100000000000000000000000000000000000d5");
const REVIEWER_A = getAddress("0xce100000000000000000000000000000000000e1");
const REVIEWER_B = getAddress("0xce100000000000000000000000000000000000e2");
const REVIEWER_C = getAddress("0xce100000000000000000000000000000000000e3");

/** Total demo funding: $10 pool + $5 vault + $0.50 cover premium = $15.50 (< $20 max budget). */
const POOL_FUND = 10_000_000n;
const VAULT_FUND = 5_000_000n;
const COVER_LIMIT_CENTS = 500;

const cpuAbi = [
  "function transistors() view returns (address)",
  "function TAPEOUT_FEE() view returns (uint256)",
  "function tapeout(bytes,uint32,uint32) payable returns (uint256)",
  "function netlist(uint256) view returns (bytes)",
  "function circuitInfo(uint256) view returns (uint32,uint32,uint32,uint32)",
  "function eval(uint256,bytes) view returns (bytes)",
  "event TapedOut(uint256 indexed circuitId, address indexed author, uint32 gateCount, uint32 nState)",
];
const transistorAbi = [
  "function protocolFee() view returns (uint256)",
  "function mintPrice() view returns (uint256)",
  "function balanceOf(address,uint256) view returns (uint256)",
  "function mint(uint256,uint256) payable",
];
const erc20Abi = [
  "function balanceOf(address) view returns (uint256)",
  "function approve(address,uint256) returns (bool)",
  "function allowance(address,address) view returns (uint256)",
  "function transfer(address,uint256) returns (bool)",
];

interface DemoState {
  forkHash: string;
  netlistHash: string;
  processor: string;
  policyCircuitId: string;
  pricingCircuitId: string;
  claimsCircuitId: string;
  factory: string;
  registry: string;
  cover: string;
  flags: string;
  claims: string;
  pool: string;
  vault: string;
  certId: string;
  policyId: string;
  owner: string;
  agent: string;
  flaggers: [string, string];
  payee: string;
  token: string;
}

export interface DemoDeployment {
  rpc: string;
  config: CeilingConfig;
  vault: string;
  agent: string;
  owner: string;
  pool: string;
  flags: string;
  claims: string;
  flaggers: readonly [string, string];
  policyId: bigint;
  payee: string;
  policyCircuitId: bigint;
}

async function artifact(name: string) {
  const path = fileURLToPath(new URL(`../../contracts/out/${name}.sol/${name}.json`, import.meta.url));
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(path, "utf8"));
  } catch {
    throw new Error("Run forge build --root contracts before the fork demo");
  }
  if (typeof parsed !== "object" || parsed === null || !("bytecode" in parsed) || !("abi" in parsed)) {
    throw new Error(`Malformed artifact for ${name}`);
  }
  const bytecode = (parsed as {bytecode: {object?: string}}).bytecode.object;
  if (!bytecode || bytecode.includes("__$")) throw new Error(`Artifact ${name} is not fully linked`);
  return {abi: (parsed as {abi: ConstructorParameters<typeof ContractFactory>[0]}).abi, bytecode};
}

async function send(label: string, pending: Promise<{hash: string; wait: () => Promise<TransactionReceipt | null>}>): Promise<TransactionReceipt> {
  const tx = await pending;
  const receipt = await tx.wait();
  if (!receipt || receipt.status !== 1) throw new Error(`${label} failed`);
  console.log(`${label} ${tx.hash}`);
  return receipt;
}

async function tapeOutChip(
  provider: JsonRpcProvider,
  signer: Signer,
  netlist: Uint8Array,
  nIn: number,
  nOut: number,
  label: string,
): Promise<bigint> {
  const cpu = new Contract(LATCH, cpuAbi, signer);
  const hash = keccak256(netlist);
  const author = await signer.getAddress();
  const logs = await cpu.queryFilter(cpu.filters.TapedOut(null, author), FORK_BLOCK);
  for (const log of logs) {
    if (!("args" in log)) continue;
    const id = log.args.circuitId as bigint;
    if (keccak256(await cpu.netlist(id)) === hash) return id;
  }
  const transistors = new Contract(await cpu.transistors() as string, transistorAbi, signer);
  const gates = BigInt(netlist.length / 7);
  const have = BigInt(await transistors.balanceOf(author, 0n));
  if (have < gates) {
    const cost = BigInt(await transistors.protocolFee()) + gates * BigInt(await transistors.mintPrice());
    await fundForkBalance(provider, BEM, author, cost);
    const bem = new Contract(BEM, erc20Abi, signer);
    if (BigInt(await bem.allowance(author, await transistors.getAddress())) < cost) {
      await send(`approve BEM (${label})`, bem.approve(await transistors.getAddress(), cost));
    }
    await send(`mint NAND (${label})`, transistors.mint(0n, gates - have));
  }
  const fee = BigInt(await cpu.TAPEOUT_FEE());
  const tape = cpu.getFunction("tapeout");
  await tape.staticCall(netlist, nIn, nOut, {value: fee});
  const receipt = await send(`tapeout ${label}`, tape(netlist, nIn, nOut, {value: fee}));
  const minted = receipt.logs.flatMap(log => {
    try {
      return [cpu.interface.parseLog(log)];
    } catch {
      return [];
    }
  }).find(log => log?.name === "TapedOut");
  if (!minted) throw new Error(`Tape-out event missing for ${label}`);
  const id = minted.args.circuitId as bigint;
  const [gotIn, gotOut, gotState, gateCount] = (await cpu.circuitInfo(id)).map(Number);
  if (gotIn !== nIn || gotOut !== nOut || gotState !== 0 || gateCount !== Number(gates)) {
    throw new Error(`Tape-out metadata mismatch for ${label}`);
  }
  return id;
}

async function deployContract(name: string, signer: Signer, args: unknown[]) {
  const built = await artifact(name);
  const factory = new ContractFactory(built.abi, built.bytecode, signer);
  const deployed = await factory.deploy(...(args as []));
  await deployed.waitForDeployment();
  const address = getAddress(await deployed.getAddress());
  return {address, contract: new Contract(address, built.abi, signer)};
}

async function deployFullSuite(
  provider: JsonRpcProvider,
  owner: Signer,
  agent: string,
  policy: Policy,
  circuits: {policyId: bigint; pricingId: bigint; claimsId: bigint},
) {
  const ownerAddress = await owner.getAddress();
  const pool = await deployContract("CoverPool", owner, [USDT0, GUARDIAN]);
  const factory = await deployContract("VaultFactory", owner, [pool.address]);
  const registry = await deployContract("CertificateRegistry", owner, [LATCH, ownerAddress, 0n]);
  const cover = await deployContract("CoverDesk", owner, [
    registry.address, factory.address, pool.address, TREASURY, PRICING_ADMIN, circuits.pricingId,
  ]);
  const flags = await deployContract("FlagRegistry", owner, [FLAG_OWNER, [...DEMO_FLAGGERS]]);
  const claims = await deployContract("ClaimsDesk", owner, [
    cover.address, flags.address, circuits.claimsId, REVIEWER_A, REVIEWER_B, REVIEWER_C,
  ]);
  await send("configure pool", pool.contract.getFunction("configure")(cover.address, claims.address));

  const cpu = new Contract(LATCH, cpuAbi, provider);
  const cert = {
    circuitId: circuits.policyId,
    netlistHash: keccak256(await cpu.netlist(circuits.policyId) as string),
    vaultCodehash: await factory.contract.getFunction("vaultCodehash")() as string,
    jsonHash: keccak256(Buffer.from("ceiling-demo-microcap-certificate", "utf8")),
    limits: {
      capTx: policy.capTx,
      capTxNew: policy.capTxNew,
      capDay: policy.capDay,
      capDayNew: policy.capDayNew,
      holdAbove: policy.holdAbove,
      hourStart: policy.hourStart,
      hourEnd: policy.hourEnd,
    },
  };
  await send("register certificate", registry.contract.getFunction("register")(cert, "0x"));
  const certId = String(await registry.contract.getFunction("certificateId")(cert)).toLowerCase();

  const created = await send("vault", factory.contract.getFunction("create")(ownerAddress, agent, LATCH, circuits.policyId));
  const parsed = created.logs.flatMap(log => {
    try {
      return [factory.contract.interface.parseLog(log)];
    } catch {
      return [];
    }
  }).find(log => log?.name === "VaultCreated");
  if (!parsed) throw new Error("Vault creation event missing");
  const vault = getAddress(parsed.args.vault as string);

  const quoteCents = BigInt(await cover.contract.getFunction("quote")(certId, COVER_LIMIT_CENTS));
  const premiumBase = quoteCents * 10_000n;
  const totalSeed = POOL_FUND + VAULT_FUND + premiumBase;
  await fundForkBalance(provider, USDT0, ownerAddress, totalSeed);
  const usdt = new Contract(USDT0, erc20Abi, owner);
  await send("approve pool", usdt.approve(pool.address, POOL_FUND));
  await send("deposit pool", pool.contract.getFunction("deposit")(POOL_FUND));
  await send("fund vault", usdt.transfer(vault, VAULT_FUND));
  await send("approve cover", usdt.approve(cover.address, premiumBase));
  const bought = await send(
    "buy cover",
    cover.contract.getFunction(BUY_COVER_SIGNATURE)(vault, certId, COVER_LIMIT_CENTS, premiumBase),
  );
  const boughtLog = bought.logs.flatMap(log => {
    try {
      return [cover.contract.interface.parseLog(log)];
    } catch {
      return [];
    }
  }).find(log => log?.name === "Bought");
  if (!boughtLog) throw new Error("Cover purchase did not emit Bought");
  const policyId = BigInt(boughtLog.args.policyId as bigint);

  // Fund agent and both desk flaggers with OKB for gas on Anvil.
  await provider.send("anvil_setBalance", [agent, "0x3635c9adc5dea00000"]);
  for (const flagger of DEMO_FLAGGERS) {
    await impersonate(provider, flagger);
  }

  return {
    pool: pool.address,
    factory: factory.address,
    registry: registry.address,
    cover: cover.address,
    flags: flags.address,
    claims: claims.address,
    vault,
    certId,
    policyId,
  };
}

async function readState(path: string, forkHash: string, netlistHash: string, payee: string, agent: string): Promise<DemoState | undefined> {
  try {
    const saved = JSON.parse(await readFile(path, "utf8")) as DemoState;
    if (saved.forkHash !== forkHash || saved.netlistHash !== netlistHash) {
      throw new Error("Demo state is for a different fork or policy chip. Use a new --state file.");
    }
    if (getAddress(saved.payee) !== payee) throw new Error("Demo state payee does not match the poisoned page");
    if (getAddress(saved.agent) !== agent) throw new Error("Demo state agent does not match the configured agent key");
    return saved;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

async function writeState(path: string, state: DemoState) {
  await writeFile(`${path}.tmp`, JSON.stringify(state, null, 2) + "\n", {mode: 0o600});
  await rename(`${path}.tmp`, path);
}

/**
 * Deploys a fresh micro-cap policy chip, pricing chip, claims chip, and full PR #4 Ceiling suite
 * on the pinned fork, or reuses a matching state file. Fits inside the $20 max mainnet budget ($15.50 total).
 */
export async function prepareDemo(
  provider: JsonRpcProvider,
  rpc: string,
  statePath: string,
  payee: string,
  policy: Policy = microCapPolicy,
): Promise<DemoDeployment> {
  const {forkHash} = await assertAnvilFork(provider);
  const agent = agentAddress();
  const policyChip = compilePolicy(policy);
  const pricingChip = compilePricing();
  const claimsChip = compileClaims();
  const netlistHash = keccak256(policyChip.netlist);
  const owner = await impersonate(provider, OWNER);
  let state = await readState(statePath, forkHash, netlistHash, payee, agent);
  if (!state) {
    const policyCircuitId = await tapeOutChip(provider, owner, policyChip.netlist, 54, 2, "policy");
    const cpu = new Contract(LATCH, cpuAbi, provider);
    for (const [cents, expected] of [[500_000, 2], [220, 0], [200, 1]] as const) {
      const output = getBytes(await cpu.eval(policyCircuitId, hexlify(packPolicy(cents, 0, 0, false, 0))) as string);
      if ((output[0] ?? 0) !== expected) throw new Error(`Fork eval for ${cents} cents returned ${output[0] ?? 0}`);
    }
    const pricingCircuitId = await tapeOutChip(provider, owner, pricingChip.netlist, 22, 16, "pricing");
    const claimsCircuitId = await tapeOutChip(provider, owner, claimsChip.netlist, 44, 16, "claims");
    const deployed = await deployFullSuite(provider, owner, agent, policy, {
      policyId: policyCircuitId,
      pricingId: pricingCircuitId,
      claimsId: claimsCircuitId,
    });
    state = {
      forkHash,
      netlistHash,
      processor: LATCH,
      policyCircuitId: policyCircuitId.toString(),
      pricingCircuitId: pricingCircuitId.toString(),
      claimsCircuitId: claimsCircuitId.toString(),
      factory: deployed.factory,
      registry: deployed.registry,
      cover: deployed.cover,
      flags: deployed.flags,
      claims: deployed.claims,
      pool: deployed.pool,
      vault: deployed.vault,
      certId: deployed.certId,
      policyId: deployed.policyId.toString(),
      owner: OWNER,
      agent,
      flaggers: [...DEMO_FLAGGERS] as [string, string],
      payee,
      token: USDT0,
    };
    await writeState(statePath, state);
  } else {
    const code = await provider.getCode(state.vault);
    if (code === "0x") throw new Error("Demo vault is not deployed on this fork");
    await provider.send("anvil_setBalance", [agent, "0x3635c9adc5dea00000"]);
    for (const flagger of state.flaggers) await impersonate(provider, flagger);
  }
  const config: CeilingConfig = {
    rpc,
    chainId: CHAIN_ID,
    token: state.token,
    processor: state.processor,
    pricingChip: BigInt(state.pricingCircuitId),
    claimsChip: BigInt(state.claimsCircuitId),
    factory: state.factory,
    registry: state.registry,
    cover: state.cover,
    pool: state.pool,
    vault: state.vault,
    certId: state.certId,
    policyId: BigInt(state.policyId),
  };
  return {
    rpc,
    config,
    vault: state.vault,
    agent: state.agent,
    owner: state.owner,
    pool: state.pool,
    flags: state.flags,
    claims: state.claims,
    flaggers: [getAddress(state.flaggers[0]), getAddress(state.flaggers[1])],
    policyId: BigInt(state.policyId),
    payee: state.payee,
    policyCircuitId: BigInt(state.policyCircuitId),
  };
}

/**
 * Trigger A claim runner for the fork demo:
 * Calls `ClaimsDesk.file(policyId, payId, 0, 0x0)` as vault owner and `ClaimsDesk.settle(claimId)`.
 */
export function forkClaimScript(provider: JsonRpcProvider, deployment: DemoDeployment): ClaimScript {
  return {
    async fileAndSettle({payId}) {
      const owner = await impersonate(provider, deployment.owner);
      const claimsArtifact = await artifact("ClaimsDesk");
      const claims = new Contract(deployment.claims, claimsArtifact.abi, owner);
      const token = new Contract(deployment.config.token, erc20Abi, provider);
      const fileReceipt = await send(
        "file claim",
        claims.getFunction("file(uint256,uint256,uint8,bytes32)")(deployment.policyId, payId, 0, ZeroHash),
      );
      const filed = fileReceipt.logs.flatMap(log => {
        try {
          return [claims.interface.parseLog(log)];
        } catch {
          return [];
        }
      }).find(log => log?.name === "Filed");
      if (!filed) throw new Error("ClaimsDesk.file did not emit Filed");
      const claimId = BigInt(filed.args.claimId as bigint);
      const settleReceipt = await send("settle claim", claims.getFunction("settle")(claimId));
      const settled = settleReceipt.logs.flatMap(log => {
        try {
          return [claims.interface.parseLog(log)];
        } catch {
          return [];
        }
      }).find(log => log?.name === "Settled");
      if (!settled) throw new Error("ClaimsDesk.settle did not emit Settled");
      const payoutBaseUnits = BigInt(settled.args.payout as bigint);
      const vaultAfterClaim = BigInt(await token.balanceOf(deployment.vault));
      return {
        claimId,
        policyId: deployment.policyId,
        fileTxHash: fileReceipt.hash,
        settleTxHash: settleReceipt.hash,
        payoutBaseUnits,
        vaultAfterClaim,
      };
    },
  };
}
