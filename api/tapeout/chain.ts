import {
  AbiCoder, Contract, JsonRpcProvider, JsonRpcSigner, Wallet, getAddress, getBytes,
  id, isHexString, keccak256, verifyMessage, zeroPadValue, type Signer,
} from "ethers";
import type {Policy} from "../../chips/index.js";
import {certify} from "../../prover/certificate.js";
import {factoryAddress, readCircuit} from "../../prover/chain.js";
import type {TapeoutConfig} from "./config.js";
import type {Settlement} from "./payment.js";
import type {TapeoutChain} from "./service.js";

const coder = AbiCoder.defaultAbiCoder();
const bemAddress = "0x60e62efa9405d6873c5deabd4e6cc91c25363952";
const gasBuffer = 5_000_000_000_000_000n;
const transferTopic = id("Transfer(address,address,uint256)");
const certificateType =
  "tuple(uint256,bytes32,bytes32,bytes32,tuple(uint16,uint16,uint16,uint16,uint16,uint8,uint8))";

const cpuAbi = [
  "function TAPEOUT_FEE() view returns (uint256)",
  "function transistors() view returns (address)",
  "function tapeout(bytes,uint32,uint32) payable returns (uint256)",
  "function ownerOf(uint256) view returns (address)",
  "function transferFrom(address,address,uint256)",
  "function circuitInfo(uint256) view returns (uint32,uint32,uint32,uint32)",
  "function netlist(uint256) view returns (bytes)",
  "event TapedOut(uint256 indexed circuitId,address indexed author,uint32 gateCount,uint32 nState)",
];
const transistorAbi = [
  "function balanceOf(address,uint256) view returns (uint256)",
  "function mintPrice() view returns (uint256)",
];
const tokenAbi = [
  "function balanceOf(address) view returns (uint256)",
  "function transfer(address,uint256) returns (bool)",
  "event Transfer(address indexed from,address indexed to,uint256 value)",
];
// Same certificateId digest the ceiling register CLI signs: EIP-191 over the raw 32-byte id.
const registryAbi = [
  "function bounty() view returns (uint256)",
  "function prover() view returns (address)",
  "function processor() view returns (address)",
  "function isValid(bytes32) view returns (bool)",
  "function certificateId(tuple(uint256 circuitId,bytes32 netlistHash,bytes32 vaultCodehash,bytes32 jsonHash,tuple(uint16 capTx,uint16 capTxNew,uint16 capDay,uint16 capDayNew,uint16 holdAbove,uint8 hourStart,uint8 hourEnd) limits) cert) view returns (bytes32)",
  "function register(tuple(uint256 circuitId,bytes32 netlistHash,bytes32 vaultCodehash,bytes32 jsonHash,tuple(uint16 capTx,uint16 capTxNew,uint16 capDay,uint16 capDayNew,uint16 holdAbove,uint8 hourStart,uint8 hourEnd) limits) cert, bytes sig) payable returns (bytes32)",
];

export interface ConnectedTapeout {
  chain: TapeoutChain;
  chainId: bigint;
  localFork: boolean;
  operator: string;
  prover: string;
  close: () => void;
}

