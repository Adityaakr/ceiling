import {Contract, MaxUint256, Wallet, getAddress, type JsonRpcProvider} from "ethers";
import {buyArguments, COVER_DESK_ABI} from "./cover-desk.js";
import {CHAIN_ID, domainSeparator} from "./money.js";
import type {AssetInfo, CoverChain} from "./types.js";

const tokenAbi = [
  "function name() view returns (string)",
  "function version() view returns (string)",
  "function DOMAIN_SEPARATOR() view returns (bytes32)",
  "function balanceOf(address) view returns (uint256)",
  "function allowance(address,address) view returns (uint256)",
  "function approve(address,uint256) returns (bool)",
  "function transfer(address,uint256) returns (bool)",
];

export class EthersChain implements CoverChain {
  private readonly wallet: Wallet;
  private readonly cover: Contract;
  private readonly token: Contract;
  private factory!: Contract;
  private pool!: Contract;
  private registry!: Contract;
  private ready: Promise<void>;

  constructor(private readonly provider: JsonRpcProvider, coverDesk: string, usdt0: string, operatorKey: string) {
    this.wallet = new Wallet(operatorKey, provider);
    this.cover = new Contract(getAddress(coverDesk), COVER_DESK_ABI, provider);
    this.token = new Contract(getAddress(usdt0), tokenAbi, provider);
    this.ready = this.connect();
  }

  operator(): string {
    return this.wallet.address;
  }

  async chainId(): Promise<bigint> {
    return (await this.provider.getNetwork()).chainId;
  }

  async asset(): Promise<AssetInfo> {
    await this.ready;
    const address = await this.token.getAddress();
    const name = String(await this.token.name());
    let version = "1";
    try {
      version = String(await this.token.version());
    } catch {
      version = "1";
    }
    try {
      const separator = String(await this.token.DOMAIN_SEPARATOR());
      for (const candidate of [version, "1", "2"]) {
        if (domainSeparator(name, candidate, address).toLowerCase() === separator.toLowerCase()) {
          version = candidate;
          break;
        }
      }
    } catch {
      // Tokens without a domain separator keep the version probed above.
    }
    return {address: getAddress(address), name, version};
  }

  async isFactoryVault(vault: string): Promise<boolean> {
    await this.ready;
    return Boolean(await this.factory.isVault(getAddress(vault)));
  }

  async isValidCertificate(certId: string): Promise<boolean> {
    await this.ready;
    return Boolean(await this.registry.isValid(certId));
  }

  async quoteCents(certId: string, limit: number): Promise<bigint> {
    await this.ready;
    return BigInt(await this.cover.quote(certId, limit));
  }

  async freeCapital(): Promise<bigint> {
    await this.ready;
    return BigInt(await this.pool.freeAssets());
  }

  async buy(vault: string, certId: string, limit: number, maxPremium: bigint) {
    await this.ready;
    await this.assertXLayer();
    const desk = await this.cover.getAddress();
    const token = this.token.connect(this.wallet) as Contract;
    const allowance = BigInt(await token.allowance(this.wallet.address, desk));
    if (allowance < maxPremium) {
      if (allowance !== 0n) await this.send(token, "approve", [desk, 0n]);
      await this.send(token, "approve", [desk, MaxUint256]);
    }
    const receipt = await this.send(
      this.cover.connect(this.wallet) as Contract,
      "buy",
      buyArguments(vault, certId, limit, maxPremium),
    );
    let policyId: bigint | undefined;
    for (const log of receipt.logs) {
      try {
        const parsed = this.cover.interface.parseLog(log);
        if (parsed?.name === "Bought") policyId = parsed.args.policyId as bigint;
      } catch {
        // Logs from USDT0 are not CoverDesk events.
      }
    }
    if (policyId === undefined) throw new Error("CoverDesk.buy did not emit Bought");
    return {policyId, txHash: receipt.hash};
  }

  async refund(payer: string, amount: bigint): Promise<string> {
    await this.ready;
    await this.assertXLayer();
    const token = this.token.connect(this.wallet) as Contract;
    const balance = BigInt(await token.balanceOf(this.wallet.address));
    if (balance < amount) throw new Error("Operator balance cannot cover the refund");
    const receipt = await this.send(token, "transfer", [getAddress(payer), amount]);
    return receipt.hash;
  }

  private async connect() {
    const [factory, pool, registry] = await Promise.all([
      this.cover.factory() as Promise<string>,
      this.cover.pool() as Promise<string>,
      this.cover.registry() as Promise<string>,
    ]);
    this.factory = new Contract(factory, ["function isVault(address) view returns (bool)"], this.provider);
    this.pool = new Contract(pool, ["function freeAssets() view returns (uint256)"], this.provider);
    this.registry = new Contract(registry, ["function isValid(bytes32) view returns (bool)"], this.provider);
  }

  private async assertXLayer() {
    if (await this.chainId() !== BigInt(CHAIN_ID)) throw new Error("Refusing to send on a chain other than X Layer");
  }

  private async send(contract: Contract, method: string, args: unknown[]) {
    const tx = await contract.getFunction(method)(...args);
    const receipt = await tx.wait();
    if (!receipt || receipt.status !== 1) throw new Error(`${method} failed`);
    return receipt;
  }
}
