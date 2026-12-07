# Publishing the app on DeWEB

The Ceiling app is one HTML file. It lives in the ERC-6551 container of one TapeOut circuit on X Layer, and TapeKit serves that container at a public gateway. `npm run deweb -- <app.html>` plans the publication and sends nothing. A real send is a separate, confirmed step. This ticket does not publish.

The app build itself is CE-08, on another branch. This script publishes whatever single HTML file it is given.

## Answers

| Question | Answer | Confirmed |
|---|---|---|
| Open a container | `Opener.open(processor, circuitId)` with `msg.value` equal to `FEE()`. At block 77,800,850 that fee was 0.08 OKB. | Live `eth_call`, opener bytecode, and a fork send |
| Upload one HTML file | `putFile` writes the first chunk of at most 24,000 bytes. `appendChunk` adds the rest. The declared hash is the SHA-256 of the whole file. | Selectors in the pinned implementation; fork read-back matched |
| Bind a `.tape` name | `DomainBinding.bind("<circuit>.2.<processorIndex>.tape", container, months)` with `msg.value = months × monthlyFee()`. At the same block `monthlyFee()` was 0. | Live `eth_call` and a fork `bind` |
| Gateway URL | `https://<circuit>-2-<processorIndex>.tapekit.org/`. The `2` is X Layer's area code, not the processor number. | TapeKit `name.js`; live site `6.2.272.tape` answers at `https://6-2-272.tapekit.org/` |
| Status page and SHA-256 | The browser status page is `/.tape/status`. It lists files read in that session as verified when the bytes match the on-chain SHA-256. File responses carry `x-tape-sha256` and `x-tape-verified`. | Live response headers on an existing site; in-browser table is the Service Worker, see below |
| Per-file limit | 350 chunks × 24,000 bytes = 8,400,000 bytes. `CHUNK_MAX()` on the live registry is 24,000. | SPEC §5 and a live `CHUNK_MAX()` call |
| External JSON-RPC | A page may `fetch` `https://rpc.xlayer.tech`. That node allows browser CORS, and the deployed gateway's `connect-src` allows `https:`. External scripts are blocked. | Live CORS check and the deployed `serve.js` |

## Contracts on X Layer (chain ID 196)

Same addresses on Base. TapeKit pins the implementations.

| Contract | Address |
|---|---|
| Processor factory | `0x1f09DAeFA827f02CBb40967cc91b259763760761` |
| Container opener | `0x536adD8F30f03b69f6fbF29d425A816A0dC50106` |
| SiteRegistry proxy | `0xd6EFb7adCc9c83dC4924Ad56f6a8E4e969b9ADB6` |
| SiteRegistry implementation | `0xa85c4143d1D4A77f54b8e4ecC9E6D1418Afea45f` |
| DomainBinding proxy | `0x68809Fd2fb343aA57D0aeB7f33Defe477c9666f9` |
| DomainBinding implementation | `0x5eBF29b80789e548907C707530C3C7607C4347Df` |

The script reads the ERC-1967 implementation slot and refuses to send if either proxy points somewhere else. At block 77,800,850 both slots matched the table. There were 493 processors. The block gas limit was 210,000,000. `eth_gasPrice` was 20,000,001 wei (0.020000001 gwei) and the base fee was 20,000,000 wei. `eth_maxPriorityFeePerGas` returned 1 wei.

## Steps

The caller must hold the circuit NFT. While the circuit is listed for sale, TapeKit's spec says the holder cannot edit the site. The market contract is not in the TapeKit repo, so a listing shows up as a revert from `staticCall`.

1. Find the processor's index with `factory.cpuAt`. The index is append-only. The name uses that index, not the processor address. `CEILING_PROCESSOR_INDEX` skips the scan after one `cpuAt` check.
2. `opener.accountOf(processor, circuitId)` is the container address even before the container exists. `isOpened` is false until step 3.
3. If it is not opened, `opener.open(processor, circuitId)` payable with exactly `FEE()`. The opener bytecode contains selectors `FEE()` (`0xc57981b5`) and `open(address,uint256)` (`0x0a0e5c9d`).
4. Hash the file bytes with SHA-256. That 32-byte hash is what readers check. Also record keccak256 of the same bytes; the certificate registry uses keccak, the gateway uses SHA-256.
5. Split the file into 24,000-byte chunks. `putFile(container, "index.html", "text/html; charset=utf-8", sha256, firstChunk)` writes chunk 0 and replaces any previous file at that path. `appendChunk(container, "index.html", expectIndex, chunk)` writes the rest. `expectIndex` is 1, then 2, and so on, and must equal the current chunk count, so a retried append cannot double-write. Both selectors are in the pinned SiteRegistry implementation (`0xfab2ed82`, `0xe2b51347`).
6. `setFallback(container, "index.html")` (`0x4dc21ad0`) makes extension-less paths such as `/` land on the file. `/` already maps to `index.html` when that file exists; the fallback covers client-side routes.
7. If `isLive(name, container)` and `isContainerLive(container)` are both false, `bind(name, container, months)` (`0x69e292ce`) with `msg.value = months × monthlyFee()`. `months` is 1 to 120. One payment on the container activates its canonical name. The script does not extend a name that is already live. Default `CEILING_DEWEB_MONTHS` is 120. At the fee read below, 120 months costs no protocol OKB.

