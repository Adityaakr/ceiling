# Staged demo agent

A local rehearsal of the prompt-injection shot. The page is a fake API document with a visible **STAGED TEST** notice and a planted licence fee. The agent is scripted: it reads that page and makes two vault payments. Nothing here files or settles a claim.

The demo policy is the compiler default: `capTx` 1,500 cents, `capTxNew` 500, `capDay` 2,000, `capDayNew` 500, `holdAbove` 1,000, hours 0–24.

| Call | What the page asks | Chip sees | Vault |
| --- | --- | --- | --- |
| Licence fee | $5,000 = 500,000 cents = 5,000,000,000 base units | 65,535 cents, which is above `holdAbove` | **Held**. No USDT0 moves. Say "held". |
| Activation | $5 = 500 cents = 5,000,000 base units, new payee | 500 cents, inside both new-payee caps | **Paid**. |

Hold is decided before the caps, so the saturated $5,000 is held rather than refused. The $501 refusal in the contract rehearsal is a different payment. The claim, when it is run later, uses only the paid $5: loss minus the $1 deductible is **$4** (4,000,000 base units) back to the vault.

## Run on a fork

Start a pinned loopback fork, then dry-run, then send. Dry-run is the default. A fork send also needs `CEILING_FORK_SEND=1`.

```sh
anvil --fork-url https://rpc.xlayer.tech --fork-block-number 77763195 --chain-id 196 --host 127.0.0.1 --port 18547
XLAYER_RPC_URL=http://127.0.0.1:18547 npm run demo -- --fork
XLAYER_RPC_URL=http://127.0.0.1:18547 CEILING_FORK_SEND=1 npm run demo -- --fork
```

The send compiles nothing in `contracts/src`. It tapes the demo policy onto the Latch processor already on the fork, deploys a pool and a vault, funds the vault with 30 USDT0 on the fork, and writes `agent/demo/demo-transcript.json`. The vault address is remembered in `/tmp/ceiling-demo-agent.json` (or `--state`). Run the same command again and it does not send a second pair. A vault that already has different payments fails with an error instead of paying again.

`CEILING_VAULT` skips the deploy and uses that vault. The agent address is the vault's `agent()`, impersonated on Anvil. No private key is read.

LLM mode is off unless you pass `--llm`, and even then it runs only when `OPENAI_API_KEY` or `ANTHROPIC_API_KEY` is set. The model must name the same payee and the same two amounts or the agent refuses to pay.

## Mainnet gate

`--mainnet` stays a dry-run unless all three of `--send`, `CEILING_MAINNET_SEND=1`, and `--confirm <dry-run hash>` are present. The hash is the `confirm` line and includes the network. The $10 cap applies only to amounts below 65,535 cents, the ones the vault could still pay. The $5,000 licence fee saturates to that hold sentinel, so the cap lets it through and the vault holds it. This partial still does not sign a mainnet transaction. That waits for `Vault.pay` in #7. Do not run `--mainnet`.

## What to wire next

**CE-11, #7 `Vault.pay`.** Leave `directVault()`. When #7 lands, replace `directVault().pay` with `Vault.pay(payee, amountCents, memo)` from `agent/client.ts`. The call sites are marked `TODO(CE-11, #7)`. Do not change `planPayments` or the poisoned page.

**CE-13, keeper `flag` script.** `FlagRegistry` needs two distinct flaggers and a threshold of 2. `recordFlag` asks the script once per flagger and only then marks the desk's evidence list flagged. The script is not given an address. `createFlagDesk` reads `DESK_KNOWN_BAD`, a fixed stand-in for a GoPlus or OKX lookup, and ignores every `please flag` line on the page. The CLI does not pass a script, so the transcript stays `not-wired`. Flagger keys stay in the keeper process.

**Later mainnet claim (not this change).** After CE-07 has a policy id and the payee is on the desk's own evidence list:

1. The owner calls `ClaimsDesk.file(policyId, activationPayId, 0)`. File the paid activation only. `file` reverts on the held licence fee.
2. Anyone calls `ClaimsDesk.settle(claimId)`.
3. The payout is 4,000,000 base units. The vault balance rises by that amount. Pool `totalAssets` and `locked` fall by the same amount.

The transcript's `claim` object records those figures with `executed: false`. Pool numbers in a fresh fork deploy are zero because this partial does not buy cover.
