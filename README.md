# Ceiling

Discretionary cover for AI agents, priced from a proof of the most the agent can spend. This is cover, not a regulated insurance contract. Insurance names the category other carriers are leaving.

Built for X Layer TapeOut Accelerate. The deadline is 7 December 2026, 23:59 UTC. The product spec is [docs/PLAN.md](docs/PLAN.md). Chip pinouts are [docs/INTERFACES.md](docs/INTERFACES.md).

Chip amounts are USDT cents. Contract token amounts are 6-decimal base units. 1 cent is 10,000 base units (`Stablecoin.CENT` in `contracts/src/TapeOut.sol`).

The status table is the claim about this branch. When a pull request merges, edit that row and keep the file path. If the path does not do the thing, the row is wrong. The plan describes the full product. Where this tree does not implement a row yet, the row says so.

## Status on main

| Piece | Status | Where |
| --- | --- | --- |
| Policy, pricing, and claims compilers | On main | `chips/index.ts` |
| NAND-only netlists. A non-NAND record fails decode | On main | `chips/netlist.ts` |
| P1–P6 prover and CLI `prove` / `verify` | On main. No DRAT output | `prover/proof.ts`, `prover/cli.ts` |
| Certificate reads the beacon implementation into the JSON | On main. The registry does not store it | `prover/chain.ts`, `prover/certificate.ts` |
| Vault pay, hold, refuse, owner release, withdraw, allowlist, agent key | On main | `contracts/src/CeilingVault.sol` |
| Clone factory and `vaultCodehash()` | On main | `contracts/src/VaultFactory.sol` |
| Register and `challenge` | On main. `withdrawReward(address)` sends the OKB bond to the address passed in | `contracts/src/CertificateRegistry.sol` |
| Quote, 7-day buy, 15% to the treasury, expire | On main. `pricingChip` is immutable | `contracts/src/CoverDesk.sol` |
| Fully reserved pool | On main. `payClaim` has no daily stop and no guardian | `contracts/src/CoverPool.sol` |
| Trigger A claims only (`trigger == 0`) | On main. No `review` | `contracts/src/ClaimsDesk.sol` |
| Any one listed flagger can flag, any non-zero source | On main. Deploy passes one flagger | `contracts/src/FlagRegistry.sol`, `contracts/script/Deploy.s.sol` |
| Single-file app: vault, quote, buy, certificate read, deposit, file trigger 0, settle | On main. No in-browser proof, no tape-out button, no x402 | `app/index.html`, `app/build.mjs` |
| Fork tape-out rehearsal | On main. Not a service that charges an owner | `chips/tapeout.ts` |
| Fork deploy and the $5.01 / $5 / flag / settle rehearsal | On main. Local Anvil only | `contracts/script/local-fork.sh`, `contracts/script/Rehearse.s.sol` |
| REF cell library | Planned | `chips/netlist.ts` accepts NAND records only |
| TAP-12 hub records | Planned. Not in this tree | No hub client |
| TapeCode site | Planned | No site generator |
| Flat-fee tape-out service | Planned as an operator wallet in `api/`, not a contract. `api/` is not in this tree | `chips/tapeout.ts` is the fork rehearsal |
| x402, SDK, MCP, Onchain OS skill | Planned | No `api/` or `agent/` directory |
| DeWEB publish and a `.tape` name | Not deployed. The app is one HTML file | `app/build.mjs` |
| Mainnet processor, circuit ids, and contract addresses | Not deployed | `deployments/xlayer-mainnet.example.json` |

## Open pull request #4

