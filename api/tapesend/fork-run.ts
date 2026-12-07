import {rm} from "node:fs/promises";
import {spawn} from "node:child_process";
import {Contract, getAddress, getBytes, hexlify} from "ethers";
import {createRpc} from "../vendor/tapesend/TapeKit/kernel/src/rpc.js";
import {XLAYER_MAINNET} from "../vendor/tapesend/TapeKit/kernel/src/config.js";
import {createTapeSendChain} from "../vendor/tapesend/TapeKit/send/module/src/chain.js";
import {DOCUMENTED_HUB_IMPLEMENTATION, DOCUMENTED_OPEN_FEE_WEI, HUB} from "./constants.js";
import {digestOf, findExampleCircuit, hubAt, hubImplementation, openerAt, providerFor} from "./hub.js";
import {publicResult, sendNotice} from "./notify.js";

const rpcUrl = "http://127.0.0.1:18548";
const journal = "/tmp/ceiling-notices-fork.json";
const testKey = `0x${"11".repeat(32)}`;

async function waitForAnvil(child: ReturnType<typeof spawn>) {
  let log = "";
  child.stdout?.on("data", (chunk: Buffer) => { log += chunk.toString(); });
  child.stderr?.on("data", (chunk: Buffer) => { log += chunk.toString(); });
  for (let i = 0; i < 180; i++) {
    if (log.includes("Listening on")) return;
    if (child.exitCode !== null) throw new Error(`anvil exited: ${log.slice(-600)}`);
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
  throw new Error(`anvil did not start: ${log.slice(-600)}`);
}

async function main() {
  const anvil = spawn("anvil", [
    "--fork-url", "https://rpc.xlayer.tech",
    "--chain-id", "196",
    "--host", "127.0.0.1",
    "--port", "18548",
  ], {stdio: ["ignore", "pipe", "pipe"]});
  try {
    await waitForAnvil(anvil);
    const provider = providerFor(rpcUrl);
    try {
      const implementation = await hubImplementation(provider);
      const hub = hubAt(provider);
      const opener = openerAt(provider);
      const [fee, maxPayload, sealed, code] = await Promise.all([
        opener.FEE() as Promise<bigint>,
        hub.MAX_PAYLOAD() as Promise<bigint>,
        hub.isSealed() as Promise<boolean>,
        provider.getCode(HUB),
      ]);
      const example = await findExampleCircuit(provider, false);
      if (!example) throw new Error("No EOA-held circuit on the fork");
      await provider.send("anvil_setBalance", [example.holder, "0x3635C9ADC5DEA00000"]);
      await provider.send("anvil_impersonateAccount", [example.holder]);
      process.env.CEILING_FORK_SEND = "1";
      process.env.CEILING_DEPLOYER = example.holder;
      delete process.env.CEILING_DEPLOYER_KEY;
      delete process.env.CEILING_MAINNET_SEND;
      delete process.env.CEILING_NOTICES_MODE;
      const signer = await provider.getSigner(example.holder);
      if (!example.opened) {
        const open = await (opener.connect(signer) as Contract).getFunction("open")(
          example.circuits, example.tokenId, {value: fee},
        );
        const opened = await open.wait();
        if (!opened || opened.status !== 1) throw new Error("open() failed");
      }
      const published = await (hub.connect(signer) as Contract).getFunction("publishKey")(
        example.circuits, example.tokenId, 1, 0, testKey, 4n,
      );
      const keyReceipt = await published.wait();
      if (!keyReceipt || keyReceipt.status !== 1) throw new Error("publishKey failed");
      await rm(journal, {force: true});
      const tx = `0x${"44".repeat(32)}`;
      const result = await sendNotice({
        type: "new-payee",
        vault: getAddress(`0x${"33".repeat(20)}`),
        payee: getAddress(`0x${"55".repeat(20)}`),
        amount: 5_000_000n,
        payId: 2n,
        txHash: tx,
        processor: example.circuits,
        circuitId: example.tokenId,
      }, {
        provider,
        rpcUrl,
        fork: true,
        sendFlag: true,
        identity: {circuits: example.circuits, tokenId: example.tokenId},
        outboxPath: journal,
        env: process.env,
      });
      if (!result.sent || result.inboxIndex === undefined) throw new Error(`notice was not sent: ${publicResult(result)}`);
      await provider.send("anvil_mine", ["0x5"]);
      const sender = result.plan.from;
      if (!sender?.container) throw new Error("sender container missing");
      const rpc = createRpc({
        urls: [rpcUrl], quorum: 1, strictQuorum: 1, shuffle: false, timeoutMs: 20_000, headGraceMs: 0,
      });
      const chain = createTapeSendChain({network: XLAYER_MAINNET, rpc, hub: HUB});
      const sentPayload = getBytes(result.plan.payload);
      const page = await chain.outbox(sender.container, {limit: 10});
      const item = page.items.find(entry => entry.digest.toLowerCase() === digestOf(result.plan.ref, sentPayload).toLowerCase());
      if (!item) throw new Error("outbox is missing the notice digest");
      const fetched = await chain.fetchMessage(item);
      const digest = digestOf(fetched.ref, fetched.payload);
      if (digest !== item.digest.toLowerCase()) throw new Error("fetched payload does not match the hub digest");
      if (hexlify(fetched.payload).toLowerCase() !== result.plan.payload.toLowerCase()) {
        throw new Error("fetched payload is not the notice that was sent");
      }
      const report = {
        ok: true,
        hub: getAddress(HUB),
        implementation,
        documentedImplementation: getAddress(DOCUMENTED_HUB_IMPLEMENTATION),
        hubWarning: implementation.toLowerCase() === DOCUMENTED_HUB_IMPLEMENTATION.toLowerCase() ? null : "hub-changed",
        sealed,
        maxPayload: maxPayload.toString(10),
        codeBytes: (code.length - 2) / 2,
        openFeeWei: fee.toString(10),
        documentedOpenFeeWei: DOCUMENTED_OPEN_FEE_WEI.toString(10),
        openFeeMatchesDocumented: fee === DOCUMENTED_OPEN_FEE_WEI,
        openedOnThisRun: !example.opened,
        circuits: example.circuits,
        tokenId: example.tokenId.toString(10),
        container: sender.container,
        txHash: result.txHash,
        inboxIndex: result.inboxIndex.toString(10),
        digest,
        sendGas: result.plan.sendGas,
      };
      console.log(publicResult(report));
    } finally {
      provider.destroy();
    }
  } finally {
    anvil.kill();
  }
}

main().catch(error => {
  const message = error instanceof Error ? error.message : "fork notice failed";
  if (process.env.CEILING_DEPLOYER_KEY && message.includes(process.env.CEILING_DEPLOYER_KEY)) {
    console.error(JSON.stringify({ok: false, error: "fork notice failed"}));
  } else {
    console.error(JSON.stringify({ok: false, error: message}));
  }
  process.exitCode = 1;
});