The on-chain name for X Layer is `<circuitId>.2.<processorIndex>.tape`. SPEC v0.2 itself only specifies BNB's `<circuitId>.<processorIndex>.tape`. The area code is in the TapeKit kernel and README: X Layer is area 2, Base is area 3. The gateway host replaces the dots with hyphens: `1.2.344.tape` is `https://1-2-344.tapekit.org/`. The tape URL is `tape://1.2.344.tape/`.

## Gateway check

Two hostnames serve one site.

- `https://<circuit>-2-<processorIndex>.tapekit.org/` is the self-verify origin. The server returns a bootstrap page. After the Service Worker installs, the browser reads X Layer itself, checks each file's length and SHA-256, and will not display a mismatch. `/.tape/status` is the script-free status page for that session, and `?json=1` is the same report as JSON. A client that is not a browser gets the bootstrap instead: a GET of `https://6-2-272.tapekit.org/.tape/status` on 6 Dec 2026 returned the 2,817-byte bootstrap, and the live `/sw.js` and `/.tape/serve.js` matched TapeKit `main` byte for byte.
- `https://<circuit>-2-<processorIndex>-open.tapekit.org/` is the server-read origin for browsers that cannot install a Service Worker. The worker reads the chain, checks the hash, and returns the file with `x-tape-sha256`, `x-tape-verified`, and `x-tape-mode: server`. Its `/.tape/status` explains that the check happened on the server; it is not the per-file table.

Checked live, without publishing: `https://6-2-272-open.tapekit.org/index.html` returned `x-tape-name: 6.2.272.tape`, `x-tape-verified: 1`, `x-tape-mode: server`, and `x-tape-sha256: 0x58794e4fcb044fab7731300228b7c011af6a38ebf932d52c05186ff76bf76452`. The CSP on that response is the one in `serve.js`, including `connect-src 'self' blob: data: https: wss:` and `script-src 'self' 'unsafe-inline' 'unsafe-eval' blob:`.

After a mainnet send, the script polls the `-open` file URL until the body hashes to the file, `x-tape-sha256` matches, and `x-tape-verified` is `1`. It also records what both status URLs returned. A fork send skips the poll: the public gateway reads X Layer mainnet, not the fork. Open `https://<circuit>-2-<processorIndex>.tapekit.org/.tape/status` in a browser for the session file table. The chain can be a couple of blocks ahead of the gateway's pinned block, so the poll retries for 90 seconds.

## JSON-RPC from the page

SPEC §7.8 says a Service Worker must block off-chain `fetch` and `XMLHttpRequest` by default, except the shell's node URLs, and let the visitor allow them per site. The gateway that is deployed today does not do that for data. `serve.js` allows any `https:` and `wss:` connection. It still refuses scripts, workers, and objects from other origins. The status page lists runtime off-chain URLs, and a site with any of those is not marked fully on-chain.

`sw.js` does not record a request whose URL is exactly one of the chain's site nodes. On X Layer those are `https://rpc.xlayer.tech` and `https://xlayerrpc.okx.com`. `https://xlayer.drpc.org` and `https://196.rpc.thirdweb.com` are left out because a URL there can carry an API key. On 6 Dec 2026 an OPTIONS preflight and a POST from `Origin: https://1-2-0.tapekit.org` to `https://rpc.xlayer.tech` returned `access-control-allow-origin: *`. The same OPTIONS check passed for `https://xlayerrpc.okx.com`.

`window.ethereum` is injected on the real gateway origin and is not a page `fetch`, so a wallet on X Layer is not blocked by the Service Worker. WebSocket and WebRTC do not pass through it.

For this app, read X Layer at `https://rpc.xlayer.tech` (or through the wallet) and do not load scripts from another host. A different HTTPS RPC will load if that server sends CORS headers, and the status page will list it.

## What the script does

```sh
npm run deweb -- app.html
```

Environment:

- `XLAYER_RPC_URL` (default `https://rpc.xlayer.tech`)
- `CEILING_PROCESSOR`, `CEILING_CIRCUIT_ID`
- `CEILING_DEPLOYER` (public holder address) or `CEILING_DEPLOYER_KEY` (runtime environment only; never a file, never printed)
- `CEILING_DEWEB_MONTHS` (default 120)
- `CEILING_PROCESSOR_INDEX` optional, checked against `cpuAt`
- `CEILING_DEWEB_DEPLOYMENT` (default `deployments/xlayer-mainnet.json`, written only after a mainnet send)
- `CEILING_DEWEB_STATE` (fork journal path, outside the repo)
- `CEILING_DEWEB_POLL_MS`

The report includes the SHA-256, the keccak256, the container, the name, both gateway URLs, the protocol fee, and a `confirm` hash of that intent. The hash covers the network mode (`fork`, `testnet`, or `mainnet`), the chain id, the RPC origin (scheme, host, and port), the file hashes, the holder, the container, the month count, and the live `FEE()` and `monthlyFee()`. A hash printed for one mode or RPC does not authorize a send on another. It does not cover gas, so a gas-price change does not require a new confirm. A fee change, a different RPC, or a different mode does. Query credentials on the RPC URL are not part of the hash.

Dry-run calls `staticCall` and `estimateGas` for every planned transaction against current state. Until `open` is mined, later calls revert; the send path simulates each one again immediately before sending it. A chunk that is already on chain with a matching prefix is not sent again. A mismatched prefix is replaced from `putFile`.

Sending:

```sh
# local fork only
CEILING_FORK_SEND=1 XLAYER_RPC_URL=http://127.0.0.1:18547 \
  npm run deweb -- app.html --send --confirm 0x...

# mainnet, Aditya runs this
CEILING_MAINNET_SEND=1 npm run deweb -- app.html --send --confirm 0x...
```

A fork send must be `http://127.0.0.1` and a pinned Anvil fork (`anvil_nodeInfo`). It must not also have `CEILING_MAINNET_SEND=1`. With no key, the fork impersonates `CEILING_DEPLOYER`. A mainnet send needs the key, an HTTPS RPC, `CEILING_MAINNET_SEND=1`, `--send`, and `--confirm` equal to the dry-run hash for that same mode and RPC. Any RPC that is not `http://127.0.0.1` must be `https`, including a dry-run. `localhost`, `0.0.0.0`, and `[::1]` are not treated as a fork. The default, with neither `--send` nor `--confirm`, is a dry-run and sends nothing even if `CEILING_MAINNET_SEND=1`. `--check` only polls the gateway.

On mainnet success the script merges `deweb` into `deployments/xlayer-mainnet.json` and leaves every other key. It will not write that file from a fork, and it will not overwrite a file whose `chainId` is not 196.

## Costs at block 77,800,850

Protocol fees, read from the contracts:

- Open the container once: **0.08 OKB**, plus gas. Already opened: nothing.
- Bind the name: **0 OKB** at this block, for any month count from 1 to 120, plus gas. `monthlyFee()` is owner-settable (`FeeChanged`). Read it again before sending; the confirm hash changes if it changes.

Gas, measured by sending on a local Anvil fork of that block and then pricing the gas units at the mainnet `eth_gasPrice` of 20,000,001 wei. Anvil's own `eth_gasPrice` was about 1.01 gwei because its suggested tip is 1 gwei; that figure is not X Layer's price. Each transaction is well under the 210,000,000 block gas limit.

| Call | Gas | OKB at 0.020000001 gwei |
|---|---:|---:|
| `open` | 167,256 | 0.000003345 |
| `putFile` of a new 24,000-byte chunk | 5,508,972 | 0.000110179 |
| `appendChunk` of a full 24,000-byte chunk | 5,366,471 | 0.000107329 |
| `appendChunk` of a 1-byte tail | 164,455 | 0.000003289 |
| `setFallback` | 114,238 | 0.000002285 |
| `bind` for 1 month at fee 0 | 184,770 | 0.000003695 |

A file of at most 24,000 bytes is one `putFile`. The 19,011-byte `app/index.html` on this branch is that shape; the CE-08 build is not in this branch, so its size is not measured. Using the full-chunk figure as the upper bound, the first publication is about **0.08012 OKB**: the 0.08 OKB open fee plus about 0.00012 OKB of gas. Each extra full chunk adds about 0.000107 OKB. A file at the 8,400,000-byte limit is 350 chunks, about 0.038 OKB of gas, so about **0.12 OKB** all in if the container is not already open and the name fee is still 0.

The effective price paid is about the base fee. ethers caps the max fee at twice the base fee plus the node's 1 wei tip, so a jump in the base fee can raise the OKB above the table without changing the protocol fee.

## Fork rehearsal