export async function connectChain(config: TapeoutConfig): Promise<ConnectedTapeout> {
  const provider = new JsonRpcProvider(config.rpc, undefined, {cacheTimeout: -1});
  try {
    const chainId = (await provider.getNetwork()).chainId;
    if (chainId !== 196n) throw new Error("Expected X Layer chain ID 196");
    const localFork = await isPinnedLoopbackFork(config.rpc, provider);
    const proverWallet = new Wallet(config.proverKey);
    const prover = proverWallet.address;
    const operatorWallet = config.operatorKey ? new Wallet(config.operatorKey, provider) : undefined;
    const operator = getAddress(operatorWallet?.address ?? config.operator ?? "");
    if (operator === prover) throw new Error("The prover and the operator must be different addresses");
    if (await provider.getCode(config.processor) === "0x") throw new Error("Processor has no code");
    if (await provider.getCode(config.registry) === "0x") throw new Error("Registry has no code");
    const registry = new Contract(config.registry, registryAbi, provider);
    const [registryProver, registryProcessor] = await Promise.all([
      registry.prover() as Promise<string>,
      registry.processor() as Promise<string>,
    ]);
    if (getAddress(registryProver) !== prover) throw new Error("CEILING_PROVER_KEY does not match the registry prover");
    if (getAddress(registryProcessor) !== config.processor) {
      throw new Error("Registry processor does not match CEILING_PROCESSOR");
    }
    const factory = new Contract(factoryAddress, ["function isCPU(address) view returns (bool)"], provider);
    if (!await factory.isCPU(config.processor)) throw new Error("Processor is not registered with TapeOut");
    await assertProverUnfunded(provider, config.usdt, prover);

    const cpu = new Contract(config.processor, cpuAbi, provider);
    const usdt = new Contract(config.usdt, tokenAbi, provider);
    let tail = Promise.resolve();
    const exclusive = <T>(fn: () => Promise<T>) => {
      const run = tail.then(fn, fn);
      tail = run.then(() => undefined, () => undefined);
      return run;
    };
    const signer = async (): Promise<Signer> => {
      if (operatorWallet) return operatorWallet;
      if (!localFork) throw new Error("Set CEILING_OPERATOR_KEY");
      await provider.send("anvil_impersonateAccount", [operator]);
      return new JsonRpcSigner(provider, operator);
    };

    const chain: TapeoutChain = {
      async tapeoutFeeWei() {
        return BigInt(await cpu.TAPEOUT_FEE());
      },
      async prepare(gates) {
        const transistor = new Contract(await cpu.transistors(), transistorAbi, provider);
        if (await transistor.mintPrice() !== 0n) throw new Error("NAND mint price must be 0");
        if (BigInt(await transistor.balanceOf(operator, 0n)) < BigInt(gates)) {
          throw new Error("Operator NAND balance is below the gate count");
        }
        const [tapeoutFee, bounty, okb] = await Promise.all([
          cpu.TAPEOUT_FEE() as Promise<bigint>,
          registry.bounty() as Promise<bigint>,
          provider.getBalance(operator),
        ]);
        if (okb < tapeoutFee + bounty + gasBuffer) throw new Error("Operator OKB balance is below the tape-out fee");
        await assertProverUnfunded(provider, config.usdt, prover);
        return tapeoutFee;
      },
      usdt0(txHash, owner, amount) {
        return readUsdt0Payment(provider, config.usdt, txHash, owner, operator, amount);
      },
      exact(payload, owner, amount) {
        if (!localFork) throw new Error("x402 mock settlement is refused outside a pinned loopback fork");
        const authorization = readAuthorization(payload, owner, operator, amount);
        return exclusive(async () => {
          await provider.send("anvil_impersonateAccount", [owner]);
          try {
            const payer = new JsonRpcSigner(provider, owner);
            const sent = await (usdt.connect(payer) as Contract).getFunction("transfer")(operator, amount);
            const receipt = await sent.wait();
            if (!receipt || receipt.status !== 1) throw new Error("x402 mock settlement failed");
            return {
              key: `x402:${authorization.nonce.toLowerCase()}`, payer: owner, txHash: sent.hash,
              amount, scheme: "exact" as const,
            };
          } finally {
            await provider.send("anvil_stopImpersonatingAccount", [owner]);
          }
        });
      },
      tapeout(netlist, note) {
        return exclusive(async () => {
          const who = await signer();
          const connected = cpu.connect(who) as Contract;
          const value = BigInt(await cpu.TAPEOUT_FEE());
          const call = connected.getFunction("tapeout");
          await call.staticCall(netlist, 54, 2, {value});
          const gas = await call.estimateGas(netlist, 54, 2, {value});
          const sent = await call.send(netlist, 54, 2, {value, gasLimit: gas * 12n / 10n + 50_000n});
          await note(sent.hash);
          const receipt = await sent.wait();
          if (!receipt || receipt.status !== 1) throw new Error("Tape-out transaction failed");
          if (getAddress(receipt.from) === prover) throw new Error("Prover key must not send transactions");
          const circuitId = tapedOutId(cpu, receipt.logs);
          const [nIn, nOut, nState] = (await cpu.circuitInfo(circuitId) as bigint[]).map(Number);
          if (nIn !== 54 || nOut !== 2 || nState !== 0) {
            throw new Error("Taped-out chip failed the policy shape check");
          }
          if (keccak256(await cpu.netlist(circuitId)) !== keccak256(netlist)) {
            throw new Error("Taped-out netlist does not match the request");
          }
          return {circuitId, tx: sent.hash, spentWei: value};
        });
      },
      transfer(circuitId, to) {
        return exclusive(async () => {
          const who = await signer();
          const call = (cpu.connect(who) as Contract).getFunction("transferFrom");
          await call.staticCall(operator, to, circuitId);
          const sent = await call.send(operator, to, circuitId);
          const receipt = await sent.wait();
          if (!receipt || receipt.status !== 1) throw new Error("Circuit transfer failed");
          if (getAddress(await cpu.ownerOf(circuitId)) !== getAddress(to)) {
            throw new Error("Circuit NFT was not transferred to the owner");
          }
          return sent.hash;
        });
      },
      async certify(circuitId, netlist, params, submit) {
        if (!Number.isSafeInteger(Number(circuitId))) throw new Error("Circuit id is out of range");
        const source = await readCircuit(config.rpc, config.processor, Number(circuitId));
        if (source.chip.nIn !== 54 || source.chip.nOut !== 2 || source.nState !== 0) {
          throw new Error("On-chain chip failed the policy shape check");
        }
        if (keccak256(source.chip.netlist) !== keccak256(netlist)) {
          throw new Error("On-chain netlist does not match the tape-out request");
        }
        await assertProverUnfunded(provider, config.usdt, prover);
        const cert = await certify(source, params, config.vaultCodehash);
        const certificateJson = JSON.stringify(cert, null, 2) + "\n";
        const jsonHash = keccak256(Buffer.from(certificateJson, "utf8"));
        const limits = [params.capTx, params.capTxNew, params.capDay, params.capDayNew,
          params.holdAbove, params.hourStart, params.hourEnd];
        const tuple = [BigInt(source.circuitId), cert.netlistKeccak, cert.vaultCodehash, jsonHash, limits];
        const localId = keccak256(coder.encode(
          ["uint256", "address", certificateType],
          [chainId, config.registry, tuple],
        ));
        const onchainId = String(await registry.certificateId(tuple)).toLowerCase();
        if (localId !== onchainId) throw new Error("Local certificate id does not match CertificateRegistry");
        const signature = await proverWallet.signMessage(getBytes(onchainId));
        if (verifyMessage(getBytes(onchainId), signature) !== prover) {
          throw new Error("Signature does not recover the prover");
        }
        const bounty = BigInt(await registry.bounty());
        const who = await signer();
        const connected = registry.connect(who) as Contract;
        await connected.getFunction("register").staticCall(tuple, signature, {value: bounty});
        if (!submit) {
          return {certId: onchainId, certificateJson, signature, valid: false};
        }
        return exclusive(async () => {
          const nonceBefore = await provider.getTransactionCount(prover);
          const sent = await connected.getFunction("register").send(tuple, signature, {value: bounty});
          const receipt = await sent.wait();
          if (!receipt || receipt.status !== 1) throw new Error("Registration transaction failed");
          if (getAddress(receipt.from) !== operator) throw new Error("Registration was not sent by the operator");
          if (await provider.getTransactionCount(prover) !== nonceBefore) {
            throw new Error("Prover key must not send transactions");
          }
          const valid = Boolean(await registry.isValid(onchainId));
          if (!valid) throw new Error("Registry did not accept the certificate");
          await assertProverUnfunded(provider, config.usdt, prover);
          return {certId: onchainId, certificateJson, signature, registerTx: sent.hash, valid};
        });
      },
      refund(to, amount) {
        return exclusive(async () => {
          const who = await signer();
          const call = (usdt.connect(who) as Contract).getFunction("transfer");
          await call.staticCall(to, amount);
          const sent = await call.send(to, amount);
          const receipt = await sent.wait();
          if (!receipt || receipt.status !== 1) throw new Error("USDT0 refund failed");
          const paid = transferAmount(receipt.logs, config.usdt, operator, to);
          if (paid !== amount) throw new Error("USDT0 refund amount did not match the fee");
          return sent.hash;
        });
      },
    };
    return {chain, chainId, localFork, operator, prover, close: () => provider.destroy()};
  } catch (error) {
    provider.destroy();
    throw error;
  }
}

