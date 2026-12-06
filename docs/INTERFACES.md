# Ceiling chip interfaces v1

Call TapeOut `eval(uint256 id, bytes inputs) returns (bytes)`. Inputs and outputs use consecutive pins, least significant bit first in each byte and each integer. Set unused high bits to zero. Each chip has zero state. Amounts are integer USDT cents (10,000 USDT0 base units per cent).

## Policy (54 input bits, 2 output bits)

| Input pins | Value |
| --- | --- |
| 0–15 | Payment amount, saturated at 65,535 |
| 16–31 | Autonomous spend this UTC day, saturated at 65,535 |
| 32–47 | Autonomous spend to unapproved payees this UTC day, saturated at 65,535 |
| 48 | Payee approved |
| 49–53 | UTC hour |

Output bit 0 is `pay`, bit 1 is `hold`. Zero refuses. The constants `capTx`, `capTxNew`, `capDay`, `capDayNew`, and `holdAbove` are 0–65,534 cents. The active window is `hourStart <= hour < hourEnd`, with endpoints in 0–24. Hours 24–31 always refuse. Inside the window, hold if amount exceeds holdAbove, regardless of caps. Otherwise pay only if both global caps and, for an unapproved payee, both new-payee caps pass. Both daily comparisons use 17-bit sums. Owner releases are outside autonomous cover. The vault must preserve exact cents or conservatively round up, and saturate before packing.

## Pricing (22 input bits, 16 output bits)

| Input pins | Value |
| --- | --- |
| 0–19 | Cover limit L in cents |
| 20 | A, true when 4 × capDayNew > capDay |
| 21 | B, true when holdAbove >= capTx |

Output is the weekly premium in cents, `max(50, (L >> 7) + (A + B) * (L >> 8))`.

## Claims (44 input bits, 16 output bits)

| Input pins | Value |
| --- | --- |
| 0–15 | Loss in cents |
| 16 | Trigger (0 flagged, 1 not intended) |
| 17–36 | Cover remaining in cents |
| 37 | Paid by chip |
| 38 | Inside policy term |
| 39 | Flagged within seven days (includes flags predating payment) |
| 40 | Payee unapproved |
| 41 | Filed within 24 hours |
| 42 | Refund window passed without refund |
| 43 | Reviewer signed off |

Trigger 0 requires paid-by-chip, in-term, and flagged. Trigger 1 requires paid-by-chip, in-term, and all four facts at pins 40–43. The cut product exposes trigger 0. Output is zero when ineligible. Otherwise output is the lesser of cover remaining and the eligible loss (halved with integer rounding down for trigger 1) less a 100-cent deductible, floored at zero.