Anvil fork of `https://rpc.xlayer.tech` at block 77,800,850, chain ID 196, `127.0.0.1:18547`. The script impersonated the holder of processor index 1, circuit 1. No key was loaded and nothing was broadcast. The container address `accountOf` returned was `0x374fa57399f356030847Eb0c56851bE9a1194E5D`. It was not opened at that block. The fork then opened it, stored a 24,001-byte file (two chunks), set the fallback, and bound `1.2.1.tape` for one month. The script read the bytes back and the SHA-256 matched. A second dry-run of the same file reported `resumeAt: 2` and no transactions. A replacement 48,000-byte file then measured the full-chunk `putFile` and `appendChunk` gas above, and its read-back matched too.

## What only mainnet can prove

- The public gateway serves this file and a browser's `/.tape/status` shows it verified. The fork is invisible to tapekit.org.
- OKB actually leaves the operator wallet. The fork balance was set locally.
- `FEE()` and `monthlyFee()` at the moment of the real send. Both are live reads; the name fee was 0 at this block and is not a promise that it stays 0.
- Gas at the gas price in that block. The units above are from the fork; the OKB column applies them to this block's mainnet price.

## Unconfirmed

- The in-browser status table was not opened in a browser here. The page template and the live server-tier headers were. A non-browser GET of the self-verify status URL is the bootstrap, which was fetched.
- SPEC §7.8's "block fetch by default" and the deployed `serve.js` `connect-src https:` disagree. The deployed file matched TapeKit `main` on 6 Dec 2026. A later gateway deploy could change it.
- CORS for `xlayer.drpc.org` and `196.rpc.thirdweb.com` was not rechecked. TapeKit excludes them from site nodes.
- Whether `open` accepts a value above `FEE()` or only the exact fee. The script sends the exact `FEE()`, and that succeeded on the fork.
- The revert string when a circuit is listed for sale. The spec states the rule; the market contract source is not in TapeKit.
- Gas for `bind` with `months` other than 1. It is the same function and one expiry write. It was not sent separately.
- The CE-08 file's size, and therefore its exact gas. The per-chunk numbers bound it.
- `tapekit.org` on the Public Suffix List. The gateway README says a production gateway should submit it. Not checked.
- Writing `deployments/xlayer-mainnet.json` from a real mainnet send. The merge is unit-tested; the fork path does not write that file, and this ticket does not send on mainnet.

## Sources

- [tape:// specification v0.2](https://github.com/TapeOutProtocol/TapeKit/blob/main/SPEC.md) (BNB only): §3.4 activation, §5 SHA-256 and the 8,400,000-byte limit, §6 paths, §7.4 wallets, §7.5 and §7.8 network and the status page, Appendix B.
- [TapeKit README](https://github.com/TapeOutProtocol/TapeKit/blob/main/README.md): X Layer name `<#ID>.2.<processor>`, contract addresses, publish handbook, 24,000-byte chunks, status page, `x-tape-sha256`.
- [kernel/src/config.js](https://github.com/TapeOutProtocol/TapeKit/blob/main/kernel/src/config.js): X Layer area code 2, pinned implementations, site nodes, `LIMITS.maxFileBytes`.
- [kernel/src/name.js](https://github.com/TapeOutProtocol/TapeKit/blob/main/kernel/src/name.js): `1.2.344.tape` and host label `1-2-344`.
- [sw-gateway/serve.js](https://github.com/TapeOutProtocol/TapeKit/blob/main/sw-gateway/serve.js): CSP and `x-tape-sha256`. [sw.js](https://github.com/TapeOutProtocol/TapeKit/blob/main/sw-gateway/sw.js): status page and site-node exemption. [worker.js](https://github.com/TapeOutProtocol/TapeKit/blob/main/sw-gateway/worker.js): the `-open` host. [pages.js](https://github.com/TapeOutProtocol/TapeKit/blob/main/sw-gateway/pages.js): "verified against chain". [README](https://github.com/TapeOutProtocol/TapeKit/blob/main/sw-gateway/README.md).
- [Latch `scripts/publish-deweb.mjs`](https://github.com/sollid-web/latch/blob/main/scripts/publish-deweb.mjs): the X Layer call order this script follows. Not a spec.
- Live reads of `https://rpc.xlayer.tech` at block 77,800,850 on 6 Dec 2026: `FEE()`, `monthlyFee()`, `CHUNK_MAX()`, implementation slots, `cpuCount`, gas price, base fee, priority fee, block gas limit. Opener bytecode contains the `open` and `FEE` selectors. SiteRegistry and DomainBinding implementations contain the write selectors above.
- Live gateway fetches the same day: `https://6-2-272-open.tapekit.org/index.html`, both `/.tape/status` URLs, and `/sw.js` plus `/.tape/serve.js` compared with TapeKit `main`. CORS preflight against `https://rpc.xlayer.tech` and `https://xlayerrpc.okx.com`.
