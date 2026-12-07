# Ceiling

Cover for AI agents, priced from a proof of the most the agent can spend. Built for X Layer TapeOut Accelerate (deadline Dec 7 2026 23:59 UTC).

The full product and build plan is in docs/PLAN.md.

## Chips and certificates

See [the v1 pin interfaces](docs/INTERFACES.md) for contract integration. The compiler and simulator in `chips/index.ts` use TypeScript and typed arrays, with no Node dependencies.

```sh
npm ci
npm run typecheck
npm test
npm run ceiling -- compile policy --out /tmp/ceiling-policy.json
npm run ceiling -- prove --netlist /tmp/ceiling-policy.json --out /tmp/ceiling-local-cert.json
npm run ceiling -- verify /tmp/ceiling-local-cert.json --netlist /tmp/ceiling-policy.json
```

`compile` also accepts `pricing` and `claims`. Use `--params` with the policy's seven integer constants to override the demo defaults when compiling and proving. The CLI reports packed counterexamples when any property fails and emits a certificate only when P1–P7 are all proven. P7 is pay implies the amount is at most holdAbove. Local certificates use chain ID zero. `prove` and `verify` accept a policy netlist only: 54 inputs and 2 outputs. A pricing or claims netlist stops with those pin counts.

To certify a deployed policy, supply the expected vault implementation code hash and optionally a block. Verification fetches the circuit again at the certificate's block and checks it against the independently supplied vault hash.

```sh
npm run ceiling -- prove "$PROCESSOR" "$CIRCUIT_ID" --vault-codehash "$VAULT_CODEHASH" --out /tmp/ceiling-cert.json
npm run ceiling -- verify /tmp/ceiling-cert.json --vault-codehash "$VAULT_CODEHASH"
```

Use `--rpc` or `XLAYER_RPC_URL` for an archive RPC or a fork. The certificate proves chip properties. The daily ceiling also depends on vault packing, counter resets and the vault executing autonomous transfers only when the policy returns `pay`.

`register` signs `CertificateRegistry.certificateId` for the file. The digest is the EIP-191 prefix `\x19Ethereum Signed Message:\n32` followed by that 32-byte id, which is what `register` recovers. Set `CEILING_PROVER_KEY` to the registry prover's key. The calldata stores the Keccak-256 of the certificate file's exact bytes as `jsonHash`, and the transaction value is the registry `bounty` in native OKB. The default is a dry run that prints the calldata. `--broadcast` sends it. The signed calldata is valid from the prover or from any other account.

A broadcast is refused for every RPC that is not a pinned loopback Anvil fork. That exception is `http://127.0.0.1` or `http://localhost`, chain ID 196, and an Anvil fork block. On chain ID 196 otherwise, a send needs all three of `--send`, `CEILING_MAINNET_SEND=1`, and `--confirm` set to the `certId` printed by the dry run. Any one of those alone does not send. The transaction value is the registry bond; a larger value is refused. On that fork, `register` can send from the unlocked registry prover without `CEILING_PROVER_KEY`. Set `CEILING_PROVER` to that address to check it.

```sh
npm run ceiling -- register --cert /tmp/ceiling-cert.json --registry "$REGISTRY" --rpc http://127.0.0.1:18547
CEILING_PROVER_KEY=... npm run ceiling -- register --cert /tmp/ceiling-cert.json \
  --registry "$REGISTRY" --rpc http://127.0.0.1:18547 --broadcast
```

## Tape-out rehearsal

`npm run tapeout` reads the deployer balance and fee and prints the three chip hashes. It accepts `CEILING_DEPLOYER_KEY` or a public `CEILING_DEPLOYER` address. Fork sends require `CEILING_FORK_SEND=1`, a loopback HTTP URL and a pinned Anvil fork. With a public address, Anvil impersonates the address inside the fork. The account that mints NAND must have no contract code: Anvil's first two default accounts carry EIP-7702 delegations on X Layer, and the transistor mint cannot deliver ERC-1155 to them.

```sh
anvil --fork-url https://rpc.xlayer.tech --fork-block-number 77702009 --chain-id 196 --host 127.0.0.1 --port 18547
```

Set the funded fork account and state file, then run the rehearsal from another terminal:

```sh
XLAYER_RPC_URL=http://127.0.0.1:18547 CEILING_FORK_SEND=1 CEILING_FORK_EVAL_CASES=10000 \
  CEILING_DEPLOYER="$FORK_ACCOUNT" CEILING_TAPEOUT_STATE=/tmp/ceiling-fork.json npm run tapeout
```

