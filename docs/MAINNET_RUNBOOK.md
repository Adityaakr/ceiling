# Ceiling mainnet runbook

Chain: X Layer, chain ID 196, RPC `https://rpc.xlayer.tech`. USDT0 `0x779Ded0c9e1022225f8E0630b35a9b54bE713736` (6 decimals). BEM `0x60e62efa9405d6873c5deabd4e6cc91c25363952` (8 decimals: 0.1 BEM is 10,000,000 base units, which matches the factory `deployFee`). TapeOut factory `0x1f09daefa827f02cbb40967cc91b259763760761`.

Every card below is a **decision for the operator**. Nothing runs without explicit approval. `tapeout:mainnet`, `scripts/deploy-mainnet.sh`, `scripts/verify-oklink.sh`, `ceiling prove/verify/register`, `preflight`, `insure`, `status`, and `e2e:fork` are all in this repo. Every state-changing command is dry-run by default. A fork send needs `CEILING_FORK_SEND=1`, a loopback `http://127.0.0.1` RPC (pinned Anvil fork), and (for `insure`) `--send --confirm <hash>`. A mainnet send needs all three of `--send`, `CEILING_MAINNET_SEND=1`, and `--confirm <hash from the dry run>`.

## Budget modes

Ceiling supports two mainnet budget modes via `--budget micro|standard` (or `CEILING_BUDGET`):

| Mode | Total budget | Deployer OKB | Deployer BEM | Owner USDT0 | Pool seed | Cover limit | Weekly premium | Vault deposit | Policy template |
|---|---|---|---|---|---|---|---|---|---|
| **`micro` ($20 max launch mode)** | **≤ $20 USD** | `~0.10 OKB` | `~0.15 BEM` | `$10.00` | `$7.00` | `$6.00` (`600` cents) | `$0.50` (`50` cents) | `$2.50` | `micro-demo` (`$3/day`, `$2` new-payee, `$2.50` hold) |
| **`standard`** | ~$260 USD | `~0.15 OKB` | `~0.20 BEM` | `$250.00` | `$200.00` | `$140.00` (`14000` cents) | `$1.09` (`109` cents) | `$20.00` | `api-buyer` (`$20/day`, `$5` new-payee, `$10` hold) |

`micro-demo` params (in `deployments/templates.json`, confirmed): `capTx=300`, `capTxNew=200`, `capDay=300`, `capDayNew=200`, `holdAbove=250`, `hourStart=0`, `hourEnd=24`. Risk flag A is true (`200 * 4 > 300`), risk flag B is false (`250 < 300`). For a `$6` (`600` cents) cover limit, the pricing chip quotes the `$0.50` (`50` cents) minimum (`85%` = `$0.425` to pool, `15%` = `$0.075` to treasury). A staged `$2.00` payment to an unapproved payee followed by a 2-of-2 flag and Trigger A `settle` returns **`$1.00`** (`$2.00` loss minus `$1.00` deductible) to the vault.

Keys are generated and held offline by the operator, entered only as env vars in the operator's own shell, never committed or shared. Scripts read public addresses from the environment or from `deployments/roles.json`. `CEILING_OWNER_KEY` is read only after the mainnet gates pass, and it is never printed or written to a state file.

Money: chip amounts, quotes, and cover limits are USDT cents. Contract balances are 6-decimal USDT0 base units. 1 cent = 10,000 base units. A `$0.50` premium is 50 cents and 500,000 base units; `$2.50` is 2,500,000 base units.

## Gate 0: before any mainnet card

- `npm run e2e:fork` passes end to end on a pinned loopback Anvil X Layer fork (`chainId 196`, block `77763195`): tape-out → `DeployMainnet.s.sol` (rehearsal) → `ceiling prove` P1–P7 with `VaultFactory.vaultCodehash()` → `ceiling register` → seed `$7` pool → create vault + fund `$2.50` → buy `$6` cover for `$0.50` → stage 3 payments (`$5,000` Held, `$2.20` Refused, `$2.00` Paid) → 2-of-2 flag → Trigger A `settle` returning `$1.00`.
- `npm ci && npm run typecheck && npm test` and `forge build --root contracts && forge test --root contracts --no-match-contract XLayerForkTest` green.
- Roles exist as public addresses with strict PR #4 separation: **deployer** (fresh; not owner, treasury, prover, flagger, admin, or reviewer), **owner**, **agent**, **prover**, **flagger** and **flagger2** (two distinct addresses; first flagger may be prover), **guardian**, **flagOwner**, **pricingAdmin** (three pairwise distinct admin addresses, none equal to deployer), **reviewerA**, **reviewerB**, **reviewerC** (three pairwise distinct addresses, none equal to deployer), and **treasury**.
- `npm run preflight -- --stage fund --budget micro` prints GO for the stage.

