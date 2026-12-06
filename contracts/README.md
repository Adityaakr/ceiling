# Ceiling contracts

The vault clones, certificate registry, cover desk, pool, claims desk and flag registry use the [v1 chip interfaces](../docs/INTERFACES.md). Contract token amounts use six-decimal USDT0 base units. Chip amounts, quotes and cover limits use whole USDT cents. Vault payments and recorded refunds require whole cents. The factory's `vaultCodehash()` is the clone runtime hash to pass to the proof CLI.

Cover lasts seven days. The pool reserves the remaining limit for an additional seven days so a flag can arrive up to seven days after a late-term payment. Anyone can release the remaining reserve with `expire` when that claim window closes. The pool accepts Trigger A claims only. A policy can settle at most `ClaimsDesk.MAX_CLAIMS_PER_TERM` (7) claims. `CoverPool.payClaim` pays while today's settled amount is still under one seventh of the assets recorded at the first payout of that UTC day (`DAILY_PAYOUT_DIVISOR`). The payout that crosses the share is paid in full; later payouts revert with `Payout breaker` until the next UTC day. Deposits, withdrawals of free capital, and cover locks continue while payouts are paused. `dailyPayoutCap` reports the current share. Partial refunds reduce the loss at settlement. Recorded refunds arriving later return excess reimbursement to the pool without restoring the policy limit. Direct token transfers to a vault do not update payment records. `setAgent` and vault creation reject the zero address.

The registry trusts its configured prover for publication and permits anyone to challenge a registered certificate. The prover can call `register` directly or sign the EIP-191 message for the returned `certificateId(cert)`. The registration bond is denominated in native OKB. A successful challenger can withdraw that bond using `withdrawReward`. Deploys pin the processor, pricing chip and claims chip. Assess the processor's circuit implementation and control of its beacon before a live launch.

## Tests

Install Foundry and run `forge test --root contracts` for the unit and fuzz suites. Build the three netlists with the chip CLI and set the fork test environment to test the real TapeOut processor and USDT0. Fork tests publish the compiled Ceiling netlists to the Latch processor on the fork. They mutate test balances on the fork and transfer through the live token bytecode.

```sh
for chip in policy pricing claims; do
  npm run ceiling -- compile "$chip" --out "/tmp/ceiling-$chip.json"
done
export CEILING_POLICY_HEX="$(jq -r .netlist /tmp/ceiling-policy.json)"
export CEILING_PRICING_HEX="$(jq -r .netlist /tmp/ceiling-pricing.json)"
export CEILING_CLAIMS_HEX="$(jq -r .netlist /tmp/ceiling-claims.json)"
forge test --root contracts --match-contract XLayerForkTest \
  --fork-url https://rpc.xlayer.tech --fork-block-number 77763195
```

## Deploy and rehearse on a fork

1. Start a pinned loopback X Layer fork and follow the [chip tape-out rehearsal](../README.md#tape-out-rehearsal). The Foundry wrapper requires a loopback Anvil fork with chain ID 196. Give fork actors OKB and give the demo owner at least 221.09 USDT0 on the fork. Use distinct deployer and owner addresses. For a rehearsal without keys, impersonate the public addresses on Anvil and use `CEILING_FORK_UNLOCKED=1` when sending.
2. Export `XLAYER_RPC_URL`, `CEILING_USDT0` (X Layer USDT0 is `0x779Ded0c9e1022225f8E0630b35a9b54bE713736`), `CEILING_PROCESSOR`, `CEILING_PRICING_CHIP`, `CEILING_CLAIMS_CHIP`, `CEILING_TREASURY`, `CEILING_PROVER` and `CEILING_FLAGGER`. Set the signer using `CEILING_DEPLOYER_KEY` or the impersonated `CEILING_DEPLOYER` address. Set `CEILING_CERT_BOND` in wei if the demo should post an OKB challenge bond. It defaults to zero. Set `FOUNDRY_BROADCAST` to a private directory outside the repo for the rehearsal journal.
3. Run `contracts/script/local-fork.sh deploy` to simulate. To execute the same sequence on the fork, run it with `CEILING_FORK_SEND=1`. Retain Foundry's transaction journal. If a local send was interrupted, rerun with `CEILING_FORK_SEND=1 CEILING_FORK_RESUME=1` against the same fork and actors. After deployment, pass the returned `CEILING_POOL` for configuration validation on rerun.
4. Read `CoverDesk.factory()` and `VaultFactory.vaultCodehash()`. Use the proof CLI against the fork processor and demo policy chip to write and independently verify the JSON proof using that hash. Set `CEILING_CERT_JSON_HASH` to the Keccak-256 of the exact file bytes and `CEILING_POLICY_CHIP` to the policy chip ID.
5. Set `CEILING_DEMO_PAYEE` to a separate fork address and `CEILING_DEMO_EVIDENCE` to the hash of the staged evidence. The demo uses the same fork address for the owner, prover and flagger. Set the owner and agent through `CEILING_OWNER_KEY` and `CEILING_AGENT_KEY` or their impersonated `CEILING_OWNER` and `CEILING_AGENT` addresses. Run `contracts/script/local-fork.sh rehearse`, then set `CEILING_FORK_SEND=1` for fork execution. The script seeds 200 USDT0, buys $140 of cover for $1.09, checks one payment was refused, pays $5 to the staged payee, flags the payee and settles $4 back to the vault. Use the same Foundry resume procedure for a partial send. Once complete, export the returned `CEILING_VAULT` and `CEILING_POLICY_ID` to rerun against the existing demo.
6. To build the DeWEB page, create a deployment JSON containing `chainId` (196), `token`, `processor`, `factory`, `registry`, `cover`, `claims` and `pool`. Run `node app/build.mjs deployment.json /tmp/ceiling.html`. The result embeds its deployment addresses, CSS and wallet client in one HTML file. Open it with an EIP-1193 wallet connected to the rehearsal fork. Set `fork: true` in the deployment JSON to label the rehearsal build. An optional public, browser-accessible `readRpc` URL enables quote, certificate and pool reads without a wallet. The certificate form reads metadata and the proof hash. Use the CLI to rerun the proof.

For a live launch the funding estimate in the plan is 0.15 OKB, 0.2 BEM and about 250 USDT0 on X Layer, with a dedicated deployer and separate owner, agent and prover/flagger roles. An OKX API key is required only for the optional x402 facilitator. This runbook's scripts target the fork.
