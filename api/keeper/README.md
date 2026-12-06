# Ceiling keeper

Three laptop scripts. No server. They read X Layer (chain 196) and, unless you ask them to send, they only simulate.

| Script | Command | What it does |
| --- | --- | --- |
| Flag | `npm run keeper:flag -- <who> <source> <evidenceFile>` | One flagger confirmation. `flaggedAt` stays unset until a second flagger confirms. |
| Expire | `npm run keeper:expire` | `CoverDesk.expire` for policies past `end + CLAIM_WINDOW` with `remaining > 0` |
| Watch | `npm run keeper:watch -- --once` | Print payments to unapproved payees, and `Filed` logs when `CEILING_CLAIMS` is set |
| Review | `npm run keeper:review -- <claimId> <yes\|no>` | One trigger B vote. Two of three reviewers must agree. |
| Reward | `npm run keeper:reward` | `withdrawReward()` pulls the caller's own bounty. There is no recipient argument. |
| Flagger roster | `npm run keeper:flagger -- <who>` | Execute a flagger change after the 48 hour timelock |

Dry-run is the default. A fork send needs `--send` and `CEILING_FORK_SEND=1` on `http://127.0.0.1`. A mainnet send needs all three of `CEILING_MAINNET_SEND=1`, `--send`, and `--confirm <dry-run hash>` from the dry-run you just read. The scripts do not print private keys. Put keys in the environment, not in arguments, files, or the shell history.

## Flag

CE-10 calls this command. `<who>` is the payee. `<source>` is `1`, `2`, or `3`. `<evidenceFile>` is hashed as raw bytes. One invocation is one confirmation from `CEILING_FLAGGER`, or from `CEILING_FLAGGER_2` when you pass `--flagger 2`. `flaggedAt` stays zero until two different listed flaggers have confirmed, and the recorded time is the first confirmation. Adding or removing a flagger waits 48 hours: the owner proposes it, and `keeper:flagger` executes it after the timelock. This flag command does not propose flaggers.

```sh
npm run keeper:flag -- 0xPAYEE 1 /tmp/ceiling-evidence/0xPayee.goplus.json
```

Source codes:

| Source | Meaning |
| --- | --- |
| 1 | GoPlus address-security response. The evidence file is the raw HTTP body. |
| 2 | OKX Onchain OS security scan of the payment |
| 3 | Ceiling flag desk |

The dry-run prints one JSON object. `evidence` is the file hash. `dryRunHash` is the value `--confirm` must repeat. `simulation` is `ok` when this flagger is listed and has not already confirmed the payee.

```sh
npm run keeper:flag -- 0xPAYEE 1 /tmp/evidence.bin --flagger 2
```

```sh
export XLAYER_RPC_URL=http://127.0.0.1:18548
export CEILING_FLAGS=0xFlagRegistry
export CEILING_FLAGGER=0xFlagger
npm run keeper:flag -- 0xPAYEE 1 /tmp/evidence.bin
```

Fork send, still with no key if Anvil has unlocked `CEILING_FLAGGER`:

```sh
CEILING_FORK_SEND=1 npm run keeper:flag -- 0xPAYEE 1 /tmp/evidence.bin --send
```

Mainnet send. Copy `dryRunHash` from a dry-run of the same file, registry, payee, and source. `CEILING_FLAGGER_KEY` must be a listed flagger and is not printed.

```sh
export XLAYER_RPC_URL=https://rpc.xlayer.tech
export CEILING_FLAGS=0xFlagRegistry
export CEILING_FLAGGER=0xFlagger
export CEILING_FLAGGER_KEY
export CEILING_MAINNET_SEND=1
npm run keeper:flag -- 0xPAYEE 1 /tmp/evidence.bin --send --confirm 0xDRY_RUN_HASH
```

## Expire

Anyone can expire a policy. The sender is `CEILING_KEEPER`, or `CEILING_KEEPER_KEY` when the send is signed. The scan reads `policyCount` and keeps a policy when `end != 0`, the block time is at least `end + CLAIM_WINDOW`, and `remaining > 0`.

