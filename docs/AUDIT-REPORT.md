# Audit report

Second security review of the contracts, and what Engineering decided to keep in v1.

Source: the review dated 6 December 2026 of [pull request #4](https://github.com/Adityaakr/ceiling/pull/4) at commit `4cfb7216f5ecaa9a7a72ea7d18c7bc35c86c7ca2` (base `main` `fcfcdc9`). That commit is still the pull request head as of this note. The findings below are the review's. This file does not re-run the proofs of concept.

Nothing in the "fixes landing" list is on `main`. None of those fixes is in `4cfb721`. When a fix merges, change its row. Until then the status table in the README is the claim about `main`.

The product is discretionary cover, not a regulated insurance contract.

## Accepted v1 limitations

Engineering decided these stay.

### M-02: cover front-running can lock free pool capital

Anyone can `buy` cover for a vault on a certified chip, including their own. Each policy locks its cover limit for 14 days: the 7-day term plus the 7-day claim window. After the free capital is locked, an LP `withdraw` reverts with "Insufficient free assets" and another `buy` reverts with "Insufficient capital". The review's proof of concept locked a 200 USDT0 pool for under 3 USDT0 of premium.

On main this is `CoverDesk.buy` and `CoverPool.lock` (`contracts/src/CoverDesk.sol`, `contracts/src/CoverPool.sol`). Pull request #4 keeps the same lock. `expire` can release what remains only after the claim window.

### M-03: LP pricing ignores unearned premium and pending claims

`deposit` and `withdraw` price shares from `totalAssets` and `totalShares`. Premium counts as assets as soon as it arrives. A flagged payment that is not settled yet is not deducted. An LP who deposits just before a purchase and withdraws after a flag can leave with more than they put in, and the claim falls on the LPs who stay.

Impact is low, since Aditya is the sole 200 USDT0 LP. That is Engineering's launch plan. There is no mainnet pool in this repo, so this is not a balance read. The rehearsal seeds 200 USDT0 in `contracts/script/Rehearse.s.sol`. The pricing is on main in `contracts/src/CoverPool.sol`.

### L-01

The term cap is enforced at settle and settle is open to anyone, so a third party picks which 7 claims use it up.

On pull request #4, `ClaimsDesk.settle` checks `settledInTerm` against `MAX_CLAIMS_PER_TERM` (7) and anyone may call `settle`. A caller can settle seven small claims and leave a larger one reverting with "Term claim cap". Main has no term cap.

### L-02

The term cap is per policy, so it is bypassed with more policies or vaults. It bounds a count, not exposure.

`settledInTerm` is keyed by policy id. Another policy, or another vault, has its own count. The USDT0 still paid on one policy cannot exceed that policy's remaining cover. Main has no term cap.

### L-04: the breaker baseline can be manipulated

The breaker baseline is whatever `totalAssets` is at the day's first payout. LP moves just before it, or a flash deposit, change the cap.

On pull request #4, `CoverPool.payClaim` sets `payoutBaseline` from `totalAssets()` when the UTC day rolls, then later payouts revert once `paidToday` has reached that baseline divided by 7. The payout that crosses the share is paid in full. Withdrawals just before the first payout of the day tighten the cap. A flash deposit loosens it. Main has no breaker, so this limit appears when that pull request merges. The daily reset itself is a separate known limit: the window clears at the next UTC day.

### L-08: trigger lock-in

The trigger chosen at filing is final per policy, so a B claim cannot become A when the payee is flagged later.

On pull request #4, `filed[policyId][payId]` blocks a second filing of the same payment under the same policy. A rejected or unpaid trigger B claim stays trigger B. Main's `file` accepts trigger 0 only, so this lock-in is not on main. The review also notes that a second overlapping policy can still be used to file again. That is not a conversion of the first claim.

### The flagger threshold is fixed at 2

`FlagRegistry.CONFIRMATIONS` on pull request #4 is the constant 2, whatever N is. Two listed flaggers must confirm before `flaggedAt` is non-zero. Removals can drop the set below 2, after which no flag is possible. Confirmations may mix source and evidence. Only the first confirmation's source and evidence are stored. On main there is no threshold of 2: any one listed address can flag, and `contracts/script/Deploy.s.sol` passes one flagger.

### sealedRef is event-only

`file(policyId, payId, trigger, sealedRef)` on pull request #4 stores the caller-chosen `bytes32` on the claim and emits it on `Filed`. It is not checked against TAP-12, it is not used in eligibility or the payout, and it does not fix the filing time. `filedAt` does. The three-argument `file` still passes zero. Main has no `sealedRef`. Calling it event-only means it does not decide money. The bytes are also stored on the claim.

## Fixes landing on pull request #4

Engineering is landing these on pull request #4. They were open at `4cfb721`. They are not on `main`. Do not describe them as done until the commit that contains them is the one you are reading.

| ID | Fix landing | Open at `4cfb721` |
| --- | --- | --- |
| H-01 | Trigger A pays only when the flag comes after the payment, and allowlisted payees are excluded | A flag at any time before the payment satisfies `flagged <= record.timestamp + 7 days`. Trigger A does not require an unapproved payee. The review's proof of concept farmed the pool through repeated claims on a pre-flagged address. On main, `ClaimsDesk.settle` uses the same "flagged no later than 7 days after the payment" test, which also accepts an older flag, and trigger A is the only trigger |
| M-01 | A filed, valid claim must not be lost because the breaker, a halt, or the term cap pushed `settle` past `end + CLAIM_WINDOW` | `settle` requires `block.timestamp < policy.end + CLAIM_WINDOW`, and `expire` can then release the reserve |
| M-04 | `buy` must not sell cover after the guardian's permanent halt | `pausePayouts` gates `payClaim` only. `buy` and `lock` still run |
| M-05 | Admin roles must not all default to the deployer | `CEILING_GUARDIAN` defaults to the deployer. The deployer is the flag-registry owner and the cover-desk admin |
| M-06 | A one-cent refund must not wipe a trigger B claim | Bit 42 requires `refunded == 0`, so a 0.01 USDT0 refund makes an approved trigger B claim revert |
| L-03 | `setAllowed`, vault `withdraw`, and `recordPayout` emit events | Those three functions emit nothing on main or at `4cfb721`. Adding events changes the vault bytecode and `vaultCodehash()` |
| L-06 | Confirmations from a flagger who was later removed must not still count | A removed flagger's confirmation still increments the count and can set `firstAt` |
| L-07 | `buy` takes `maxPremium` | At `4cfb721`, `buy(address,bytes32,uint32)` has no slippage bound. The app on main calls that three-argument shape. A `maxPremium` argument changes the selector and the app must be rebuilt |
| L-05 | Possibly. Timelocked flagger and pricing proposals get a cancel, and they do not stay executable forever | At `4cfb721` a flagger proposal cannot be reversed while it is pending, and a pricing proposal cannot be cleared to none. This one may or may not land with the others |

## What this report does not say

- It does not say pull request #4 is merged.
- It does not say H-01 is fixed in `4cfb721`.
- It does not say the pool on main has a breaker, a term cap, trigger B, or a 2-of-N flag desk.
- It does not say a mainnet claim has been paid.
- Trigger B, where the pull request has it, is fork-demonstrated by Foundry tests that warp the clock. It cannot finish on mainnet before the 7 December 2026 deadline.
