// Dry-run by default. A mainnet send needs CEILING_MAINNET_SEND=1, --send and
// --confirm <hash of this mode and RPC>. A fork send needs CEILING_FORK_SEND=1
// on http://127.0.0.1, plus the same two flags. A non-loopback RPC must be https.
// CEILING_DEPLOYER_KEY is read from the environment only and is never printed.
import { readFile, rename, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { Contract, JsonRpcProvider, JsonRpcSigner, Wallet, getAddress, getBytes, formatEther } from "ethers";
import {
  CHUNK_MAX, CONTENT_TYPE, EXPECTED_IMPL, FILE_MAX, FILE_PATH, IMPL_SLOT, XLAYER, XLAYER_CHAIN_ID,
  addressFromSlot, assertPublicRpcIsHttps, chunkFile, confirmHash, decideSend, dewebAbi, fileHashes,
  gatewayUrls, monthsFrom, networkMode, parseArgs, planSteps, publishIntent, redact, rpcLabel,
  sameBytes, sameHash, type ContractName, type GatewayUrls, type PlannedStep, type SendMode,
} from "./deweb.js";

type Report = Record<string, unknown>;
type Say = (text: string) => void;

const contractsOf = (provider: JsonRpcProvider) => ({
  factory: new Contract(XLAYER.factory, dewebAbi, provider),
  opener: new Contract(XLAYER.opener, dewebAbi, provider),
  sites: new Contract(XLAYER.sites, dewebAbi, provider),
  binding: new Contract(XLAYER.binding, dewebAbi, provider),
});

function retryable(error: unknown): boolean {
  if (typeof error === "object" && error && "code" in error && (error as { code: string }).code === "CALL_EXCEPTION") {
    return false;
  }
  const text = error instanceof Error ? error.message : String(error);
  return /429|rate|timeout|ETIMEDOUT|ECONNRESET|SERVER_ERROR|temporarily|bad response/i.test(text);
}

async function withRetry<T>(fn: () => Promise<T>): Promise<T> {
  let wait = 200;
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (error) {
      if (attempt >= 4 || !retryable(error)) throw error;
      await new Promise(resolve => setTimeout(resolve, wait));
      wait *= 2;
    }
  }
}

function accountFrom(env: NodeJS.ProcessEnv, provider: JsonRpcProvider, secrets: string[]): { address: string; wallet?: Wallet } {
  const key = env.CEILING_DEPLOYER_KEY;
  if (key) {
    secrets.push(key);
    if (!/^0x[0-9a-fA-F]{64}$/.test(key)) throw new Error("CEILING_DEPLOYER_KEY must be a 0x-prefixed 32-byte hex key");
    const wallet = new Wallet(key, provider);
    if (env.CEILING_DEPLOYER && getAddress(env.CEILING_DEPLOYER) !== wallet.address) {
      throw new Error("CEILING_DEPLOYER does not match CEILING_DEPLOYER_KEY");
    }
    return { address: wallet.address, wallet };
  }
  if (!env.CEILING_DEPLOYER) throw new Error("Set CEILING_DEPLOYER to the circuit holder, or CEILING_DEPLOYER_KEY");
  return { address: getAddress(env.CEILING_DEPLOYER) };
}

async function findProcessorIndex(factory: Contract, processor: string, hint: string | undefined): Promise<bigint> {
  const target = getAddress(processor);
  if (hint !== undefined) {
    if (!/^(0|[1-9][0-9]*)$/.test(hint)) throw new Error("CEILING_PROCESSOR_INDEX must be a decimal integer");
    const index = BigInt(hint);
    const found = getAddress(await withRetry(() => factory.cpuAt(index)));
    if (found !== target) throw new Error(`CEILING_PROCESSOR_INDEX ${hint} is ${found}`);
    return index;
  }
  const count = await withRetry(() => factory.cpuCount()) as bigint;
  if (count < 1n || count > 100_000n) throw new Error(`Unexpected processor count ${count}`);
  const width = 4;
  for (let start = count - 1n; start >= 0n; ) {
    const batch: bigint[] = [];
    for (let index = start; index >= 0n && batch.length < width; index--) batch.push(index);
    const found = await Promise.all(batch.map(index => withRetry(() => factory.cpuAt(index) as Promise<string>)));
    for (let i = 0; i < batch.length; i++) if (getAddress(found[i]) === target) return batch[i];
    const next = start - BigInt(batch.length);
    if (next >= start) break;
    start = next;
  }
  throw new Error("Processor is not registered in the TapeOut factory");
}

