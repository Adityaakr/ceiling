import assert from "node:assert/strict";
import {test} from "node:test";
import {id, hexlify, randomBytes} from "ethers";
import {x25519} from "@noble/curves/ed25519.js";
import {openPayload} from "../vendor/tapesend/TapeKit/send/module/src/index.js";
import {commitmentRef, sealCommitment} from "./commit.js";
import {HUB} from "./constants.js";
import {rebuildRecord} from "./record.js";
import {outcomeFor, publicVerdict} from "./verdict.js";

const vault = "0x1111111111111111111111111111111111111111";
const payee = "0x2222222222222222222222222222222222222222";
const judgeSecret = randomBytes(32);
const judge = x25519.getPublicKey(judgeSecret);
const authorSecret = randomBytes(32);
const author = x25519.getPublicKey(authorSecret);
const judgeEndpoint = "0x" + "00".repeat(11) + "c4" + "33".repeat(20);
const authorEndpoint = "0x" + "00".repeat(11) + "c4" + "44".repeat(20);

test("a promise commitment opens with the judge key and a verdict is judged", () => {
  const openTime = 1_700_000_000n;
  const sealed = sealCommitment({
    payId: 4n, vault, payee, openTime,
    to: judgeEndpoint, from: authorEndpoint, judgeKey: judge, authorKey: author,
  });
  assert.equal(sealed.ref, commitmentRef(openTime));
  assert.match(sealed.body, /was not intended by the owner/);
  const opened = openPayload({
    payload: sealed.payload, secretKey: judgeSecret, to: judgeEndpoint, from: authorEndpoint,
    hub: HUB, ref: sealed.ref, chainId: 196,
  });
  assert.equal(opened.kind, "sealed");
  assert.equal(id("file(uint256,uint256,uint8,bytes32)").slice(0, 10), "0xf1ec9bdf");
  const commitment = {
    ref: sealed.ref,
    payload: sealed.payload,
    from: authorEndpoint,
    to: judgeEndpoint,
    inboxIndex: 7n,
    timestamp: openTime - 10n,
  };
  const before = rebuildRecord({commitment, now: openTime - 1n});
  assert.equal(before.status, "sealed");
  const verdict = publicVerdict({
    commitmentId: before.id,
    to: judgeEndpoint,
    inboxIndex: 7n,
    approvals: 2,
    rejections: 0,
    contentKey: sealed.contentKey,
    claimId: 3n,
    at: Number(openTime + 1n),
  });
  const judged = rebuildRecord({
    commitment,
    verdict: {
      ref: verdict.ref,
      payload: verdict.payload,
      from: "0x" + "33".repeat(20),
      to: authorEndpoint,
      inboxIndex: 1n,
      timestamp: openTime + 1n,
    },
    now: openTime + 120n,
  });
  assert.equal(judged.status, "judged");
  assert.equal(outcomeFor(0, 2), "miss");
  assert.equal(outcomeFor(1, 1), "undecidable");
  assert.equal(hexlify(sealed.contentKey).length, 66);
});