```sh
export XLAYER_RPC_URL=http://127.0.0.1:18548
export CEILING_COVER=0xCoverDesk
export CEILING_KEEPER=0xKeeper
npm run keeper:expire
CEILING_FORK_SEND=1 npm run keeper:expire -- --send
```

An empty scan prints `"policies": []` and does not send. The same `--confirm` rule applies to a mainnet send of the whole batch. One dry-run hash covers every `expire` call in policy-id order.

## Watch

Poll `Payment` logs. Approved payees are skipped. Each unapproved payment is one JSON line, including refused, held, and paid outcomes. This does not send a TapeSend notice. When `CEILING_CLAIMS` or `--claims` is set, the same poll reads `Filed(uint256,uint256,uint256,bytes32)`. `topics[1]` is still the claim id. The old three-argument `Filed` topic is not used.

```sh
export XLAYER_RPC_URL=http://127.0.0.1:18548
export CEILING_FACTORY=0xVaultFactory
npm run keeper:watch -- --once --from-block 77763196
```

`CEILING_VAULTS` is an optional comma-separated list. With `CEILING_FACTORY`, the watcher also reads `VaultCreated` in the same block range. `--from-block` defaults to the current head, or to `nextBlock` in `--state /absolute/path.json` when that file exists. The state file stores only `{"nextBlock": N}`. Leave it running and it polls every 15 seconds (`--interval` changes that).

`--goplus` asks the GoPlus address-security API about each unapproved payee and writes the raw response body. No API key is sent.

```text
GET https://api.gopluslabs.io/api/v1/address_security/{address}?chain_id=196
```

```sh
npm run keeper:watch -- --once --from-block 77763196 --goplus --evidence-dir /tmp/ceiling-evidence
```

A successful lookup adds a line `{"type":"goplus","ok":true,"evidenceFile":"...","source":1}`. Pass that file to the flag script with source `1`. A timeout, HTTP error, or empty body prints `"ok": false` and the watcher still keeps the payment line. Keep the evidence directory outside the git worktree.

## Review

Trigger B (`file` trigger `1`) needs two matching `review(uint256,bool)` votes. The selector is `0x150ad280`. Reviewers are `CEILING_REVIEWER_A`, `CEILING_REVIEWER_B`, and `CEILING_REVIEWER_C`. A vote is accepted only during the 72 hours after the 72 hour refund window, counted from the payment. Reviewers cannot set the payout. One command is one vote. Pass `--reviewer b` or `--reviewer c` for the other two. Signing keys, when a fork impersonation is not used, are `CEILING_REVIEWER_A_KEY` and the same suffix for B and C.

```sh
export CEILING_CLAIMS=0xClaimsDesk
export CEILING_REVIEWER_A=0xReviewer
npm run keeper:review -- 1 yes
```

## Reward and guardian

Challenge bonds are pulled with `withdrawReward()`. The call has no recipient, so the bond cannot be redirected. The sender is `CEILING_CHALLENGER`.

```sh
export CEILING_REGISTRY=0xCertificateRegistry
export CEILING_CHALLENGER=0xChallenger
npm run keeper:reward
```

The pool guardian can call `pausePayouts()` and nothing else on the pool. There is no unpause. These keeper scripts do not send that pause.

GoPlus's published chain list does not name X Layer. The watcher still sends chain id 196, because that is the chain the payment is on. A no-key request returned HTTP 200 and `"code": 1` for that chain. An address with no record came back with every activity field `"0"` and `"contract_address": "-1"`. Read the file before flagging it. An error body, or a body of zeros, is not a malicious-address finding.

## Fork rehearsal

`scripts/keeper-fork.sh` starts a pinned Anvil fork, deploys the contracts, pays an unapproved payee, and runs all three scripts. It uses Anvil's unlocked accounts and refuses to start if a `CEILING_*_KEY` is set. Accounts 0, 1, and 5 are skipped: at block 77763195 those addresses already have EIP-7702 delegation.

```sh
scripts/keeper-fork.sh
```

`CEILING_FORK_PORT` defaults to 18548. `CEILING_FORK_EVAL_CASES` defaults to 1.
