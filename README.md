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

## REF cells

REF is opt-in. `npm run tapeout:cells` tapes out the 16-bit adder and the comparators once, and `npm run tapeout -- --policy-ref params.json` builds one policy chip from those cells. Default `compile policy` stays the flat netlist.

On Ceiling's own processor the NAND mint price is 0 and the only fee is 0.01 BEM per mint call (spec), not per NAND. So REF saves almost no money. It reduces burned transistors per agent (about 540 NAND to a few dozen) and shrinks the stored netlist. It increases `pay()` eval gas: estimate for a REF policy = 2 adder16 + 5 le16 + 2 le5 = 1,082 closure gates + ~30 glue + 9 REF calls = about 47k + 2.4k*1,112 + 9*35k = ~3.0M gas vs ~1.3M for today's flat 539-NAND chip. At 0.02 gwei that is ~0.00006 OKB, still negligible. The value is composability, one-time proofs of the cells, and the TAP-02 story. Default chips stay flat; REF is opt-in per policy chip.

Measured on an Anvil fork of X Layer at block 77,763,195, a successful `vault.pay` of the demo policy cost 1,466,300 gas for the flat 539-NAND chip and 3,346,907 gas for the REF chip. Both figures are the pay-call frame, including the USDT0 transfer. The built REF chip has 28 top-level NAND gates and a closure of 1,110 gates. REF stays under 4,000,000 gas, and it is not the default. See [docs/REF.md](docs/REF.md).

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

## Contracts, fork rehearsal and DeWEB app

See [the deployment and rehearsal runbook](contracts/README.md) for Foundry tests, the guarded local-fork deployment and demo, and the single-file app build.