async function isPinnedLoopbackFork(rpc: string, provider: JsonRpcProvider) {
  let url: URL;
  try {
    url = new URL(rpc);
  } catch {
    return false;
  }
  if (url.protocol !== "http:" || url.hostname !== "127.0.0.1") return false;
  try {
    const info = await provider.send("anvil_nodeInfo", []) as {forkConfig?: {forkBlockNumber?: unknown}};
    const forkBlock = Number(info?.forkConfig?.forkBlockNumber);
    return Number.isSafeInteger(forkBlock) && forkBlock > 0;
  } catch {
    return false;
  }
}

async function assertProverUnfunded(provider: JsonRpcProvider, usdt: string, prover: string) {
  if (await provider.getCode(prover) !== "0x") throw new Error("The prover key must hold no funds");
  const token = new Contract(usdt, tokenAbi, provider);
  const bem = new Contract(bemAddress, tokenAbi, provider);
  const [okb, dollars, bemBalance] = await Promise.all([
    provider.getBalance(prover),
    token.balanceOf(prover) as Promise<bigint>,
    bem.balanceOf(prover) as Promise<bigint>,
  ]);
  if (okb !== 0n || dollars !== 0n || bemBalance !== 0n) throw new Error("The prover key must hold no funds");
}

async function readUsdt0Payment(
  provider: JsonRpcProvider, token: string, txHash: string, owner: string, operator: string, amount: bigint,
): Promise<Settlement> {
  if (!isHexString(txHash, 32)) throw new Error("Expected the USDT0 transfer transaction hash");
  const receipt = await provider.getTransactionReceipt(txHash);
  if (!receipt || receipt.status !== 1) throw new Error("USDT0 payment is not a successful transaction");
  const paid = transferAmount(receipt.logs, token, owner, operator);
  if (paid !== amount) throw new Error("USDT0 payment must be the exact flat fee to the operator");
  return {key: `usdt0:${txHash.toLowerCase()}`, payer: getAddress(owner), txHash, amount, scheme: "usdt0"};
}

