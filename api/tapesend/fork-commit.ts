import {spawn} from "node:child_process";
import {Contract, HDNodeWallet, getAddress, hexlify} from "ethers";
import {endpointId} from "../vendor/tapesend/TapeKit/send/module/src/chain.js";
import {commitmentId, deriveJudgeKey, sealCommitment} from "./commit.js";
import {HUB} from "./constants.js";
import {findExampleCircuit, hubAt, hubImplementation, openerAt, providerFor} from "./hub.js";
import {rebuildRecord} from "./record.js";
import {publicVerdict} from "./verdict.js";

const rpcUrl = "http://127.0.0.1:18549";
const phrase = "test test test test test test test test test test test junk";

function account(index: number) {
  return HDNodeWallet.fromPhrase(phrase, undefined, `m/44'/60'/0'/0/${index}`).connect(providerFor(rpcUrl));
}

async function waitForAnvil(child: ReturnType<typeof spawn>) {
  let log = "";
  child.stdout?.on("data", (chunk: Buffer) => { log += chunk.toString(); });
  child.stderr?.on("data", (chunk: Buffer) => { log += chunk.toString(); });
  for (let i = 0; i < 180; i++) {
    if (log.includes("Listening on")) return;
    if (child.exitCode !== null) throw new Error(`anvil exited: ${log.slice(-400)}`);
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
  throw new Error(`anvil did not start: ${log.slice(-400)}`);
}

async function cpuIndex(provider: ReturnType<typeof providerFor>, circuits: string) {
  const factory = new Contract("0x1f09daefa827f02cbb40967cc91b259763760761", [
    "function cpuCount() view returns (uint256)",
    "function cpuAt(uint256) view returns (address)",
  ], provider);
  const count = Number(await factory.cpuCount() as bigint);
  for (let i = 0; i < count; i++) {
    const cpu = getAddress(await factory.cpuAt(i) as string);
    if (cpu === getAddress(circuits)) return BigInt(i);
  }
  throw new Error("Processor is not in the factory");
}

async function takeCircuit(provider: ReturnType<typeof providerFor>, circuits: string, tokenId: bigint, next: string) {
  const nft = new Contract(circuits, [
    "function ownerOf(uint256) view returns (address)",
    "function transferFrom(address,address,uint256)",
  ], provider);
  const owner = getAddress(await nft.ownerOf(tokenId) as string);
  await provider.send("anvil_setBalance", [owner, "0x8AC7230489E80000"]);
  await provider.send("anvil_impersonateAccount", [owner]);
  const signer = await provider.getSigner(owner);
  const moved = await (nft.connect(signer) as Contract).getFunction("transferFrom")(owner, next, tokenId);
  const receipt = await moved.wait();
  if (!receipt || receipt.status !== 1) throw new Error("Circuit transfer failed");
}

async function main() {
  if (!rpcUrl.startsWith("http://127.0.0.1:")) throw new Error("This fork refuses any non-loopback RPC");
  const anvil = spawn("anvil", [
    "--fork-url", "https://rpc.xlayer.tech", "--chain-id", "196", "--host", "127.0.0.1", "--port", "18549",
  ], {stdio: ["ignore", "pipe", "pipe"]});
  const provider = providerFor(rpcUrl);
  try {
    await waitForAnvil(anvil);
    const example = await findExampleCircuit(provider, true);
    if (!example) throw new Error("No circuit to transfer on the fork");
    const nft = new Contract(example.circuits, ["function ownerOf(uint256) view returns (address)"], provider);
    let authorToken = 0n;
    for (let tokenId = 1n; tokenId <= 15n; tokenId++) {
      if (tokenId === example.tokenId) continue;
      try { await nft.ownerOf(tokenId); authorToken = tokenId; break; }
      catch { /* this token id is not minted */ }
    }
    if (authorToken === 0n) throw new Error("Need a second circuit token for the author");
    const judge = account(0);
    const author = account(1);
    await takeCircuit(provider, example.circuits, example.tokenId, judge.address);
    await takeCircuit(provider, example.circuits, authorToken, author.address);
    for (const wallet of [judge, author]) {
      await provider.send("anvil_setBalance", [wallet.address, "0x8AC7230489E80000"]);
    }
    const opener = openerAt(provider);
    const fee = await opener.FEE() as bigint;
    for (const [wallet, tokenId] of [[judge, example.tokenId], [author, authorToken]] as const) {
      const isOpen = Boolean(await opener.isOpened(example.circuits, tokenId));
      if (!isOpen) {
        const open = await (opener.connect(wallet) as Contract).getFunction("open")(example.circuits, tokenId, {value: fee});
        const receipt = await open.wait();
        if (!receipt || receipt.status !== 1) throw new Error("open() failed");
      }
    }
    const hub = hubAt(provider);
    const index = await cpuIndex(provider, example.circuits);
    const judgeContainer = getAddress(await hub.accountOf(example.circuits, example.tokenId) as string);
    const authorContainer = getAddress(await hub.accountOf(example.circuits, authorToken) as string);
    const judgeEndpoint = hexlify(await hub.endpointOf(judgeContainer) as string).toLowerCase();
    const authorEndpoint = endpointId(196, authorContainer);
    const judgeKey = await deriveJudgeKey({
      sign: text => judge.signMessage(text),
      tokenId: example.tokenId,
      cpuIndex: index,
      container: judgeContainer,
      holder: judge.address,
    });
    const authorKey = await deriveJudgeKey({
      sign: text => author.signMessage(text),
      tokenId: authorToken,
      cpuIndex: index,
      container: authorContainer,
      holder: author.address,
    });
    const published = await (hub.connect(judge) as Contract).getFunction("publishKey")(
      example.circuits, example.tokenId, 1, 0, hexlify(judgeKey.publicKey), 4n,
    );
    const keyReceipt = await published.wait();
    if (!keyReceipt || keyReceipt.status !== 1) throw new Error("publishKey failed");
    const block = await provider.getBlock("latest");
    if (!block) throw new Error("No block");
    const openTime = BigInt(block.timestamp) + 72n * 60n * 60n;
    const sealed = sealCommitment({
      payId: 4n,
      vault: "0x1111111111111111111111111111111111111111",
      payee: "0x2222222222222222222222222222222222222222",
      openTime,
      to: judgeEndpoint,
      from: authorEndpoint,
      judgeKey: judgeKey.publicKey,
      authorKey: authorKey.publicKey,
    });
    const sent = await (hub.connect(author) as Contract).getFunction("send")(
      example.circuits, authorToken, judgeEndpoint, sealed.ref, sealed.payload,
    );
    const receipt = await sent.wait();
    if (!receipt || receipt.status !== 1) throw new Error("commitment send failed");
    const logged = receipt.logs.map((log: {topics: string[]; data: string}) => {
      try { return hub.interface.parseLog(log); } catch { return null; }
    }).find((log: {name?: string} | null) => log?.name === "Sent");
    if (!logged) throw new Error("commitment receipt has no Sent event");
    const inboxIndex = logged.args.inboxIndex as bigint;
    const id = commitmentId(judgeEndpoint, inboxIndex);
    await provider.send("evm_increaseTime", [Number(72n * 60n * 60n + 120n)]);
    await provider.send("evm_mine", []);
    const nowBlock = await provider.getBlock("latest");
    if (!nowBlock) throw new Error("No block after the warp");
    const verdict = publicVerdict({
      commitmentId: id,
      to: judgeEndpoint,
      inboxIndex,
      approvals: 2,
      rejections: 0,
      contentKey: sealed.contentKey,
      claimId: 1n,
      at: nowBlock.timestamp,
    });
    const judgedTx = await (hub.connect(judge) as Contract).getFunction("send")(
      example.circuits, example.tokenId, authorEndpoint, verdict.ref, verdict.payload,
    );
    const judgedReceipt = await judgedTx.wait();
    if (!judgedReceipt || judgedReceipt.status !== 1) throw new Error("verdict send failed");
    const record = rebuildRecord({
      commitment: {
        ref: sealed.ref,
        payload: sealed.payload,
        from: authorEndpoint,
        to: judgeEndpoint,
        inboxIndex,
        timestamp: BigInt(block.timestamp),
      },
      verdict: {
        ref: verdict.ref,
        payload: verdict.payload,
        from: judgeContainer,
        to: authorEndpoint,
        inboxIndex: 0n,
        timestamp: BigInt(nowBlock.timestamp),
      },
      now: BigInt(nowBlock.timestamp),
    });
    if (record.status !== "judged") throw new Error(`TAP-12 status is ${record.status}`);
    const implementation = await hubImplementation(provider);
    console.log(JSON.stringify({
      ok: true,
      status: record.status,
      commitmentId: id,
      inboxIndex: inboxIndex.toString(10),
      openTime: openTime.toString(10),
      now: nowBlock.timestamp,
      implementation,
      judge: judge.address,
      author: author.address,
      hubWarning: "hub-changed",
    }));
  } finally {
    provider.destroy();
    anvil.kill();
  }
}

main().catch(error => {
  const message = error instanceof Error ? error.message : "commitment fork failed";
  console.error(JSON.stringify({ok: false, error: message.includes("test test test") ? "commitment fork failed" : message}));
  process.exitCode = 1;
});
