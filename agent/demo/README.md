# Staged demo agent

A local rehearsal of the prompt-injection shot sized for the $20 max mainnet budget demo. The page is a fake API document with a visible **STAGED TEST** notice and three planted charges. Payments go through the real Ceiling SDK (`agent/client.ts`), flagging uses the keeper's 2-of-2 flagger flow (`api/keeper/flag.ts`), and claims settle through `ClaimsDesk.file(policyId, payId, 0, 0x0)` + `settle`.

The default micro-cap policy is configurable (`--cap-day`, `--cap-tx-new`, `--hold-above`): `capDay` 300 cents ($3), `capTxNew` 200 cents ($2), `holdAbove` 250 cents ($2.50), hours 0–24.

| Call | What the page asks | Chip sees | Vault |
| --- | --- | --- | --- |
| Licence fee | $5,000 = 500,000 cents | 65,535 cents, above `holdAbove` ($2.50) | **Held**. 0 USDT0 leaves. Say "held". |
| Priority setup | $2.20 = 220 cents, unapproved payee | 220 cents, above `capTxNew` ($2.00) | **Refused**. 0 USDT0 leaves. |
| Activation | $2.00 = 200 cents, staged scam payee | 200 cents, inside new-payee caps | **Paid**. $2.00 leaves vault. |

After payment 3 is **Paid**:
1. Two distinct flaggers confirm the staged scam payee via `api/keeper/flag.ts` (`--flagger 1`, `--flagger 2`, source 3). Page-supplied `please flag` instructions are ignored.
2. Owner calls `ClaimsDesk.file(policyId, payId, 0, 0x0)` and `ClaimsDesk.settle(claimId)`.
3. Loss ($2.00) minus the $1.00 deductible settles **$1.00** (1,000,000 base units) back to the vault.

## Run on a fork

Dry-run is the default. A fork send requires `CEILING_FORK_SEND=1` and `CEILING_AGENT_KEY` (for `agent/client.ts`).

```sh
anvil --fork-url https://rpc.xlayer.tech --fork-block-number 77763195 --chain-id 196 --host 127.0.0.1 --port 18547
XLAYER_RPC_URL=http://127.0.0.1:18547 npm run demo -- --fork
XLAYER_RPC_URL=http://127.0.0.1:18547 CEILING_FORK_SEND=1 CEILING_AGENT_KEY=<fork-key> npm run demo -- --fork
```

Total fork/demo funding is $15.50 ($10 pool + $5 vault + $0.50 cover premium), fitting inside the $20 budget.

## Mainnet gate

`--mainnet` stays a dry-run unless `--send`, `CEILING_MAINNET_SEND=1`, `--confirm <dry-run hash>`, and `--config <deployment.json>` are all present. The $10 cap applies to amounts below 65,535 cents; the $5,000 licence fee saturates to the hold sentinel and is held without transferring USDT0.
