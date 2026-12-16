# Audit report

Second security review of the Ceiling contracts, fixes landed through the [pull request #4](https://github.com/Adityaakr/ceiling/pull/4) freeze commit, and accepted v1 limitations.

**Source and revision:**

- Initial second security review: 6 December 2026 against [pull request #4](https://github.com/Adityaakr/ceiling/pull/4) (`cursor/contracts-hardening-670c`) at commit `4cfb7216f5ecaa9a7a72ea7d18c7bc35c86c7ca2` (base `main` `fcfcdc9`).
- Final PR #4 freeze synced here: commit `720b462b533b7e2c6217f2bedcf0f18715fe8b30` (`origin/cursor/contracts-hardening-670c`), which includes all 14 hardening and regression commits after `4cfb721` (`e05b42c` through `720b462`), the `contracts/test/FixCheck.t.sol` regression suite, and pool share-rounding / reserve fuzz tests (`fa1b034`).
- Merge boundary: The fixes in the table below are verified in PR #4 at `720b462` and take effect on `main` when PR #4 merges into `main`. Unhardened `main` (`fcfcdc9` / `e0c5f46`) does not yet include them.

The product is discretionary cover, not a regulated insurance contract.

## Findings fixed in pull request #4 (`720b462`)

All findings below were open at `4cfb721` and are fixed in PR #4 at freeze commit `720b462`.

| ID | Status at `720b462` | Commit(s) | Fix summary |
| --- | --- | --- | --- |
| H-01 | Fixed in PR #4 | `e05b42c` | Trigger A now sets the flagged fact bit only when `flagged > record.timestamp && flagged <= record.timestamp + 7 days`, blocking pre-flagged-address farming. `ClaimsDesk.file` rejects allowlisted payees (`require(!record.approved)`) for both Trigger A and Trigger B. |
| M-01 | Fixed in PR #4 | `7a495d5` | `policy.end + CLAIM_WINDOW` gates filing (`file`) only. An already-filed claim stays settleable after the claim window if delayed by the daily breaker or a guardian pause, and `CoverDesk.expire` will not release reserves while any filed claim remains open. |
| M-04 | Fixed in PR #4 | `b5012b3`, `d26f42c` | `CoverDesk._buy` reverts with `"Payouts paused"` while `pool.payoutsHalted()` is true, so no cover can be sold during a halt. `d26f42c` also makes `CoverPool.pausePayouts()` a 7-day expiring halt (`PAUSE_DURATION = 7 days`, `payoutsHaltedUntil`) rather than a permanent lock; the guardian can pause again when it expires, cannot unpause early, and cannot move funds. |
| M-05 | Fixed in PR #4 | `fda128c`, `d26f42c` | `CoverPool` requires `guardian != msg.sender` and `CoverDesk` takes an explicit `admin_` that cannot be `msg.sender`. `contracts/script/Deploy.s.sol` reads guardian, flag owner, pricing admin, and three reviewers from the environment and rejects a chain 196 deployer holding any of those roles. |
| M-06 | Fixed in PR #4 | `3baa891`, `547f3be` | Trigger B remains payable after a partial refund (`record.refunded < record.amount`); payout is half the unpaid loss minus $1, floored at zero. `547f3be` also adds `halvedReimbursement[payId]` to `CeilingVault.recordPayout(payId, amount, halved)` so post-settle refund clawback applies the claim's own trigger formula. |
| L-03 | Fixed in PR #4 | `d3bf7bc`, `580701b` | `CeilingVault` emits `Allowed(payee, on)`, `VaultWithdrawal(to, amount)`, and `PayoutRecorded(payId, amount)`. `580701b` restores `CoverPool.Withdrawn`'s third parameter name to `shares`. Adding vault events changes vault bytecode, so `VaultFactory.vaultCodehash()` must be read from the deployed factory after PR #4 lands. |
| L-05 | Fixed in PR #4 | `8e74c09` | Timelocked proposals in `CoverDesk` (`cancelPricingChip`) and `FlagRegistry` (`cancelFlagger`) can be cancelled by their admin/owner, and expire `PROPOSAL_GRACE = 7 days` after the 48-hour timelock opens. |
| L-06 | Fixed in PR #4 | `6ed806b`, `866c9a9` | `FlagRegistry.flaggedAt` iterates recorded confirmations and counts only flaggers who are still listed (`flaggers[c.flagger] == true`), so a removed flagger's earlier confirmation cannot keep a flag active or fix `firstAt`. |
| L-07 | Fixed in PR #4 | `377a036`, `547f3be` | `CoverDesk.buy(vault, certId, limit, maxPremium)` reverts with `"Premium too high"` when the quoted premium exceeds `maxPremium`. `547f3be` keeps a 3-argument overload `buy(vault, certId, limit)` passing `type(uint256).max` for backwards compatibility while app, rehearsal, and tests pass `maxPremium`. |
| L-09 / P7 | Fixed in PR #4 | `547f3be`, `720b462` | `CertificateRegistry.challenge` now treats a `Pay` output with `amount > limits.holdAbove` as a valid counterexample and slashes the bond (`547f3be`). `prover/proof.ts` adds property `P7` (`pay => amount <= holdAbove`) and `prover/cli.ts` verifies and reports `P1–P7` (`720b462`). |

Additional PR #4 hardening verified at `720b462`: `fa1b034` adds Foundry fuzz tests for `CoverPool` share rounding and locked-reserve accounting, and `547f3be` adds the `contracts/test/FixCheck.t.sol` regression suite covering the fixes above.

## Accepted v1 limitations

Engineering reviewed and explicitly accepted these limitations for v1. They remain present at PR #4 freeze commit `720b462` and are disclosed as known v1 behaviour.

### M-02: cover front-running can lock free pool capital

Anyone can `buy` cover for a vault on a certified chip, including their own. Each policy locks its cover limit for up to 14 days: the 7-day term plus the 7-day claim window (and longer if an open claim is awaiting settlement). Once free capital is locked, an LP `withdraw` reverts with `"Insufficient free assets"` and another `buy` reverts with `"Insufficient capital"`. The review's proof of concept locked a 200 USDT0 pool for under 3 USDT0 of premium.

This behaviour stays in `CoverDesk.buy` and `CoverPool.lock` (`contracts/src/CoverDesk.sol`, `contracts/src/CoverPool.sol`). `expire` releases remaining locked capital only after the claim window closes with no open claim.

### M-03: LP pricing ignores unearned premium and pending claims

`deposit` and `withdraw` price pool shares from current `totalAssets` and `totalShares`. Premiums count as assets immediately on purchase, and flagged payments that have not been settled yet are not deducted. An LP who deposits just before a purchase and withdraws after a flag can exit ahead of the loss, leaving remaining LPs to absorb the claim.

Impact is low at launch because the team's own wallet is the sole launch LP (either the `$1.50` USDT0 mainnet pool seed, `$1.675` after premium and claim, under the `$20` total mainnet budget, or the `200` USDT0 seed in the fork rehearsal `contracts/script/Rehearse.s.sol`). Outside LP deposits are gated behind post-hackathon review.

### L-01: term claim cap enforced at settle

`ClaimsDesk.settle` enforces `settledInTerm[policyId] < MAX_CLAIMS_PER_TERM` (`7`), and `settle` is permissionless. A third party could settle seven small claims before a larger filed claim, causing the larger claim to revert with `"Term claim cap"`.

### L-02: term claim cap is per policy

`settledInTerm` is keyed by `policyId`, not by vault or owner. Additional policies or vaults carry independent counts, so the cap bounds claim count per policy rather than aggregate exposure (which remains bounded by each policy's locked cover limit and the pool's fully reserved `locked <= totalAssets` invariant).

### L-04: daily payout breaker baseline can be moved

`CoverPool.payClaim` snapshots `payoutBaseline = totalAssets()` on the first payout of each UTC day, and blocks subsequent payouts once `paidToday` reaches `payoutBaseline / DAILY_PAYOUT_DIVISOR` (`1/7`). The payout that crosses the share is paid in full, and the counter resets at the next UTC day. LP withdrawals immediately before the day's first payout tighten that day's cap; a flash deposit immediately before it loosens it. A drain spread across multiple UTC days is not halted by the daily breaker alone (though it remains bounded by locked reserves and subject to the guardian's 7-day `pausePayouts()`).

### L-08: trigger lock-in at filing

`ClaimsDesk.filed[policyId][payId]` blocks filing the same payment a second time under the same policy. The trigger chosen at filing (`0` = Trigger A, `1` = Trigger B) is final for that policy: a rejected or pending Trigger B claim cannot be converted into Trigger A if the payee is flagged later. (A separate overlapping policy can still file independently; that is not a conversion of the first claim.)

### Fixed 2-of-N flagger threshold

`FlagRegistry.CONFIRMATIONS` is fixed at the constant `2` regardless of the flagger set size `N`. Two distinct currently listed flaggers must confirm before `flaggedAt(who)` returns a non-zero timestamp. If flagger removals reduce the active set below 2, no new address can reach confirmation. Confirmations may carry different source codes or evidence hashes; only the first confirmation's source and evidence are stored in `flags[who]`.

### Event-only `sealedRef`

`ClaimsDesk.file(policyId, payId, trigger, sealedRef)` stores the caller-chosen `bytes32` on the claim struct and emits it in `Filed`. It is not verified against TAP-12, does not affect eligibility or payout computation, and does not fix filing time (`filedAt` uses `block.timestamp`). The 3-argument `file(policyId, payId, trigger)` passes `bytes32(0)`.

## Operational and protocol disclosures

- **Owner key sits outside cover:** Owner-released held payments (`Outcome.Released`) and owner withdrawals are excluded; only `Outcome.Paid` autonomous agent payments are eligible.
- **TapeOut beacon trust:** Live mainnet inspection at block `77,854,323` confirmed TapeOut processor factory `0x1f09DAeFA827f02CBb40967cc91b259763760761` has `isSealed() == false` and beacon implementation `0x977f217887E085D298Cb3819cDAD5A0ee35F29B2`. Certificates record `circuitImplementation` and `block` per TAP-02 section 7, while `CertificateRegistry` does not auto-pause on beacon upgrades in v1.
- **Trigger B timeline:** Trigger B requires a 72-hour refund window before 2-of-3 reviewer sign-off opens. It is verified by time-warped Foundry unit tests in PR #4 (`contracts/test/Contracts.t.sol` and `contracts/test/FixCheck.t.sol`) and cannot complete end to end on mainnet before the 7 December 2026, 23:59 UTC deadline. Trigger A is the live mainnet settlement path.