| Card | Decision | Spend (`micro` $20 mode) | Command | Verify | If it goes wrong |
|---|---|---|---|---|---|
| **M0** | Create the role wallets (including second flagger, 3 admins, 3 reviewers) | none | (operator, offline) | public addresses in `deployments/roles.json` (public only). `npm run preflight -- --stage roles --budget micro` is GO | nothing on chain yet |
| **M1** | Fund deployer and owner | `~0.10 OKB`, `~0.15 BEM`, `$10 USDT0` | (operator, OKX Wallet / DEX) | `npm run preflight -- --stage fund --budget micro` shows deployer OKB ≥ 0.1, deployer BEM ≥ 0.15, owner USDT0 ≥ 10 | stop; nothing spent beyond the swap |
| **M2–M4** | Create processor "Ceiling", mint NAND, tape out pricing, claims, and `micro-demo` policy chip | `0.10 BEM` deploy + `0.01 BEM` mint fee + `3 × 0.0013 OKB` + gas | Dry run: `npm run tapeout:mainnet -- --policy deployments/templates.json --name micro-demo` (or default 3 chips). Send: `CEILING_MAINNET_SEND=1 npm run tapeout:mainnet -- --send --confirm <planHash>` | `CPUCreated`, `isCPU(processor)` true, mint price 0, `circuitInfo` 22/16, 44/16, 54/2 (`nState` 0), **10,000 random on-chain `eval` matches per chip**. `npm run preflight -- --stage chips --budget micro` is GO | resumable via `CEILING_TAPEOUT_STATE`; name collision → set `CEILING_CPU_NAME` |
| **M5** | Deploy the 7 hardened contracts and verify on OKLink | gas only (~0.02 gwei) | Dry run: `scripts/deploy-mainnet.sh`. Send: `CEILING_MAINNET_SEND=1 scripts/deploy-mainnet.sh --send --confirm <hash>`. Verify: `scripts/verify-oklink.sh` | addresses + `VaultFactory.vaultCodehash()` recorded in `deployments/xlayer-mainnet.json`. `npm run preflight -- --stage deploy --budget micro` is GO | contracts are immutable: a bad deploy means redeploying and re-proving with the new `vaultCodehash` |
| **Gate G2** | Prove policy chip P1–P7 from chain bytes using deployed `VaultFactory.vaultCodehash()` | none (read-only) | `npm run ceiling -- prove <processor> <policyId> --vault-codehash <hash> --params <micro-demo-params.json> --out /tmp/ceiling-cert.json` | certificate JSON with chainId 196, P1–P7 all `proven`; `npm run ceiling -- verify /tmp/ceiling-cert.json --vault-codehash <hash>` prints `Verified P1–P7` | never register a certificate before M5 fixes `VaultFactory.vaultCodehash()` |
| **M6** | Register the certificate on-chain | gas + optional OKB bond (`CEILING_CERT_BOND`, default 0) | Dry run: `npm run ceiling -- register --cert /tmp/ceiling-cert.json --registry <addr>`. Send: `CEILING_MAINNET_SEND=1 npm run ceiling -- register --cert /tmp/ceiling-cert.json --registry <addr> --broadcast --send --confirm <certId>` | `Registered` event; `CertificateRegistry.isValid(certId)` true | if wrong, anyone can `challenge`; re-register a corrected certificate |
| **M7** | Seed the pool | `$7 USDT0` (`micro`) or `$200 USDT0` (`standard`) | Dry run: `npm run insure -- --budget micro --seed-pool 7`. Send: `CEILING_MAINNET_SEND=1 CEILING_INSURE_STATE=/tmp/ceiling-insure.json npm run insure -- --budget micro --seed-pool 7 --send --confirm <hash>` | `npm run status` shows `totalAssetsUsdt` `"7"`. `npm run preflight -- --stage pool --budget micro` is GO | LP can withdraw free capital any time |
| **M8** | Insure the first agent: create vault, fund `$2.50`, buy `$6` cover (`$0.50` premium) | `$3.00 USDT0` (`$2.50` vault + `$0.50` premium) | Dry run: `npm run insure -- --budget micro --certificate <id> --limit 600 --fund 2.5`. Send with `CEILING_MAINNET_SEND=1 --send --confirm <hash>` | `npm run status` shows policy, `remainingCents` `"600"`, `lockedUsdt` `"6"`, vault balance `"2.5"` | policy lapses after 7 days; owner can `withdraw` vault funds |
| **M9** | Staged demo on own agent: `$5,000` Held, `$2.20` Refused, `$2.00` Paid → 2-of-2 flag → Trigger A `settle` | `$2.00` paid out, `$1.00` returned to vault | Agent calls `vault.pay(...)`, both flaggers call `flags.flag(...)` strictly after payment timestamp, anyone calls `claims.settle(claimId)` | vault receives `+$1.00` (`claimsPaidUsdt` `"1"`, `remainingCents` `"500"`). `npm run status` confirms solvency | label as staged against own agent; Trigger B requires 72h refund + review window |