type FileInfo = { size: number; sha256: string; chunkCount: number };

async function readFileInfo(sites: Contract, container: string): Promise<FileInfo | null> {
  try {
    const raw = await sites.fileInfo(container, FILE_PATH) as [bigint, string, string, bigint, bigint];
    const chunkCount = Number(raw[4]);
    if (!Number.isSafeInteger(chunkCount) || chunkCount < 0) throw new Error("Bad chunk count");
    if (chunkCount === 0) return null;
    return { size: Number(raw[0]), sha256: raw[2].toLowerCase(), chunkCount };
  } catch (error) {
    if (typeof error === "object" && error && "code" in error && (error as { code: string }).code === "CALL_EXCEPTION") {
      return null;
    }
    throw error;
  }
}

async function readStored(sites: Contract, container: string, size: number): Promise<Uint8Array> {
  const parts: Uint8Array[] = [];
  for (let offset = 0; offset < size; offset += 60_000) {
    const raw = await sites.readRange(container, FILE_PATH, BigInt(offset), 60_000n);
    parts.push(getBytes(raw));
  }
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let cursor = 0;
  for (const part of parts) {
    out.set(part, cursor);
    cursor += part.length;
  }
  return out;
}

async function liveFlag(fn: () => Promise<boolean>): Promise<boolean> {
  try {
    return await fn();
  } catch (error) {
    if (typeof error === "object" && error && "code" in error && (error as { code: string }).code === "CALL_EXCEPTION") {
      return false;
    }
    throw error;
  }
}

function detail(error: unknown, secrets: readonly string[]): string {
  const value = error as { shortMessage?: string; reason?: string; message?: string };
  return redact(value.shortMessage || value.reason || value.message || "reverted", secrets);
}

type Simulation = { staticCall: "ok" | "revert"; gas: bigint | null; detail: string };

async function simulate(step: PlannedStep, contracts: Record<ContractName, Contract>, from: string, secrets: readonly string[]): Promise<Simulation> {
  const method = contracts[step.contract].getFunction(step.method);
  const overrides = { value: step.value, from };
  try {
    await method.staticCall(...step.args, overrides);
  } catch (error) {
    return { staticCall: "revert", gas: null, detail: detail(error, secrets) };
  }
  try {
    const gas = await method.estimateGas(...step.args, overrides) as bigint;
    return { staticCall: "ok", gas, detail: "" };
  } catch (error) {
    return { staticCall: "ok", gas: null, detail: detail(error, secrets) };
  }
}

function stepReport(step: PlannedStep, sim: { staticCall: string; gas: bigint | null; detail: string }, gasPrice: bigint) {
  const gasWei = sim.gas === null ? null : (sim.gas * gasPrice).toString();
  return {
    method: step.method, contract: step.contract, valueWei: step.value.toString(),
    bytes: step.bytes ?? null, expectIndex: step.expectIndex ?? null,
    staticCall: sim.staticCall, gas: sim.gas?.toString() ?? null,
    gasSource: sim.gas === null ? "unsimulated" : "simulated", gasWei, detail: sim.detail || null,
  };
}

async function readLimited(response: Response, max: number): Promise<Uint8Array> {
  const declared = Number(response.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > max) throw new Error("response too large");
  const reader = response.body?.getReader();
  if (!reader) return new Uint8Array();
  const parts: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel();
      throw new Error("response too large");
    }
    parts.push(value);
  }
  const out = new Uint8Array(total);
  let cursor = 0;
  for (const part of parts) {
    out.set(part, cursor);
    cursor += part.byteLength;
  }
  return out;
}

