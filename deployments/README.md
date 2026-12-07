# Deployments

This directory holds Ceiling deployment records, schemas, and policy templates. Do not store private keys, mnemonics, or signed transactions here.

`xlayer-mainnet.json` is the X Layer record (`ceiling-deployment/1`, described by [xlayer-mainnet.schema.json](xlayer-mainnet.schema.json)): processor, chip ids, and (after deploy) the seven contract addresses, `vaultCodehash`, deploy block, public role addresses, and transaction hashes. Flat keys `chainId`, `token`, `processor`, `factory`, `registry`, `cover`, `claims`, and `pool` match what `app/build.mjs` reads. Set `fork` to `true` on an Anvil rehearsal record.

Tape-out writes the chip ids into the deployment record using [chips.ts](chips.ts) and [chips.schema.json](chips.schema.json) (`ceiling-tapeout-chips/1`). `pricingChip`, `claimsChip`, and `policyChip` are JSON numbers equal to `circuits.pricing`, `circuits.claims`, and `circuits.policy`. `scripts/write-deployment.mjs` imports `parseTapeoutChips` and `tapeoutToDeployInput` from `deployments/chips.ts` and passes those numbers through without renaming or rewriting them.

Before tape-out, `processor` is the zero address and the chip ids are `0`. The deploy script refuses that. Fill `processor`, `policyChip`, `pricingChip`, and `claimsChip` from the tape-out run. The script checks `circuitInfo`: policy 54/2, pricing 22/16, claims 44/16, all with `nState` 0 and a non-zero gate count.

## M5 — deploy

Dry run (no broadcast):

```sh
export CEILING_DEPLOYER=0x...      # public address
export CEILING_OWNER=0x...
export CEILING_TREASURY=0x...
export CEILING_PROVER=0x...
export CEILING_FLAGGER=0x...
export CEILING_FLAGGER_2=0x...
export CEILING_GUARDIAN=0x...
export CEILING_FLAG_OWNER=0x...
export CEILING_PRICING_ADMIN=0x...
export CEILING_REVIEWER_A=0x...
export CEILING_REVIEWER_B=0x...
export CEILING_REVIEWER_C=0x...
# optional: CEILING_CERT_BOND in wei, default 0
scripts/deploy-mainnet.sh
```

The deploy script enforces PR #4 role separation: `deployer` cannot match `owner`, `treasury`, `prover`, `flagger`, `flagger2`, `guardian`, `flagOwner`, `pricingAdmin`, or any reviewer; `guardian`, `flagOwner`, and `pricingAdmin` are pairwise distinct; `flagger` and `flagger2` are distinct; and `reviewerA`, `reviewerB`, and `reviewerC` are pairwise distinct.

The dry run prints every address, the gas limit sum, and `confirm=<sha256>`. The hash covers the address list plus the constructor inputs and the creation bytecode (`creationHash`), so a role, chip, or bytecode change invalidates it. Gas is not part of the hash.

A mainnet send needs all three:

```sh
export CEILING_MAINNET_SEND=1
export CEILING_DEPLOYER_KEY=...   # or: --keystore <path> --password-file <path>
scripts/deploy-mainnet.sh --send --confirm <hash from the dry run>
```

The script re-simulates against `https://rpc.xlayer.tech` and broadcasts only when the hash still matches. `--resume` is passed through to forge on that send. A missing flag, a wrong chain, or a duplicate role stops the script before a broadcast.

Fork rehearsal uses the same Solidity script. `CEILING_REHEARSAL=1` and a loopback `XLAYER_RPC_URL` are required, and `anvil_nodeInfo` must answer. `CEILING_FORK_SEND=1` broadcasts to that fork. `CEILING_FORK_UNLOCKED=1` impersonates `CEILING_DEPLOYER`.

After a broadcast, `scripts/write-deployment.mjs` fills addresses, `VaultFactory.vaultCodehash()`, the configure block, public roles, and the transaction hashes.

## M5 — OKLink

`scripts/verify-oklink.sh` tries, per contract:

```sh
forge verify-contract <address> <path>:<Name> \
  --root contracts --chain 196 \
  --verifier oklink \
  --verifier-url https://www.oklink.com/api/v5/explorer/contract/verify-source-code-plugin/XLAYER \
  --constructor-args <abi-encoded>
```

Set `OKLINK_API_KEY` in the environment. The script exports it as `VERIFIER_API_KEY` and does not put it on the command line. If the API call fails, or the address has no code on mainnet, the script writes `deployments/verify/<Name>.standard-input.json` and a constructor-args file. Upload those on <https://www.oklink.com/xlayer> as standard JSON input: solc 0.8.30, optimizer 200, evmVersion cancun, viaIR off, MIT. `--offline` skips the API and only writes the files.
