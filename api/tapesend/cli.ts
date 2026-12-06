import {getAddress, getBytes, hexlify} from "ethers";
import {sealCommitment} from "./commit.js";
import {noticesChip, noticesChipHash, noticesXor} from "./chip.js";
import {DOCUMENTED_OPEN_FEE_WEI, FALLBACK_LABEL} from "./constants.js";
import {findExampleCircuit, providerFor} from "./hub.js";
import {readJournal, writeJournal} from "./journal.js";
import {scanKeeper} from "./keeper.js";
import {explain, publicResult, sendNotice, type NoticeRequest} from "./notify.js";
import type {NoticeType} from "./constants.js";

function flags(argv: string[]) {
  const values = new Map<string, string | true>();
  const rest: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const item = argv[i]!;
    if (!item.startsWith("--")) { rest.push(item); continue; }
    const key = item.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith("--")) values.set(key, true);
    else { values.set(key, next); i += 1; }
  }
  return {command: rest[0] ?? "plan", values};
}

function text(values: Map<string, string | true>, name: string) {
  const value = values.get(name);
  if (typeof value !== "string" || value.length === 0) throw new Error(`Missing --${name}`);
  return value;
}

function optional(values: Map<string, string | true>, name: string) {
  const value = values.get(name);
  return typeof value === "string" ? value : undefined;
}

function requestFrom(values: Map<string, string | true>): NoticeRequest {
  const type = text(values, "type") as NoticeType;
  const id = BigInt(text(values, "id"));
  const request: NoticeRequest = {
    type,
    vault: text(values, "vault"),
    payee: optional(values, "payee"),
    amount: BigInt(text(values, "amount")),
    txHash: text(values, "tx"),
    processor: text(values, "processor"),
    circuitId: BigInt(text(values, "circuit")),
  };
  if (type === "new-payee") request.payId = id;
  else if (type === "cover-bought") request.policyId = id;
  else if (type === "claim-settled") request.claimId = id;
  else throw new Error(`Unknown notice type ${type}`);
  return request;
}

async function forkPinned(provider: ReturnType<typeof providerFor>) {
  try {
    const info = await provider.send("anvil_nodeInfo", []) as {forkConfig?: {forkBlockNumber?: string | number}};
    const block = Number(info?.forkConfig?.forkBlockNumber);
    return Number.isSafeInteger(block) && block > 0;
  } catch {
    return false;
  }
}

