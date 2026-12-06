# TapeSend notices and TAP-12 claims

Ceiling sends three public notices from its own container: a payment to a payee who was not on the allowlist, cover bought, and a claim settled. "Not intended" claims can later be sealed TAP-12 commitments. This is a Ceiling profile of TAP-12, not a new TAP-12 kind.

The hub does not interpret the JSON. Public notices use TAP-10 content (`v`, `kind`, `subject`, `body`) plus a `ceiling` member. The reference is `keccak256(abi.encodePacked("ceiling/notice/v1", type, id))`. It is not an `SCV1` reference.

## Who sends

The default sender is the site container, once that container exists. A dedicated 4-NAND notices chip (a 2-input XOR) is optional so the keeper key does not have to hold the site NFT. Opening a container costs the opener `FEE()`. That fee was 0.08 OKB when this was checked. It is an optional spend for Aditya. This repository does not tape out that chip and does not send the open transaction.

`npm run tapesend -- chip` prints the netlist. It does not broadcast.

## What was already known about the hub

These points were checked before this change. This document repeats them so a reviewer does not have to rediscover them.

- Hub proxy `0xe61A9C7213a6Aa616C246a2B569e555B417b25ee` on chain 196. `MAX_PAYLOAD` 16000. `isSealed` false. Factory `0x1f09daefa827f02cbb40967cc91b259763760761`. Owner `0x571d447f4f24688eC35Ccf07f1D6993655F6aF15`.
- Container opener `0x536adD8F30f03b69f6fbF29d425A816A0dC50106`. `open(address,uint256)` is payable. `FEE` was 0.08 OKB.
- `send` selector `0xa181b579`. `publishKey` selector `0x23e0bbc6`. `Sent` topic `0xd75bb8082dd3ae8bb88682115ee1412a8e8051cc81d0e4c01dc3b06c0cf61020`.
- Only the current holder of a circuit NFT on a registered processor, whose container is opened, can send. A public payload does not need the recipient's key. `to` is `endpointOf(accountOf(processor, circuitId))`, which exists before that container is opened.
- X Layer `eth_getLogs` rejects ranges over 100 blocks. The keeper pages mainnet at 100 blocks. A fork may use a wider page. The app does not scan a range: it reads `outboxPage` for Ceiling's container, then loads each payload from that one block and checks `keccak256(ref ‖ keccak256(payload))`.

## Warning: the hub implementation moved

The X Layer hub proxy's ERC-1967 implementation was `0xf6b86f44bd039bacc8d3670971d556202d579261` around block 77.8M. TapeKit's accepted X Layer implementation is `0xdCC57797089eBD9f26e686379A4323f353a3F9C6`, which was current until at least block 74M and was gone by block 77.7M. The hub is unsealed, so the owner can upgrade it. A strict TapeSend client can show `hub-changed` and refuse to send.

Ceiling still builds the call from the TAP-10 ABI above, simulates it, and records `hubWarning: "hub-changed"` when the slot differs. A failed simulation is reported. It does not by itself switch notices to the JSON fallback.

On 6 Dec 2026 the live slot was still `0xf6b86f44bD039bACc8D3670971D556202d579261`, `isSealed` was false, and `FEE()` was `80000000000000000` wei (0.08 OKB). A read-only `eth_estimateGas` of `send` from an already opened circuit returned 179,092 gas. On an Anvil fork of the latest block, token 3 of `0x839bdD6fa7A66416A609A735e11DE5411B98574e` was opened, `publishKey` succeeded, and `send` was read back through `fetchMessage` with digest `0xd6da69f550c025e01e7ba8235af45bf2d314c06b94b5cb3151bbc3f53ae2b5b2`. That circuit is not Ceiling's container. The current implementation accepted these calls. A later upgrade can still break them.

## Warning: TAP-12 has no claim kind

TAP-12 kinds are promise and forecast. Ceiling's "not intended" record, when Part B is used, is a promise. The open time is the filing time plus the 72 hour refund window. The claim text is: payment `<payId>` from vault `<v>` to `<payee>` was not intended by the owner. `scv.claim` and `scv.slot` are unused.

A reviewer who approves must reveal the content. A verdict without `scv.key` is `undecidable` in TAP-12, so evidence for an approved claim becomes public. Private evidence stays inside the sealed commitment only while the claim is pending or rejected.

## Keeper

`Payment` with `approved == false` and outcome paid becomes "New payee paid". `Bought` becomes "Cover bought". `Settled` becomes "Claim settled". The keeper sends from `CEILING_NOTICES_CIRCUITS` / `CEILING_NOTICES_TOKEN` to the agent chip's endpoint.

Sends are dry-run unless asked. A fork send needs `CEILING_FORK_SEND=1`, `--send`, and `XLAYER_RPC_URL=http://127.0.0.1:<port>` on a pinned Anvil fork. A mainnet send needs `CEILING_MAINNET_SEND=1`, `--send`, and `--confirm` equal to the dry-run `planHash`. The journal path `CEILING_NOTICE_OUTBOX` is mode 0600 and lives outside the repo. A retry with the same type and id does not send again.

The deployer key is read only when a send is authorized and `CEILING_DEPLOYER_KEY` is set. A dry-run uses the public `CEILING_DEPLOYER` address for `eth_estimateGas` and does not read a key. Output is refused if it contains that key.

## Sealed commitments

This is a Ceiling profile of TAP-12, not a TAP-12 claim kind. The kind byte is promise (`0x01`). The open time is the filing time plus the 72 hour refund window. The body is `payment <payId> from vault <v> to <payee> was not intended by the owner`. `scv.claim` and `scv.slot` are unused. `scv.nonce` is random so identical sentences do not share a payload.

The author seals to the judge's published key and to the author's own key, and sends with an `SCV1` commitment `ref`. The commitment id is the TAP-10 message id. `ClaimsDesk.file(policyId, payId, 1, commitmentId)` stores that id. The four-argument selector is `0xf1ec9bdf`, from the unmerged claims branch this stack includes. The on-chain claim is what pays. The hub record is the sealed clock.

After two reviewers call `review(claimId, true)`, the keeper opens the commitment with the judge key and sends a public verdict to the author. `scv.outcome` is `hit` or `miss`, `scv.sources` names ClaimsDesk, and `scv.key` is included so a reader can decrypt. Fewer than two matching votes produce `undecidable` and do not reveal the key. A reader that rebuilds the record marks a revealed designated verdict `judged`.

The judge key is derived with `deriveKeyPair` from two identical holder signatures. A non-deterministic wallet is refused. The content key is kept in the mode-0600 journal and is not printed. It becomes public only inside the verdict, which is what TAP-12 requires for an approval.

Sealing is not in the DeWEB page. The single-file size limit from CE-09 is still unknown, so `npm run tapesend -- commit` writes the sealed payload's content key into `CEILING_NOTICE_OUTBOX` and prints only the `ref`. The page's claim form passes that commitment id to `file` when it is present.

## Fallback, not chosen

`CEILING_NOTICES_MODE=json` writes the same notices into the journal and labels them "TapeSend notices unavailable on X Layer's current hub". The app shows that label when the build's `notices.mode` is `json`. The default remains TapeSend. Choosing the fallback, if the hub send fails or the dedicated container is too expensive, waits until Monday 12:00 IST.

## App

The notices section reads `outboxCount` and `outboxPage` on the hub for Ceiling's container. Bodies are decoded with the vendored `decodeContent` after `parsePayload`. Until `notices.container` is set, the section says the container is not recorded and that the dedicated chip is an optional 0.08 OKB open.