function classify(body: string, sha: string): string {
  const bare = sha.replace(/^0x/, "").toLowerCase();
  if (body.toLowerCase().includes(bare)) return "contains-sha";
  if (/service worker|引导页/i.test(body)) return "bootstrap";
  if (/read by the gateway|服务器上读/i.test(body)) return "server-explanation";
  return "other";
}

async function pollGateway(urls: GatewayUrls, sha: string, fetchImpl: typeof fetch, timeoutMs: number) {
  const started = Date.now();
  let last = "gateway poll did not run";
  for (;;) {
    try {
      const file = await fetchImpl(urls.serverFileUrl, { redirect: "manual", headers: { "cache-control": "no-cache" } });
      const serverStatus = await fetchImpl(urls.serverStatusUrl, { redirect: "manual" });
      const selfStatus = await fetchImpl(urls.statusUrl, { redirect: "manual" });
      const fileBytes = file.status === 200 ? await readLimited(file, FILE_MAX) : new Uint8Array();
      const fileSha = fileBytes.length ? fileHashes(fileBytes).sha256 : null;
      const header = file.headers.get("x-tape-sha256");
      const verified = file.headers.get("x-tape-verified");
      const serverBody = serverStatus.status === 200 ? new TextDecoder().decode(await readLimited(serverStatus, 200_000)) : "";
      const selfBody = selfStatus.status === 200 ? new TextDecoder().decode(await readLimited(selfStatus, 200_000)) : "";
      const byteMatch = file.status === 200 && fileSha !== null && sameHash(fileSha, sha)
        && sameHash(header, sha) && verified === "1";
      const report = {
        poll: "done", byteMatch, fileStatus: file.status, bodySha256: fileSha, headerSha256: header,
        verifiedHeader: verified, modeHeader: file.headers.get("x-tape-mode"),
        serverStatus: classify(serverBody, sha), selfVerifyStatus: classify(selfBody, sha),
      };
      if (byteMatch || Date.now() - started >= timeoutMs) return report;
      last = `HTTP ${file.status}`;
    } catch (error) {
      last = error instanceof Error ? error.message : "gateway request failed";
      if (Date.now() - started >= timeoutMs) {
        return { poll: "failed", byteMatch: false, detail: last };
      }
    }
    await new Promise(resolve => setTimeout(resolve, 3_000));
  }
}

async function writeJson(file: string, value: unknown): Promise<void> {
  const body = `${JSON.stringify(value, null, 2)}\n`;
  await writeFile(`${file}.tmp`, body);
  await rename(`${file}.tmp`, file);
}

export async function mergeDeployment(file: string, deweb: Record<string, unknown>): Promise<void> {
  let existing: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(await readFile(file, "utf8")) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Deployment file must be a JSON object");
    existing = parsed as Record<string, unknown>;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  if (existing.chainId !== undefined && existing.chainId !== XLAYER_CHAIN_ID) {
    throw new Error("Refusing to overwrite a deployment file for another chain");
  }
  existing.chainId = XLAYER_CHAIN_ID;
  existing.deweb = deweb;
  await writeJson(file, existing);
}