Use one process per fork account. Keep Anvil running when resuming. The runner simulates each transaction and recovers completed steps from fork events and balances. It writes the processor and circuit IDs to the state file after verification. The default processor name is Ceiling and the default fork check is 32 inputs per chip.

## Mainnet tape-out

`npm run tapeout:mainnet` is a dry run. It reads X Layer, simulates each transaction (`staticCall` and a gas estimate), and prints the fork runner's summary as the first line plus a plan. The plan includes the processor name, the BEM deploy fee, NAND to mint (370 + 383 + 539 = 1,292 for the three default chips), the mint protocol fee, each `TAPEOUT_FEE`, estimated OKB gas, required and actual BEM and OKB balances, chip hashes, and `planHash` (keccak256 of the canonical plan JSON). A dry run does not send. Set `CEILING_DEPLOYER` to the public deployer address, or `CEILING_DEPLOYER_KEY` only in the operator's shell. The key is never printed or written.

```sh
CEILING_DEPLOYER=0xYourAddress npm run tapeout:mainnet
```

A mainnet send needs all three of `--send`, `CEILING_MAINNET_SEND=1`, and `--confirm` set to the dry run's `planHash`. The runner refuses a chain id other than 196, a TapeOut factory other than the pinned address, a non-zero NAND mint price, a deploy fee above 0.15 BEM, or a short BEM or OKB balance. Rehearse on a fork first.

```sh
CEILING_MAINNET_SEND=1 CEILING_DEPLOYER_KEY=... npm run tapeout:mainnet -- --send --confirm <planHash>
```

Set `CEILING_TAPEOUT_STATE` to a path outside this repo. The file is mode 0600 and records public addresses, transaction hashes, and circuit ids. It never contains the key. Completed steps are recovered from the factory and the processor, so a resumed run does not send them again. After the sends, the runner checks `circuitInfo` and compares on-chain `eval` with the local simulator on 10,000 inputs per chip (20 at a time). It then writes `deployments/xlayer-mainnet.json` with `processor`, `circuits`, `netlistHashes`, `txs`, `block`, and the JSON numbers `pricingChip`, `claimsChip`, and `policyChip`. That chip-id record is `deployments/chips.ts` and `deployments/chips.schema.json`. Deploy imports `parseTapeoutChips` and `tapeoutToDeployInput` from `deployments/chips.ts`.

`--fork` runs the same planner against a pinned loopback Anvil fork. A fork send uses the existing guard, `CEILING_FORK_SEND=1` and `http://127.0.0.1`, and writes `deployments/xlayer-fork.json` unless `CEILING_DEPLOYMENTS_FILE` is set. Do not pass `--send` on a fork.

```sh
anvil --fork-url https://rpc.xlayer.tech --fork-block-number 77763195 --chain-id 196 --host 127.0.0.1 --port 18547
XLAYER_RPC_URL=http://127.0.0.1:18547 CEILING_FORK_SEND=1 \
  CEILING_DEPLOYER="$FORK_ACCOUNT" CEILING_TAPEOUT_STATE=/tmp/ceiling-mainnet-fork.json \
  CEILING_DEPLOYMENTS_FILE=/tmp/ceiling-fork-deploy.json \
  npm run tapeout:mainnet -- --fork
```

`--policy <params.json> --name "micro-demo"` adds one policy chip to the same run and mints only the NAND that chip still needs. `deployments/templates.json` holds the confirmed policy templates (`api-buyer`, `social-tipper`, `shopper`, and `micro-demo` for the $20 max mainnet budget). Amounts are USDT cents. The processor name stays `CEILING_CPU_NAME` (default `Ceiling`).

Deploy fee and the per-mint protocol fee are BEM (8 decimals on X Layer) pulled by the factory and the transistor contract. `TAPEOUT_FEE` is native OKB. The live fee is about 0.1 BEM to create the processor, 0.01 BEM per mint call, and 0.0013 OKB per chip, plus gas.

## Mainnet runbook

Public checks, the cover quote, and the status JSON are in [docs/MAINNET_RUNBOOK.md](docs/MAINNET_RUNBOOK.md), including the $20 max mainnet budget mode (`--budget micro`). `insure` prints the quote and does not send. A broadcast is a separate step.

```sh
npm run preflight -- --stage fund --budget micro
npm run insure -- --budget micro --seed-pool 7 --fund 2.5 --limit 600 --certificate <id>
npm run status
```
## Contracts, fork rehearsal and DeWEB app

See [the deployment and rehearsal runbook](contracts/README.md) for Foundry tests, the guarded local-fork deployment and demo, and the single-file app build.