[Pull request #4](https://github.com/Adityaakr/ceiling/pull/4) (`cursor/contracts-hardening-670c`) is not merged. Nothing in that list is on main. When it merges, move these rows into the status table and delete this section.

| Piece | On that branch | Where |
| --- | --- | --- |
| Trigger B | Fork-demonstrated, not a finished mainnet payout. File within 24 hours, payee not allowlisted, two of three reviewers during the 72 hours after the 72-hour refund window. They cannot set an amount. The claims chip pays half the loss minus $1 (100 cents). Foundry unit tests warp the clock. The X Layer fork test on that branch still settles trigger A. A live trigger B payout cannot finish before the 7 December 2026 deadline, because review cannot open until 72 hours after the payment | `contracts/src/ClaimsDesk.sol` `file`, `review`, `FILING_WINDOW`, `REFUND_WINDOW`, `REVIEW_WINDOW` |
| Optional `sealedRef` | Stored and emitted. Zero means no sealed record. The three-argument `file` still passes zero. This is not a TAP-12 hub record | `ClaimsDesk.file(uint256,uint256,uint8,bytes32)` |
| 48-hour pricing timelock | Admin proposes a chip. Anyone activates it after 48 hours. New quotes use it. Policies already bought keep their limit | `CoverDesk.proposePricingChip`, `activatePricingChip` |
| 2-of-N flag desk | Two confirmations. Sources are 1 GoPlus, 2 OKX Onchain OS, and 3 flag desk. `flaggedAt` stays zero until the second confirmation, then returns the first confirmation time. Flagger changes wait 48 hours | `FlagRegistry.sol` `SOURCE_GOPLUS`, `SOURCE_OKX`, `SOURCE_DESK`, `CONFIRMATIONS` |
| Daily payout breaker | After today's payouts reach one seventh of the assets held at the day's first payout, later `payClaim` calls revert until the next UTC day. The payout that crosses the share is paid in full | `CoverPool.payClaim`, `DAILY_PAYOUT_DIVISOR` |
| Pause-only guardian | `pausePayouts()` once. There is no unpause. The guardian cannot withdraw or move the daily window | `CoverPool.pausePayouts` |
| Low-s signatures and pull rewards | `v` must be 27 or 28 and `s` must be low. `withdrawReward()` pays the caller and takes no recipient | `CertificateRegistry.sol` |
| Deploy actors | `CEILING_FLAGGER_2`, `CEILING_REVIEWER_A`, `CEILING_REVIEWER_B`, `CEILING_REVIEWER_C`. `CEILING_GUARDIAN` defaults to the deployer | `contracts/script/Deploy.s.sol` on that branch |

Trigger B is the claim that cannot be waited out on mainnet before the deadline. Show it as a time-warped Foundry trace, or do not show a payout. Do not call the X Layer fork test's $4 settlement a trigger B claim. That test files trigger 0 after two source-2 confirmations.

That branch also changes the vault bytecode. After it deploys, read `VaultFactory.vaultCodehash()` again. The implementation runtime hash is not the clone hash the certificate pins. The app's `Filed` event topic gains `sealedRef`, so rebuild the HTML from `app/build.mjs` on that branch before trusting claim ids from logs.

There is still no tape-out contract on that branch. Tape-out stays an operator wallet in `api/`.

## Known limits

- **Owner powers sit outside cover.** On main the owner can `withdraw`, `release` a held payment, `setAgent`, and `setAllowed` (`contracts/src/CeilingVault.sol`). Claims require `Outcome.Paid`. An owner-released payment and an owner withdrawal are not covered losses.
- **Beacon trust.** The beacon is not renounced by anything in this repo. `prover/chain.ts` copies the implementation address into the certificate JSON. `CertificateRegistry` does not store that address and does not pause new cover if it changes. `contracts/README.md` says to assess beacon control before a live launch. An upstream TAP note that the beacon is already renounced is not a check this repo performs.
- **The payout breaker resets daily.** It is not in `contracts/src/CoverPool.sol` on main, so nothing stops a run of claims today except the pool balance and each policy's remaining cover. On pull request #4 the breaker pauses later payouts after today's claims reach one seventh of that day's baseline, then the window resets at the next UTC day. One payout may cross the share. The guardian pause on that branch is separate and does not resume. A drain spread across days is not stopped by the daily breaker. The same review found that this baseline can be moved (L-04, below).

## Accepted v1 limitations

Engineering accepted these from the second security review. The full note is [docs/AUDIT-REPORT.md](docs/AUDIT-REPORT.md). The review read pull request #4 at `4cfb721`. These items stay in v1. They are not described as fixed.

| ID | Limitation | Where it lives |
| --- | --- | --- |
| M-02 | Cover front-running can lock free pool capital. `buy` locks the cover limit for the 7-day term plus the 7-day claim window, and anyone can buy for a vault on a certified chip | On main: `contracts/src/CoverDesk.sol` `buy`, `expire`. Same shape on pull request #4 |
| M-03 | LP pricing ignores unearned premium and pending claims. Impact is low, since Aditya is the sole 200 USDT0 LP. There is no mainnet pool yet; 200 USDT0 is the launch seed in the plan and in `contracts/script/Rehearse.s.sol` | On main: `contracts/src/CoverPool.sol` `deposit`, `withdraw` |
| L-01 | The term cap is enforced at settle and settle is open to anyone, so a third party picks which 7 claims use it up | Pull request #4 only. Not on main. `ClaimsDesk` settle and `MAX_CLAIMS_PER_TERM` |
| L-02 | The term cap is per policy, so it is bypassed with more policies or vaults. It bounds a count, not exposure | Pull request #4 only. Not on main |
| L-04 | The breaker baseline can be manipulated. It is whatever `totalAssets` is at the day's first payout | Pull request #4 only. Not on main. `CoverPool.payClaim` |
| L-08 | Trigger lock-in. The trigger chosen at filing is final for that policy and payment, so a B claim cannot become A when the payee is flagged later | Pull request #4 only. Not on main. `ClaimsDesk.filed` |
| Flag threshold | The flagger threshold is fixed at 2, whatever the size of the flagger set. Removals can drop the set below 2, after which no flag is possible | Pull request #4 `FlagRegistry.CONFIRMATIONS`. On main one listed flagger is enough |
| `sealedRef` | Event-only in the sense that it does not change eligibility or the payout. The claim stores the caller-chosen `bytes32` and the `Filed` event emits it. Nothing checks it against TAP-12. `filedAt` is the filing time | Pull request #4 `ClaimsDesk.file`. Not on main |

Fixes landing on pull request #4, and not on main: H-01 (trigger A pays only when the flag comes after the payment, and allowlisted payees are excluded), M-01, M-04, M-05, M-06, L-03, L-06, L-07 (`buy` takes `maxPremium`), and possibly L-05. Those were still open at the reviewed commit `4cfb721`. Do not treat them as merged until the status table says so.

## Staged and real

Real in this tree: the compilers, the prover, the contracts, the unit tests, the single-file app, and the fork rehearsal scripts.

Not real yet: a mainnet deployment, a live DeWEB site, a paid mainnet claim, outside agents, x402, and a browser re-check.

The demo attack is staged against our own agent. Label it staged on screen.

On the demo policy (`chips/index.ts` `demoPolicy`, and the same limits in `contracts/script/Rehearse.s.sol`: `holdAbove` is 1,000 cents) a $5,000 payment is 500,000 cents, which is 5,000,000,000 base units. The chip saturates the amount at 65,535 cents. That is above `holdAbove`, so `policySpec` returns hold and the vault stores `Outcome.Held` (enum 2). No USDT0 moves. The caption is Held, not Refused.

A different call is Refused: 5,010,000 base units is 501 cents, under the $10 hold and over the $5 new-payee cap. `Rehearse.s.sol` requires that outcome. Do not use that transaction as the $5,000 shot.

The $5 payment is 5,000,000 base units (500 cents). It is `Outcome.Paid`. The rehearsal then flags the payee and settles 4,000,000 base units ($4) back to the vault. That path is trigger A. On main one flagger is enough and the source in the rehearsal is 3.

## Built during the event

This repository was started for the hackathon. The chips, prover, contracts, app, and this submission pack were written for it. Mainnet tape-out, a published site, and a claim that waited out real time on mainnet were not. Trigger B cannot complete on mainnet before the deadline even after pull request #4 merges, because the refund window is 72 hours.

## Addresses and the submission draft

There is no `deployments/xlayer-mainnet.json`. [deployments/xlayer-mainnet.example.json](deployments/xlayer-mainnet.example.json) holds the shape and clear `0x...` placeholders. X Layer USDT0 in that file is the known token `0x779Ded0c9e1022225f8E0630b35a9b54bE713736`, not a Ceiling deployment.

[deployments/xlayer-fork.example.json](deployments/xlayer-fork.example.json) is a hand-written fixture with the same keys. Its addresses were not read from Anvil. It is shaped so `node app/build.mjs` can read the address fields. Do not paste those addresses into the form as mainnet.

`scripts/fill-submission.ts` writes `docs/SUBMISSION.md`. It exits non-zero, and does not write the file, if any `0x...` placeholder remains or if `status` is still `placeholder`.

```sh
npm run submission -- deployments/xlayer-fork.example.json
npm run submission -- deployments/xlayer-mainnet.example.json
```

The second command is supposed to fail until the mainnet file is filled and `status` is `recorded`.

On main, `contracts/script/Deploy.s.sol` reads one `CEILING_FLAGGER`. The extra flagger and the three reviewers are only on the unmerged deploy script in pull request #4.

## Chips and certificates

The compiler and simulator in `chips/index.ts` use TypeScript and typed arrays, with no Node dependencies.

```sh
npm ci
npm run typecheck
npm test
npm run ceiling -- compile policy --out /tmp/ceiling-policy.json
npm run ceiling -- prove --netlist /tmp/ceiling-policy.json --out /tmp/ceiling-local-cert.json
npm run ceiling -- verify /tmp/ceiling-local-cert.json --netlist /tmp/ceiling-policy.json
```

`compile` also accepts `pricing` and `claims`. Use `--params` with the policy's seven integer constants to override the demo defaults when compiling and proving. The CLI reports packed counterexamples when any property fails and emits a certificate only when P1–P6 are all proven. Local certificates use chain ID zero.

To certify a deployed policy, supply the expected vault implementation code hash and optionally a block. Verification fetches the circuit again at the certificate's block and checks it against the independently supplied vault hash.

```sh
npm run ceiling -- prove "$PROCESSOR" "$CIRCUIT_ID" --vault-codehash "$VAULT_CODEHASH" --out /tmp/ceiling-cert.json
npm run ceiling -- verify /tmp/ceiling-cert.json --vault-codehash "$VAULT_CODEHASH"
```

Use `--rpc` or `XLAYER_RPC_URL` for an archive RPC or a fork. The certificate proves chip properties. The daily ceiling also depends on vault packing, counter resets, and the vault executing autonomous transfers only when the policy returns `pay`.

## How to verify

Three checks, and only the first two are what this branch's code does end to end:

1. CLI. The `verify` command above re-runs P1–P6. Pass `--vault-codehash` for a certificate that names a chain.
2. On-chain challenge. `CertificateRegistry.challenge(bytes32,uint256)` in `contracts/src/CertificateRegistry.sol` evals the chip and checks the same bounds. A breaking input revokes the certificate and credits the registration bond. On main, `withdrawReward(address)` sends that OKB bond to the address passed in. The unit test is `testChallengeRevokesBreakingCertificate` in `contracts/test/Contracts.t.sol`. Pull request #4 changes the withdrawal to `withdrawReward()` with no recipient, and rejects a malleable signature. Do not call that new signature against main.
3. Foundry. The default suite skips the fork tests:

```sh
forge test --root contracts --no-match-contract XLayerForkTest
```

The fork suite needs compiled netlists and an X Layer RPC. The recipe is in [contracts/README.md](contracts/README.md). Those tests publish Ceiling netlists to the Latch processor on a fork. They are not a mainnet deploy.

There is no in-browser re-check in `app/index.html`. The certificate form reads the limits and the proof hash stored in the registry.

## Tape-out rehearsal

`npm run tapeout` reads the deployer balance and fee and prints the three chip hashes. It accepts `CEILING_DEPLOYER_KEY` or a public `CEILING_DEPLOYER` address. Fork sends require `CEILING_FORK_SEND=1`, a loopback HTTP URL, and a pinned Anvil fork. With a public address, Anvil impersonates the address inside the fork.

```sh
anvil --fork-url https://rpc.xlayer.tech --fork-block-number 77702009 --chain-id 196 --host 127.0.0.1 --port 18547
```

Set the funded fork account and state file, then run the rehearsal from another terminal:

```sh
XLAYER_RPC_URL=http://127.0.0.1:18547 CEILING_FORK_SEND=1 CEILING_FORK_EVAL_CASES=10000 \
  CEILING_DEPLOYER="$FORK_ACCOUNT" CEILING_TAPEOUT_STATE=/tmp/ceiling-fork.json npm run tapeout
```

Use one process per fork account. Keep Anvil running when resuming. The runner simulates each transaction and recovers completed steps from fork events and balances. It writes the processor and circuit IDs to the state file after verification. The default processor name is Ceiling and the default fork check is 32 inputs per chip.

That script is the team's fork rehearsal. It is not the flat-fee tape-out service. The service is an operator wallet in `api/`, which is not in this tree, and it is not a Solidity contract. Pull request #4 does not add one.

## Contracts, fork rehearsal, and the app

See [the deployment and rehearsal runbook](contracts/README.md) for Foundry tests, the guarded local-fork deployment, and the single-file app build.

The app on main can create a vault, quote and buy cover, read a registered certificate, deposit USDT0, file trigger 0, and settle. It does not compile a chip, run Z3, or tape out. Build it with a deployment JSON whose `chainId` is 196. Set `fork: true` on a rehearsal build. The mainnet example is not a valid build input while its addresses are placeholders.

```sh
node app/build.mjs deployments/xlayer-fork.example.json /tmp/ceiling.html
```

The HTML from the fixture points at synthetic addresses. It is a wiring check, not a site to publish.

## Submission pack

- [docs/AUDIT-REPORT.md](docs/AUDIT-REPORT.md) is the second-review note: accepted v1 limits, and the fixes landing on pull request #4.
- [docs/SUBMISSION.md](docs/SUBMISSION.md) is the draft the generator wrote from the fork fixture. Regenerate it after mainnet addresses exist.
- [docs/VIDEO_SHOTLIST.md](docs/VIDEO_SHOTLIST.md) is the three-minute capture list.
- [docs/X_THREAD.md](docs/X_THREAD.md) is a draft for X Growth. Do not post the fixture addresses.
