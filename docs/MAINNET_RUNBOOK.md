# Ceiling mainnet runbook

Chain: X Layer, chain ID 196, RPC `https://rpc.xlayer.tech`. USDT0 `0x779Ded0c9e1022225f8E0630b35a9b54bE713736` (6 decimals). BEM `0x60e62efa9405d6873c5deabd4e6cc91c25363952` (8 decimals: 0.1 BEM is 10,000,000 base units, which matches the factory `deployFee`). TapeOut factory `0x1f09daefa827f02cbb40967cc91b259763760761`.

Every card below is a **decision for Aditya**. Nothing runs without his explicit yes. `preflight`, `insure`, and `status` are in this repo. `npm run tapeout:mainnet` is the CE-05 tape-out runner. The mainnet deploy writer, OKLink verify, DeWEB publish, and the staged-attack script are still the other tickets. Every command is dry-run by default. A fork send needs `--send`, `CEILING_FORK_SEND=1`, a loopback `http://127.0.0.1` RPC, and `--confirm <hash from the dry run>`. A mainnet send needs `--send`, `CEILING_MAINNET_SEND=1`, and `--confirm <hash from the dry run>`.

Rules (spec): rehearse on the fork first; simulate every transaction; save progress so scripts resume; keep caps small (~$100/day per agent, ~$200 cover per policy, pool seed 200 USDT0). Keys are generated and held by Aditya, entered only as env vars in his own shell, never shared with any agent. Scripts read public addresses from the environment or from `deployments/roles.json`. `CEILING_OWNER_KEY` is read only after the mainnet gates pass, and it is never printed or written to a state file.

Money: chip amounts, quotes, and cover limits are USDT cents. Contract balances are 6-decimal USDT0 base units. 1 cent = 10,000 base units. A $1.09 premium is 109 cents and 1,090,000 base units.

## Gate 0: before any mainnet card

- CE-04 fork rehearsal passes end to end (tape-out → deploy → prove → register → insure → hold + pay → flag → settle).
- `npm ci && npm run typecheck && npm test` and `forge test --root contracts` green on `main`.
- Roles exist as public addresses: **deployer** (fresh; not a vault owner), **owner**, **agent**, **prover**, **flagger** and **flagger2** (two different addresses; the first flagger may be the prover), **reviewer A**, **reviewer B**, **reviewer C** (three different addresses), and **treasury**. Preflight reads `CEILING_FLAGGER_2`, `CEILING_REVIEWER_A`, `CEILING_REVIEWER_B`, and `CEILING_REVIEWER_C`. It never reads the matching `_KEY` variables.
- `npm run preflight -- --stage fund` prints GO for the stage.

