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

`compile` also accepts `pricing` and `claims`. Use `--params` with the policy's seven integer constants to override the demo defaults when compiling and proving. The CLI reports packed counterexamples when any property fails and emits a certificate only when P1–P6 are all proven. Local certificates use chain ID zero.

To certify a deployed policy, supply the expected vault implementation code hash and optionally a block. Verification fetches the circuit again at the certificate's block and checks it against the independently supplied vault hash.

```sh
npm run ceiling -- prove "$PROCESSOR" "$CIRCUIT_ID" --vault-codehash "$VAULT_CODEHASH" --out /tmp/ceiling-cert.json
npm run ceiling -- verify /tmp/ceiling-cert.json --vault-codehash "$VAULT_CODEHASH"
```

Use `--rpc` or `XLAYER_RPC_URL` for an archive RPC or a fork. The certificate proves chip properties. The daily ceiling also depends on vault packing, counter resets and the vault executing autonomous transfers only when the policy returns `pay`.

## Tape-out rehearsal

`npm run tapeout` reads the deployer balance and fee and prints the three chip hashes. It accepts `CEILING_DEPLOYER_KEY` or a public `CEILING_DEPLOYER` address. Fork sends require `CEILING_FORK_SEND=1`, a loopback HTTP URL and a pinned Anvil fork. With a public address, Anvil impersonates the address inside the fork.

```sh
anvil --fork-url https://rpc.xlayer.tech --fork-block-number 77702009 --chain-id 196 --host 127.0.0.1 --port 18547
```

Set the funded fork account and state file, then run the rehearsal from another terminal:

```sh
XLAYER_RPC_URL=http://127.0.0.1:18547 CEILING_FORK_SEND=1 CEILING_FORK_EVAL_CASES=10000 \
  CEILING_DEPLOYER="$FORK_ACCOUNT" CEILING_TAPEOUT_STATE=/tmp/ceiling-fork.json npm run tapeout
```

Use one process per fork account. Keep Anvil running when resuming. The runner simulates each transaction and recovers completed steps from fork events and balances. It writes the processor and circuit IDs to the state file after verification. The default processor name is Ceiling and the default fork check is 32 inputs per chip.

## TapeSend notices

Public notices for a new payee, cover bought, and a claim settled are described in [docs/TAPESEND.md](docs/TAPESEND.md). The default sender is the site container. A dedicated 4-NAND notices chip is optional and costs 0.08 OKB to open; that spend is not made here. Commands dry-run unless a fork or mainnet send is explicitly armed. A mainnet send needs `CEILING_MAINNET_SEND=1`, `--send`, and `--confirm` of the dry-run hash.

```sh
npm run tapesend -- chip
XLAYER_RPC_URL=https://rpc.xlayer.tech npm run tapesend -- discover
```

`discover` is read-only. `plan` and `notify` need a real agent chip and Ceiling's sender circuit; without `--send` they only simulate. The hub proxy's implementation is no longer the one TapeKit accepts, so strict clients may show `hub-changed`. TAP-12 has no claim kind; Ceiling's later "not intended" record is a promise profile, and an approval reveals the sealed evidence.

## Contracts, fork rehearsal and DeWEB app

See [the deployment and rehearsal runbook](contracts/README.md) for Foundry tests, the guarded local-fork deployment and demo, and the single-file app build.