## Commands

Dry-run ($20 micro-budget mode), from the repo root. A fork URL must be `http://127.0.0.1:<port>` and must be a pinned Anvil fork of chain 196.

```sh
npm run preflight -- --stage all --budget micro
npm run preflight -- --stage fund --budget micro --roles deployments/roles.json
npm run insure -- --budget micro --seed-pool 7
npm run insure -- --budget micro --certificate <bytes32> --limit 600 --fund 2.5
npm run status
```

`insure` prints the quote, the 85/15 split, the USDT0 the owner must hold, and `confirm <hash>`. It calls PR #4's slippage-protected `CoverDesk.buy(vault, certId, limit, maxPremium)`. It sends nothing unless `--send` is present together with the matching env gate and that hash. Set `CEILING_INSURE_STATE` to an absolute path **outside** the repo before a send.

Fork send, after the dry run, on the loopback fork:

```sh
CEILING_FORK_SEND=1 CEILING_INSURE_STATE=/tmp/ceiling-insure.json \
  npm run insure -- --budget micro --certificate <bytes32> --limit 600 --fund 2.5 --send --confirm <hash>
```

Mainnet send, only after the fork rehearsal passes:

```sh
CEILING_MAINNET_SEND=1 CEILING_INSURE_STATE=/tmp/ceiling-insure.json \
  npm run insure -- --budget micro --certificate <bytes32> --limit 600 --fund 2.5 --send --confirm <hash>
```

Do not set both `CEILING_MAINNET_SEND` and `CEILING_FORK_SEND`. Do not point a mainnet send at a record with `"fork": true`.

## What the scripts check

`preflight` is read-only. The table is GO, NO-GO, or SKIP. The process exits 1 when any gating row is NO-GO.

- Chain ID 196, the node is not syncing, and the latest block is within 180 seconds (a pinned Anvil fork is healthy even with an older block timestamp).
- USDT0 is 6 decimals. BEM decimals are read from the token (8 on mainnet).
- Roles are distinct public addresses (`deployer`, `owner`, `agent`, `prover`, `flagger`, `flagger2`, `reviewerA`, `reviewerB`, `reviewerC`, `treasury`, plus `guardian`, `flagOwner`, `pricingAdmin` for `deploy-mainnet.sh`).
- Funding thresholds match `--budget`:
  - `micro`: deployer OKB ≥ `0.1`, deployer BEM ≥ `0.15`, owner USDT0 ≥ `10`, pool seed ≥ `7`.
  - `standard`: deployer OKB ≥ `0.15`, deployer BEM ≥ `0.2`, owner USDT0 ≥ `250`, pool seed ≥ `200`.
- Processor `isCPU`, and pricing / claims / policy `circuitInfo` are 22→16, 44→16, and 54→2, with `nState` 0 and a non-zero gate count.
- `deployments/xlayer-mainnet.json` matches on-chain wiring (`factory`, `pool`, `registry`, `cover`, `claims`, `flags`, token, chip ids, `vaultCodehash == VaultFactory.vaultCodehash()`, `pool.guardian()`, `cover.admin()`, `flags.owner()`, both flaggers, and all three reviewers).
- Pool solvency: `locked <= totalAssets` and free capital ≥ cover limit.

## Files the operator writes

`deployments/roles.json`, public addresses only, not committed:

```json
{
  "deployer": "0x...",
  "owner": "0x...",
  "agent": "0x...",
  "prover": "0x...",
  "flagger": "0x...",
  "flagger2": "0x...",
  "reviewerA": "0x...",
  "reviewerB": "0x...",
  "reviewerC": "0x...",
  "treasury": "0x..."
}
```

For `scripts/deploy-mainnet.sh`, also export the three distinct admin addresses `CEILING_GUARDIAN`, `CEILING_FLAG_OWNER`, and `CEILING_PRICING_ADMIN`.

## Never run

Do not use the deployer key as a vault owner, admin, or reviewer. Do not put a key in a shell history file or a repo. Do not run any `--send` without the dry run's `--confirm` hash. Do not set `CEILING_MAINNET_SEND` and `CEILING_FORK_SEND` together.
