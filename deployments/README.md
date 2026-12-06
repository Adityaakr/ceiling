# Deployments

`xlayer-mainnet.json` is the X Layer record: processor, chip ids, and (after deploy) the seven contract addresses, `vaultCodehash`, deploy block and transaction hashes. Public role addresses are recorded after a broadcast. Private keys are not.

## CE-01

CE-01's branch was not on `origin` when this file was written (only `main`). The shape is `ceiling-deployment/1`, described by `xlayer-mainnet.schema.json`. Flat keys `chainId`, `token`, `processor`, `factory`, `registry`, `cover`, `claims` and `pool` are what `app/build.mjs` already reads. Reconcile with CE-01 before a mainnet send if that branch adds different names.

Before tape-out, `processor` is the zero address and the chip ids are `0`. The deploy script refuses that. Fill `processor`, `policyChip`, `pricingChip` and `claimsChip` from the tape-out run. The script checks `circuitInfo`: policy 54/2, pricing 22/16, claims 44/16, all with `nState` 0 and a non-zero gate count.

## M5 — deploy

Dry run (no broadcast):

```sh
export CEILING_DEPLOYER=0x...   # public address
export CEILING_OWNER=0x...
export CEILING_TREASURY=0x...
export CEILING_PROVER=0x...
export CEILING_FLAGGER=0x...
# optional: CEILING_CERT_BOND in wei, default 0
scripts/deploy-mainnet.sh
```

The dry run prints every address, the gas limit sum, and `confirm=<sha256>`. The hash covers the address list plus the constructor inputs and the creation bytecode (`creationHash`), so a role, chip or bytecode change invalidates it. Gas is not part of the hash.

A mainnet send needs all three, and Aditya runs it:

```sh
export CEILING_MAINNET_SEND=1
export CEILING_DEPLOYER_KEY=...   # or: --keystore <path> --password-file <path>
scripts/deploy-mainnet.sh --send --confirm <hash from the dry run>
```

The script re-simulates against `https://rpc.xlayer.tech` and broadcasts only when the hash still matches. `--resume` is passed through to forge on that send. A missing flag, a wrong chain, or a deployer that equals owner, treasury, prover or flagger stops the script before a broadcast.

Fork rehearsal uses the same Solidity script. `CEILING_REHEARSAL=1` and a loopback `XLAYER_RPC_URL` are required, and `anvil_nodeInfo` must answer. `CEILING_FORK_SEND=1` broadcasts to that fork. `CEILING_FORK_UNLOCKED=1` impersonates `CEILING_DEPLOYER`.

After a broadcast, `scripts/write-deployment.mjs` fills addresses, `VaultFactory.vaultCodehash()`, the configure block and the transaction hashes.

## M5 — OKLink

`scripts/verify-oklink.sh` tries, per contract:

```sh
forge verify-contract <address> <path>:<Name> \
  --root contracts --chain 196 \
  --verifier oklink \
  --verifier-url https://www.oklink.com/api/v5/explorer/contract/verify-source-code-plugin/XLAYER \
  --constructor-args <abi-encoded>
```

Set `OKLINK_API_KEY` in the environment. The script exports it as `VERIFIER_API_KEY` and does not put it on the command line. The URL is the one OKX's Foundry guide names for X Layer mainnet. A GET on 6 Dec 2026 returned an Etherscan-shaped JSON body. Foundry 1.10.1 also records `https://www.oklink.com/api/v5/explorer/xlayer/api` as chain 196's explorer API; that route requires an `OK-ACCESS-KEY` header. Neither URL has been confirmed by a finished Ceiling verification.

If the API call fails, or the address has no code on mainnet, the script writes `deployments/verify/<Name>.standard-input.json` and a constructor-args file. Upload those on <https://www.oklink.com/xlayer> as standard JSON input: solc 0.8.30, optimizer 200, evmVersion cancun, viaIR off, MIT. `--offline` skips the API and only writes the files.

## After CE-03

CE-03 (CoverPool payout breaker, ClaimsDesk claims-per-term cap) is not on `main`. This script constructs `CoverPool(token)`, `ClaimsDesk(cover, flags, claimsChip)` and calls `configure(cover, claims)` as those contracts exist today. When CE-03 merges, update `DeployMainnet.s.sol` if either constructor or `configure` gains an argument, re-run the fork address comparison against `Deploy.s.sol`, and throw away any confirm hash produced before that merge. `vaultCodehash` changes only if the vault clone bytecode changes; CE-03 does not do that unless it edits `VaultFactory`.