async function main() {
  const {command, values} = flags(process.argv.slice(2));
  if (command === "chip") {
    const chip = noticesChip();
    const lines = [0, 1].flatMap(left => [0, 1].map(right => `${left} xor ${right} = ${noticesXor(left, right)}`));
    console.log(publicResult({
      gates: chip.netlist.length / 7,
      nIn: chip.nIn,
      nOut: chip.nOut,
      hash: noticesChipHash(),
      netlist: `0x${Buffer.from(chip.netlist).toString("hex")}`,
      xor: lines,
      openFeeWei: DOCUMENTED_OPEN_FEE_WEI.toString(10),
      note: "Optional 4-NAND notices chip. Default is the site container. Opening costs the opener FEE, documented at 0.08 OKB. This command does not tape out or send.",
    }));
    return;
  }

  if (command === "commit") {
    const path = process.env.CEILING_NOTICE_OUTBOX;
    if (!path) throw new Error("Set CEILING_NOTICE_OUTBOX. The content key is written there and is not printed.");
    const sealed = sealCommitment({
      payId: BigInt(text(values, "pay-id")),
      vault: text(values, "vault"),
      payee: text(values, "payee"),
      openTime: BigInt(text(values, "open")),
      to: text(values, "to"),
      from: text(values, "from"),
      judgeKey: getBytes(text(values, "judge-key")),
      authorKey: getBytes(text(values, "author-key")),
    });
    const journal = await readJournal(path);
    const key = `commitment:${sealed.ref}`;
    journal.notices[key] = {
      key, type: "commitment", id: sealed.openTime.toString(10), ref: sealed.ref,
      to: text(values, "to"), payloadHash: hexlify(sealed.payload), status: "sealed",
      contentKey: hexlify(sealed.contentKey), at: new Date(0).toISOString(),
    };
    await writeJournal(path, journal);
    const printed = publicResult({
      ref: sealed.ref,
      openTime: sealed.openTime.toString(10),
      payloadBytes: sealed.payload.length,
      journal: path,
      note: "The content key is in the journal. It is not printed. This command does not send.",
    });
    if (printed.toLowerCase().includes(hexlify(sealed.contentKey).slice(2).toLowerCase())) {
      throw new Error("Refusing to print the content key");
    }
    console.log(printed);
    return;
  }

  const rpcUrl = process.env.XLAYER_RPC_URL ?? "https://rpc.xlayer.tech";
  const provider = providerFor(rpcUrl);
  try {
    if (command === "discover") {
      const example = await findExampleCircuit(provider, true);
      console.log(publicResult({
        readOnly: true,
        rpc: rpcUrl,
        example: example && {
          name: example.name,
          circuits: example.circuits,
          tokenId: example.tokenId.toString(10),
          holder: example.holder,
          opened: example.opened,
        },
        note: "Read-only. This is an existing X Layer circuit, not Ceiling's notices container.",
      }));
      return;
    }

    if (command === "keeper") {
      const hits = await scanKeeper({
        provider,
        rpcUrl,
        fromBlock: Number(text(values, "from-block")),
        toBlock: Number(text(values, "to-block")),
        cover: getAddress(text(values, "cover")),
        claims: getAddress(text(values, "claims")),
      });
      console.log(publicResult({hits: hits.map(hit => ({
        type: hit.type,
        vault: hit.vault,
        processor: hit.processor,
        circuitId: hit.circuitId?.toString(10),
        amount: hit.fields.amount.toString(10),
        payId: hit.fields.payId?.toString(10),
        policyId: hit.fields.policyId?.toString(10),
        claimId: hit.fields.claimId?.toString(10),
        txHash: hit.fields.txHash,
      }))}));
      if (!values.has("send")) return;
      for (const hit of hits) {
        if (!hit.processor || hit.circuitId === undefined) throw new Error("Keeper hit is missing the agent chip");
        const result = await sendNotice({...hit.fields, processor: hit.processor, circuitId: hit.circuitId}, {
          provider, rpcUrl, fork: await forkPinned(provider), sendFlag: true,
          confirm: optional(values, "confirm"),
          outboxPath: process.env.CEILING_NOTICE_OUTBOX,
        });
        console.log(publicResult(result));
      }
      return;
    }

    if (command !== "plan" && command !== "notify") throw new Error("Commands: plan, notify, keeper, chip, discover");
    const result = await sendNotice(requestFrom(values), {
      provider,
      rpcUrl,
      fork: await forkPinned(provider),
      sendFlag: command === "notify" && values.has("send"),
      confirm: optional(values, "confirm"),
      outboxPath: process.env.CEILING_NOTICE_OUTBOX,
    });
    console.log(publicResult({
      ...result,
      fallbackLabel: result.plan.mode === "json" ? FALLBACK_LABEL : undefined,
      next: result.decision.action === "dry-run"
        ? "Dry-run only. A fork send needs CEILING_FORK_SEND=1, --send, and a loopback Anvil URL. A mainnet send needs CEILING_MAINNET_SEND=1, --send, and --confirm <planHash>."
        : undefined,
    }));
    if (result.decision.action === "refuse") process.exitCode = 1;
  } finally {
    provider.destroy();
  }
}

main().catch(error => {
  const message = explain(error);
  try { console.error(publicResult({error: message})); }
  catch { console.error("TapeSend command failed"); }
  process.exitCode = 1;
});