function transferAmount(logs: readonly {address: string; topics: readonly string[]; data: string}[],
  token: string, from: string, to: string) {
  const fromTopic = zeroPadValue(getAddress(from), 32).toLowerCase();
  const toTopic = zeroPadValue(getAddress(to), 32).toLowerCase();
  const amounts = logs.filter(log =>
    getAddress(log.address) === getAddress(token) &&
    log.topics[0]?.toLowerCase() === transferTopic &&
    log.topics[1]?.toLowerCase() === fromTopic &&
    log.topics[2]?.toLowerCase() === toTopic,
  ).map(log => BigInt(log.data));
  if (amounts.length !== 1) return undefined;
  return amounts[0];
}

function readAuthorization(payload: unknown, owner: string, operator: string, amount: bigint) {
  const body = payload && typeof payload === "object" ? payload as Record<string, unknown> : {};
  if (body.scheme !== undefined && body.scheme !== "exact") throw new Error("x402 scheme must be exact");
  if (body.network !== undefined && body.network !== "eip155:196") throw new Error("x402 network must be eip155:196");
  const inner = body.payload && typeof body.payload === "object" ? body.payload as Record<string, unknown> : body;
  const authorization = inner.authorization && typeof inner.authorization === "object"
    ? inner.authorization as Record<string, unknown> : undefined;
  if (!authorization) throw new Error("x402 exact payment needs an authorization");
  const nonce = authorization.nonce;
  if (typeof nonce !== "string" || !isHexString(nonce, 32)) throw new Error("x402 nonce must be 32 bytes");
  let from: string;
  let to: string;
  try {
    from = getAddress(String(authorization.from));
    to = getAddress(String(authorization.to));
  } catch {
    throw new Error("x402 authorization has an invalid address");
  }
  if (from !== getAddress(owner) || to !== getAddress(operator)) {
    throw new Error("x402 authorization must pay the operator from the owner");
  }
  if (BigInt(String(authorization.value)) !== amount) throw new Error("x402 authorization value must equal the fee");
  return {nonce};
}

function tapedOutId(cpu: Contract, logs: readonly {topics: readonly string[]; data: string}[]) {
  for (const log of logs) {
    try {
      const parsed = cpu.interface.parseLog(log);
      if (parsed?.name === "TapedOut") return parsed.args.circuitId as bigint;
    } catch {
      // A log from another contract.
    }
  }
  throw new Error("Tape-out receipt has no TapedOut event");
}