| Card | Decision | Spend | Command | Verify | If it goes wrong |
|---|---|---|---|---|---|
| **M0** | Create the role wallets, including a second flagger and three reviewers | none | (Aditya, offline) | public addresses recorded in `deployments/roles.json` (public only). `npm run preflight -- --stage roles` is GO | nothing on chain yet |
| **M1** | Fund the deployer and buy BEM | ~0.15 OKB, ~0.2 BEM (+ ~250 USDT0 to the owner later) | (Aditya, OKX Wallet / DEX; BEM route: ask the event Telegram) | `npm run preflight -- --stage fund` shows deployer OKB ≥ 0.15, deployer BEM ≥ 0.2, owner USDT0 ≥ 250 | stop; nothing spent beyond the swap |
| **M2** | Create the processor "Ceiling" | 0.1 BEM deploy, then the mint and tape-out fees in M3 and M4 | `npm run tapeout:mainnet` (dry run prints `planHash`). Send: `CEILING_MAINNET_SEND=1 npm run tapeout:mainnet -- --send --confirm <planHash>` | `CPUCreated` event, `isCPU(processor)` true, mint price 0. `npm run preflight -- --stage chips` is GO | a revert before mint costs gas only; name collision → pick another name (`CEILING_CPU_NAME`) |
| **M3** | Mint NAND for the 3 chips (370+383+539 = 1,292) | 0.01 BEM per mint call (spec), mint price 0 | same run as M2 | transistor balance ≥ 1,292 | resumable |
| **M4** | Tape out pricing, claims, demo policy chip | 3 × 0.0013 OKB + gas | same run | `circuitInfo` matches 22/16, 44/16, and 54/2, all with `nState` 0; **on-chain `eval` equals the simulator on 10,000 random inputs per chip** (script's gate) | resumable; a chip is immutable once taped out |
| **Gate G2** | spec Phase 1 gate | – | `npm run ceiling -- prove <processor> <policyId> --vault-codehash <hash>` | certificate JSON with chainId 196, P1–P6 proven from chain bytes. The `<hash>` is `VaultFactory.vaultCodehash()` **after M5**, not a hash copied from `main` | chip proofs can be rehearsed earlier; do not register the certificate until the deployed factory's code hash is in it |
| **M5** | Deploy the 7 contracts and verify on OKLink | gas only (0.02 gwei) | `scripts/deploy-mainnet.sh` (dry run) then `--send --confirm <hash>`; `scripts/verify-oklink.sh`. Both are CE-06 and are not on this branch. Deploy needs the public `CEILING_FLAGGER_2` and `CEILING_REVIEWER_A` / `B` / `C` addresses | addresses in `deployments/xlayer-mainnet.json`; read `VaultFactory.vaultCodehash()` from **this** factory and store that value; `CoverDesk.factory()` matches. `npm run preflight -- --stage deploy` is GO | contracts are immutable: a bad deploy means redeploy a new set (new code hash, new certificate); only deploy after the Mon 07:00 IST contracts freeze |
| **M6** | Publish the certificate on-chain | gas + optional OKB bond (`CEILING_CERT_BOND`, default 0) | `npm run ceiling -- register <cert.json> --registry <addr>` (CE-02) | `Registered` event; `CertificateRegistry.isValid(certId)` true | if wrong, anyone can `challenge`; re-register a corrected certificate |
| **M7** | Seed the pool | 200 USDT0 (spec; can be lost) | `npm run insure -- --seed-pool 200` (dry run). Fork: `CEILING_FORK_SEND=1 npm run insure -- --seed-pool 200 --send --confirm <hash>`. Mainnet uses `CEILING_MAINNET_SEND=1` instead of the fork gate | `npm run status` shows `totalAssetsUsdt` 200. `npm run preflight -- --stage pool` is GO | LP can withdraw free capital any time |
| **M8** | Insure the first agent: create vault, fund ~20 USDT0, buy cover (e.g. $140 limit, $1.09 premium) | ~21 USDT0 | `npm run insure -- --certificate <id> --limit 14000 --fund 20` (dry run prints the quote and a confirm hash). Then the same command with `--send --confirm <hash>` and exactly one of the fork or mainnet gates | `npm run status` shows the policy, `remainingCents` 14000, and `lockedUsdt` 140. **One large payment is held and one small payment passes** (the rehearsal script, not `insure`) | policy lapses after 7 days; owner can `withdraw` the vault funds |
| **M9** | Staged attack on own agent and the real claim. Use **trigger A** | ~$5 to a staged payee, ~$4 returned | `agent/demo/attack.ts --mainnet --send --confirm …` (amount capped at $10). Both flaggers confirm with source 3 | transcript with tx hashes; vault +$4; `claimsPaid()` rises. `npm run status` shows the payment and the lower remaining cover | label as staged against own agent; flagger keys are ours (disclosed). Trigger B cannot finish before the deadline |
| **M10** | Open the container, publish the app to DeWEB, bind a `.tape` name | 0.08 OKB + gas (spec) | `scripts/deweb-publish.ts` (CE-09) | gateway status page shows a SHA-256 match for the file | the file is content-addressed; republish a corrected build |
| **M11** (stretch) | x402 endpoint: OKX API key, hosting, first paid cover | key, host, cents of USDT0 | CE-14 | 402 → paid retry → policy | cut at Mon 14:00 |
| **M12** | Outside agents | whatever cover Aditya chooses to subsidise | outreach (X Growth / Telegram) | ≥3 certificates for outside chips; cover bought by ≥3 outside owners if possible | fallback: certificates only |

One `npm run tapeout:mainnet` dry run plans M2 through M4 together: **0.1 BEM** to deploy the processor, **1,292 NAND** (370 + 383 + 539), **0.01 BEM** to mint them, and **3 × 0.0013 OKB** to tape out the three chips. The dry run prints `planHash`. The send is `CEILING_MAINNET_SEND=1` plus `--send --confirm <planHash>`.

After M5, copy `vaultCodehash` from `VaultFactory.vaultCodehash()` on the factory that was just deployed. The clone hash depends on that implementation address. A hash from `main`, or from an earlier deploy, is stale and will not match the certificate.

A pricing-chip change is `proposePricingChip`, then `activatePricingChip` after **48 hours**. New quotes use the new chip. Policies already bought keep their limit. A flagger change is `proposeFlagger`, then `executeFlagger` after **48 hours**. `flaggedAt` stays zero until two listed flaggers have confirmed.

The demo claim is trigger A. Trigger B cannot complete before the deadline: filing is within 24 hours, the refund window is 72 hours, and review is the 72 hours after that. Use the fork, where time can move, if trigger B needs to be shown.

## Commands that exist now

Dry-run, from the repo root. A fork URL must be `http://127.0.0.1:<port>` (not `localhost`) and must be a pinned Anvil fork of chain 196.

```sh
npm run preflight -- --stage all
npm run preflight -- --stage fund --roles deployments/roles.json
npm run insure -- --seed-pool 200
npm run insure -- --certificate <bytes32> --limit 14000 --fund 20
npm run status
```

`insure` prints the quote, the 85/15 split, the USDT0 the owner must hold, and `confirm <hash>`. It sends nothing unless `--send` is present together with the matching env gate and that hash. The hash is the keccak256 of the canonical plan, so a changed limit, premium, certificate, vault, or amount will not match. Set `CEILING_INSURE_STATE` to an absolute path **outside** the repo before a send. The file records the plan hash, vault, policy id, and transaction hashes so a rerun skips finished steps and does not ask the owner to hold USDT0 for those steps again. It never contains a key.

Fork send, after the dry run, still on the loopback fork:

```sh
CEILING_FORK_SEND=1 CEILING_INSURE_STATE=/tmp/ceiling-insure.json \
  npm run insure -- --certificate <bytes32> --send --confirm <hash>
```

Mainnet send, only after that fork run, and only by Aditya:

```sh
CEILING_MAINNET_SEND=1 CEILING_INSURE_STATE=/tmp/ceiling-insure.json \
  npm run insure -- --certificate <bytes32> --send --confirm <hash>
```

Do not set both env gates. Do not point a mainnet send at a record with `"fork": true`.

## What the scripts check

`preflight` is read-only. The table is GO, NO-GO, or SKIP. The process exits 1 when any gating row is NO-GO.

- Chain ID 196, the node is not syncing, and the latest block is within 180 seconds. A pinned Anvil fork is healthy even when its block time is older than the wall clock.
- USDT0 is the 6-decimal token above. BEM decimals are read from the token (8 on mainnet) and 0.2 BEM uses that scale.
- Deployer, owner, agent, prover, and treasury are distinct. The deployer is not the owner. The first flagger may be the prover. `CEILING_FLAGGER_2` is a second public address, different from the first flagger. `CEILING_REVIEWER_A`, `CEILING_REVIEWER_B`, and `CEILING_REVIEWER_C` are three different public addresses. Preflight does not read `CEILING_FLAGGER_2_KEY` or `CEILING_REVIEWER_*_KEY`.
- Deployer OKB ≥ 0.15, deployer BEM ≥ 0.2, owner USDT0 ≥ 250. Every role's OKB, BEM, and USDT0 is printed under the table.
- Processor `isCPU`, and pricing / claims / policy `circuitInfo` are 22→16, 44→16, and 54→2, with `nState` 0 and a non-zero gate count.
- `deployments/xlayer-mainnet.json` matches the deployment schema once the contracts are deployed: required addresses, wiring (`factory`, `pool`, `registry`, token, desks, chip ids, treasury, prover, flagger), and code at each address. `vaultCodehash` must equal `VaultFactory.vaultCodehash()` on that factory. A tape-out record that only has `processor` and `circuits` is accepted for the chip checks. When the claims desk exposes them, the two flaggers and the three reviewers are checked on chain.
- Pool `locked <= totalAssets`. `--stage pool` also requires at least 200 USDT0 of assets. `--stage insure` checks free capital against the cover limit.

Chip ids are taken from `circuits` or the chip fields in the deployment record (the tape-out runner writes `circuits`), else `CEILING_TAPEOUT_STATE` (`processor` and `ids.pricing|claims|policy`), else `CEILING_PROCESSOR` and `CEILING_PRICING_CHIP` / `CEILING_CLAIMS_CHIP` / `CEILING_POLICY_CHIP`.

`insure` creates the vault with `VaultFactory.create(owner, agent, processor, circuitId)`, transfers the fund amount, approves the premium, and calls `CoverDesk.buy`. `--seed-pool 200` deposits 200 USDT0 first. The on-chain `quote` must equal `max(50, (L >> 7) + (A + B) * (L >> 8))` cents. The certificate's vault code hash must equal `VaultFactory.vaultCodehash()` on the deployed factory. A second run does not buy again when that vault, certificate, and limit already match a policy.

`status` prints JSON (`ceiling-status/1`) for the README and the video: `totalAssets`, `locked`, free capital, `premiumsEarned`, `claimsPaid`, each policy's remaining cents, vault `spent` / `spentNew` in cents, and payment history. Base-unit fields are named `*Base`. Cent fields are named `*Cents`.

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

`deployments/xlayer-mainnet.json` is the deployment record. Required fields: `chainId` (196), `token`, `processor`, `factory`, `registry`, `cover`, `claims`, `pool`. Optional: `fork`, `readRpc`, `flags`, `treasury`, `prover`, `flagger`, `pricingChip`, `claimsChip`, `policyChip`, `vaultCodehash`. No private keys, mnemonics, or signed transactions. The deployment writer fills this file. `status` and `insure` refuse to guess addresses when it is missing.

Environment variables already used by the CLI and the fork scripts (`XLAYER_RPC_URL`, `CEILING_FORK_SEND`, the public role addresses, `CEILING_OWNER_KEY`, `CEILING_TAPEOUT_STATE`, the chip ids) keep those names. Deploy and rehearse also need the public addresses `CEILING_FLAGGER_2`, `CEILING_REVIEWER_A`, `CEILING_REVIEWER_B`, and `CEILING_REVIEWER_C`. This runbook also reads `CEILING_MAINNET_SEND` and `CEILING_INSURE_STATE`. Add the new names to `.env.example` when that file is on `main`, still with empty values. `.env*` stays git-ignored.

## Not in this checkout yet

These cards stay in the runbook so the order is one document. Their commands are not implemented on this branch:

- **CE-04.** The fork rehearsal that deploys, proves, registers, and runs the held payment, the small payment, both flaggers, and the trigger A claim. Show trigger B on that fork if the clock has to move through the 72-hour refund window and the 72-hour review. `npm run tapeout` remains the loopback chip rehearsal.
- **CE-05.** `npm run tapeout:mainnet` (PR #12). This runbook names that command and its plan. The script is not in this branch.
- **CE-06.** `scripts/deploy-mainnet.sh` and the writer for `deployments/xlayer-mainnet.json`. Until that file exists, `insure` and `status` exit with the missing-file message and send nothing. `preflight` still runs.
- **M6, M9, M10, M11.** Certificate registration, the staged attack, DeWEB publish, and x402 are other tickets. `status` will show their payments and claims once those transactions exist.

## Never run

Do not use the deployer key as a vault owner. Do not put a key in a shell history file or a repo. Do not run any `--send` without the dry run's `--confirm` hash. Do not set `CEILING_MAINNET_SEND` and `CEILING_FORK_SEND` together. Do not add new mainnet sends after Mon 23:30 IST except to repair a broken submission link.

## Decisions to take up front

1. Approve the remaining scope cuts (REF cells, TapeCode, tape-out service). Trigger B and the 48-hour pricing and flagger timelocks are in the contracts branch; the demo still uses trigger A.
2. Approve or drop CE-16 (2-of-N flag desk) and CE-12 (browser prover).
3. Pick the three template policies' exact limits for the extra chips (each extra chip burns ~540 NAND).
4. Decide the certificate bond (default 0).
5. Decide the x402 design (operator-fronted, recommended) and provide host + OKX key, or cut x402.