export async function run(options: {
  argv: readonly string[];
  env: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
  stdout?: Say;
  stderr?: Say;
}): Promise<number> {
  const stdout = options.stdout ?? (line => console.log(line));
  const stderr = options.stderr ?? (line => console.error(line));
  const secrets: string[] = [];
  const args = parseArgs(options.argv);
  const rpc = options.env.XLAYER_RPC_URL ?? "https://rpc.xlayer.tech";
  const mode = decideSend(args, options.env, rpc);
  assertPublicRpcIsHttps(rpc);
  const processor = getAddress(options.env.CEILING_PROCESSOR ?? "");
  const circuitId = BigInt(options.env.CEILING_CIRCUIT_ID ?? "");
  if (circuitId < 1n) throw new Error("CEILING_CIRCUIT_ID must be at least 1");
  const months = monthsFrom(options.env);
  const bytes = new Uint8Array(await readFile(args.file));
  const hashes = fileHashes(bytes);
  chunkFile(bytes);
  const provider = new JsonRpcProvider(rpc, XLAYER_CHAIN_ID, { staticNetwork: true, batchMaxCount: 1, pollingInterval: 100 });
  try {
    const network = await provider.getNetwork();
    if (network.chainId !== BigInt(XLAYER_CHAIN_ID)) throw new Error("Expected X Layer chain ID 196");
    const networkName = networkMode(rpc, XLAYER_CHAIN_ID);
    if (mode.mode !== "dry-run" && mode.mode !== networkName) {
      throw new Error(`Refusing a ${mode.mode} send against a ${networkName} RPC`);
    }
    const { address, wallet } = accountFrom(options.env, provider, secrets);
    const contracts = contractsOf(provider);
    const processorIndex = await findProcessorIndex(contracts.factory, processor, options.env.CEILING_PROCESSOR_INDEX);
    const urls = gatewayUrls(circuitId, processorIndex);
    const processorContract = new Contract(processor, dewebAbi, provider);
    const [holder, container, opened, openFee, monthlyFee, chunkMax, gasPrice, balance, sitesImpl, bindingImpl] = await Promise.all([
      processorContract.ownerOf(circuitId) as Promise<string>,
      contracts.opener.accountOf(processor, circuitId) as Promise<string>,
      contracts.opener.isOpened(processor, circuitId) as Promise<boolean>,
      contracts.opener.FEE() as Promise<bigint>,
      contracts.binding.monthlyFee() as Promise<bigint>,
      contracts.sites.CHUNK_MAX() as Promise<bigint>,
      provider.getFeeData().then(fee => fee.gasPrice ?? 0n),
      provider.getBalance(address),
      provider.getStorage(XLAYER.sites, IMPL_SLOT),
      provider.getStorage(XLAYER.binding, IMPL_SLOT),
    ]);
    if (chunkMax !== BigInt(CHUNK_MAX)) throw new Error(`SiteRegistry CHUNK_MAX is ${chunkMax}, expected ${CHUNK_MAX}`);
    if (gasPrice === 0n) throw new Error("RPC did not report a gas price");
    const holderAddress = getAddress(holder);
    const containerAddress = getAddress(container);
    if (holderAddress !== address) throw new Error(`Circuit ${circuitId} is held by ${holderAddress}`);
    const sitesCode = addressFromSlot(sitesImpl);
    const bindingCode = addressFromSlot(bindingImpl);
    const implementationsOk = sitesCode === EXPECTED_IMPL.sites && bindingCode === EXPECTED_IMPL.binding;
    const info = await readFileInfo(contracts.sites, containerAddress);
    const chunks = chunkFile(bytes);
    let resumeAt = 0;
    if (info && info.sha256 === hashes.sha256.toLowerCase() && info.chunkCount >= 1 && info.chunkCount <= chunks.length) {
      const expect = info.chunkCount === chunks.length ? bytes.length : info.chunkCount * CHUNK_MAX;
      try {
        const stored = await readStored(contracts.sites, containerAddress, expect);
        if (stored.length === expect && sameBytes(stored, bytes.subarray(0, expect))) resumeAt = info.chunkCount;
      } catch (error) {
        if (!(typeof error === "object" && error && "code" in error && (error as { code: string }).code === "CALL_EXCEPTION")) {
          throw error;
        }
      }
    }
    const fallback = await contracts.sites.fallbackPath(containerAddress).catch(() => "") as string;
    const nameLive = await liveFlag(() => contracts.binding.isLive(urls.name, containerAddress));
    const containerLive = await liveFlag(() => contracts.binding.isContainerLive(containerAddress));
    const paidUntil = await contracts.binding.containerPaidUntil(containerAddress).catch(() => 0n) as bigint;
    const steps = planSteps({
      bytes, processor, circuitId, container: containerAddress, opened, openFee, monthlyFee, months,
      name: urls.name, fallback, nameLive, containerLive, resumeAt,
    });
    const simulated: Simulation[] = [];
    for (const step of steps) simulated.push(await simulate(step, contracts, address, secrets));
    const intent = publishIntent({
      mode: networkName, rpc, chainId: XLAYER_CHAIN_ID,
      processor, processorIndex, circuitId, container: containerAddress, holder: holderAddress,
      sha256: hashes.sha256, keccak256: hashes.keccak256, byteLength: bytes.length, months, openFee, monthlyFee,
    });
    const confirm = confirmHash(intent);
    const protocolWei = steps.reduce((sum, step) => sum + step.value, 0n);
    const simulatedGasWei = simulated.reduce((sum, sim) => {
      const gas = sim.gas;
      return gas === null ? sum : sum + gas * gasPrice;
    }, 0n);
    const warnings: string[] = [];
    if (!implementationsOk) warnings.push("SiteRegistry or DomainBinding implementation is not the TapeKit pin");
    if (balance < protocolWei) warnings.push("Balance is below the protocol value this plan would send");
    if (simulated.some(sim => sim.staticCall === "revert")) {
      warnings.push("A later staticCall reverts against current state until the earlier transaction is mined");
    }
    const deployment = {
      chainId: XLAYER_CHAIN_ID,
      deweb: {
        processor, processorIndex: processorIndex.toString(), circuitId: circuitId.toString(),
        container: containerAddress, holder: holderAddress, path: FILE_PATH, contentType: CONTENT_TYPE,
        sha256: hashes.sha256, keccak256: hashes.keccak256, byteLength: bytes.length,
        name: urls.name, tapeUrl: urls.tapeUrl, gatewayUrl: urls.gatewayUrl, statusUrl: urls.statusUrl,
        serverGatewayUrl: urls.serverGatewayUrl, serverFileUrl: urls.serverFileUrl, serverStatusUrl: urls.serverStatusUrl,
      },
    };
    const report: Report = {
      mode: mode.mode, network: networkName, rpc: rpcLabel(rpc), account: address, file: args.file,
      bytes: bytes.length, sha256: hashes.sha256, keccak256: hashes.keccak256, chunks: chunks.length,
      ...urls, container: containerAddress, opened, holder: holderAddress, resumeAt,
      implementations: { sites: sitesCode, binding: bindingCode, ok: implementationsOk },
      fees: {
        openWei: openFee.toString(), openOkb: formatEther(openFee), monthlyWei: monthlyFee.toString(),
        monthlyOkb: formatEther(monthlyFee), bindMonths: months.toString(),
        bindWei: (monthlyFee * months).toString(), gasPriceWei: gasPrice.toString(),
      },
      balanceWei: balance.toString(), paidUntil: paidUntil.toString(),
      protocolWei: protocolWei.toString(), protocolOkb: formatEther(protocolWei),
      simulatedGasWei: simulatedGasWei.toString(), simulatedGasOkb: formatEther(simulatedGasWei),
      steps: steps.map((step, index) => stepReport(step, simulated[index], gasPrice)),
      warnings, confirm, deployment: deployment.deweb,
    };

    if (mode.mode === "dry-run") {
      if (args.check) {
        const timeout = Number(options.env.CEILING_DEWEB_POLL_MS ?? 15_000);
        report.gateway = await pollGateway(urls, hashes.sha256, options.fetchImpl ?? fetch, timeout);
      } else {
        report.gateway = { poll: "not-run" };
      }
      report.note = "DRY RUN — nothing sent. To send, pass --send --confirm with this confirm hash against the same network and RPC, plus the matching gate.";
      stdout(JSON.stringify(report, null, 2));
      return args.check && !(report.gateway as { byteMatch?: boolean }).byteMatch ? 2 : 0;
    }

    if (mode.confirm !== confirm.toLowerCase()) throw new Error("Dry-run hash does not match --confirm; run the dry-run again");
    if (!implementationsOk) throw new Error(warnings[0]);
    if (balance < protocolWei) throw new Error(warnings.find(item => item.startsWith("Balance")) ?? "Balance too low");
    if (!wallet && mode.mode !== "fork") throw new Error("A mainnet send needs CEILING_DEPLOYER_KEY");
    if (mode.mode === "fork") {
      const infoNode = await provider.send("anvil_nodeInfo", []);
      const forkBlock = Number(infoNode?.forkConfig?.forkBlockNumber);
      if (!Number.isSafeInteger(forkBlock) || forkBlock <= 0 || !(await provider.getBlock(forkBlock))?.hash) {
        throw new Error("Fork sends require a pinned X Layer Anvil fork");
      }
      if (!wallet) await provider.send("anvil_impersonateAccount", [address]);
    }
    const signer = wallet ?? new JsonRpcSigner(provider, address);
    const sending = {
      opener: contracts.opener.connect(signer) as Contract,
      sites: contracts.sites.connect(signer) as Contract,
      binding: contracts.binding.connect(signer) as Contract,
    };
    const receipts: Report[] = [];
    for (const step of steps) {
      const fresh = await simulate(step, sending, address, secrets);
      if (fresh.staticCall !== "ok" || fresh.gas === null) {
        throw new Error(`${step.method} simulation failed: ${fresh.detail || fresh.staticCall}`);
      }
      const gasLimit = fresh.gas + fresh.gas / 4n;
      const latest = await provider.getBlock("latest");
      if (latest && gasLimit > latest.gasLimit) throw new Error(`${step.method} gas limit exceeds the block gas limit`);
      const tx = await sending[step.contract].getFunction(step.method)(...step.args, { value: step.value, gasLimit });
      const receipt = await tx.wait();
      if (!receipt || receipt.status !== 1) throw new Error(`${step.method} failed`);
      stderr(`${step.method} ${tx.hash}`);
      receipts.push({ method: step.method, hash: tx.hash, gasUsed: receipt.gasUsed.toString(), block: receipt.blockNumber });
    }
    const written = await readFileInfo(contracts.sites, containerAddress);
    const stored = await readStored(contracts.sites, containerAddress, bytes.length);
    const readback = written?.sha256 === hashes.sha256.toLowerCase() && written.chunkCount === chunks.length
      && sameBytes(stored, bytes);
    if (!readback) throw new Error("On-chain bytes do not match the file");
    report.sent = receipts;
    report.readback = true;
    if (mode.mode === "mainnet") {
      const timeout = Number(options.env.CEILING_DEWEB_POLL_MS ?? 90_000);
      report.gateway = await pollGateway(urls, hashes.sha256, options.fetchImpl ?? fetch, timeout);
      const deploymentPath = options.env.CEILING_DEWEB_DEPLOYMENT ?? "deployments/xlayer-mainnet.json";
      await mergeDeployment(deploymentPath, { ...deployment.deweb, gateway: report.gateway, sent: receipts });
      report.wrote = deploymentPath;
    } else {
      report.gateway = { poll: "skipped", detail: "TapeKit reads X Layer mainnet, not this fork" };
      if (options.env.CEILING_DEWEB_STATE) {
        await writeJson(options.env.CEILING_DEWEB_STATE, { ...deployment, sent: receipts, readback: true });
        report.wrote = options.env.CEILING_DEWEB_STATE;
      }
    }
    stdout(JSON.stringify(report, null, 2));
    return mode.mode === "mainnet" && !(report.gateway as { byteMatch?: boolean }).byteMatch ? 2 : 0;
  } catch (error) {
    const message = redact(error instanceof Error ? error.message : "deweb publish failed", secrets);
    throw new Error(message);
  } finally {
    provider.destroy();
  }
}

function invokedDirectly(): boolean {
  const entry = process.argv[1];
  return Boolean(entry) && import.meta.url === pathToFileURL(entry).href;
}

if (invokedDirectly()) {
  run({ argv: process.argv.slice(2), env: process.env }).then(code => {
    process.exitCode = code;
  }).catch(error => {
    console.error(error instanceof Error ? error.message : "deweb publish failed");
    process.exitCode = 1;
  });
}
