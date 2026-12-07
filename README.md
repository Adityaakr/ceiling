# Ceiling

Discretionary cover for AI agents, priced from a proof of the most the agent can spend. Insurers can't read an LLM. They can read a chip. This is cover, not a regulated insurance contract.

Built for X Layer TapeOut Accelerate. The deadline is 7 December 2026, 23:59 UTC. The product spec is [docs/PLAN.md](docs/PLAN.md). Chip pinouts are [docs/INTERFACES.md](docs/INTERFACES.md).

Chip amounts are USDT cents. Contract token amounts are 6-decimal base units. 1 cent is 10,000 base units (`Stablecoin.CENT` in `contracts/src/TapeOut.sol`).

## Verify Everything Live in 15 Seconds (`npm run verify:judge`)

Read-only, zero private keys, `$0` spend — independently re-verifies all 7 live X Layer mainnet & ecosystem proofs (TapeOut Processor `#499` & 3 chip netlists, live Z3 SMT **P1–P7** re-proof of mainnet Policy `#3`, `CertificateRegistry.isValid`, `CoverPool` full-reserve solvency, 3-outcome staged attack receipts + `$0.25` Trigger A settlement, TapeKit DeWEB byte-for-byte SHA-256, and live Railway gateway discovery):

```sh
npm ci
npm run verify:judge            # Markdown verdict table (7/7 CHECKS PASSED)
npm run verify:judge -- --json  # Machine-readable JSON for autonomous agents
```

| Live Surface | Link / Path |
| --- | --- |
| Dashboard (Vercel) | [https://ceiling-cover.vercel.app](https://ceiling-cover.vercel.app) |
| DeWEB App (`3.2.499.tape`) | [https://3-2-499.tapekit.org/](https://3-2-499.tapekit.org/) (`x-tape-verified: 1`, SHA-256 `0x697ae37e…`) |
| ChatGPT Dots / MCP Gateway (Railway, `chain` mode) | [https://gateway-production-26d85310.up.railway.app](https://gateway-production-26d85310.up.railway.app) (`/health`, `/openapi.json`, `/llms.txt`, `/.well-known/agent-card.json`, `/.well-known/mcp.json`) |
| Agent & Reviewer Guide | [AGENTS.md](AGENTS.md) · [llms.txt](llms.txt) · [llms-full.txt](llms-full.txt) |
| Installable Multi-Harness Agent Skill | [skills/ceiling/SKILL.md](skills/ceiling/SKILL.md) (`npx skills add Adityaakr/ceiling`, mirrored at `.agents/skills/ceiling/SKILL.md`) |

### Connect ChatGPT Dots, Claude, Codex, or OKX Onchain OS in 3 Steps

1. **Discover live gateway & schema (no auth):** `curl -s https://gateway-production-26d85310.up.railway.app/health` and `/.well-known/agent-card.json` (or `/openapi.json` for OpenAI Actions).
2. **Attach Remote Streamable HTTP MCP:** Point your ChatGPT Dot or MCP client at `https://gateway-production-26d85310.up.railway.app/mcp` with `Authorization: Bearer <CEILING_GATEWAY_TOKEN>` (all 6 tools: `ceiling_status`, `ceiling_certificate`, `ceiling_simulate_pay`, `ceiling_pay`, `ceiling_quote_cover`, `ceiling_list_payments`).
3. **Add standing guardrails & install skill:** Paste [agent/dots/DOT_INSTRUCTIONS.md](agent/dots/DOT_INSTRUCTIONS.md) into your Dot (or install [skills/ceiling/SKILL.md](skills/ceiling/SKILL.md)). Full walkthrough: [agent/dots/README.md](agent/dots/README.md).

## Status on main

| Piece | Status | Where |
| --- | --- | --- |
| Policy, pricing, and claims compilers | On main | `chips/index.ts`, `chips/netlist.ts` |
| Z3 SAT prover (P1–P7), verifier, and gated `register` CLI | On main | `prover/proof.ts`, `prover/cli.ts`, `prover/register.ts` |
| Hardened cover contracts (7 contracts, PR #4 freeze `720b462`) | On main | `contracts/src/` (`CeilingVault`, `VaultFactory`, `CertificateRegistry`, `CoverDesk`, `CoverPool`, `ClaimsDesk`, `FlagRegistry`) |
| Trigger A (2-of-N post-payment flag) and Trigger B (72h refund window + 2-of-3 review) | On main | `contracts/src/ClaimsDesk.sol`, `contracts/src/FlagRegistry.sol` |
| Daily payout breaker (1/7 baseline) and 7-day pause-only guardian | On main | `contracts/src/CoverPool.sol` |
| Flagship landing page, interactive 3-chip simulator, owner app, and in-browser SAT P1–P7 prover | On main | `app/index.html`, `app/src/main.ts`, `app/src/logic.ts`, `app/src/sat.ts` |
| Dual static build (single-file DeWEB HTML + Vercel static mirror) | On main | `app/build.mjs` |
| Agent SDK, MCP server, Onchain OS skill, and staged attack demo agent | On main | `agent/client.ts`, `agent/mcp.ts`, `agent/skill/SKILL.md`, `agent/demo/` |
| Keeper suite (flag, expire, watch, review, reward, flagger) | On main | `api/keeper/` |
| x402 paid cover quote/buy HTTP endpoint | On main | `api/x402/` |
| DeWEB chunked publish CLI and TapeSend encrypted notices | On main | `scripts/deweb-publish.ts`, `api/tapesend/`, `docs/DEWEB.md`, `docs/TAPESEND.md` |
| Mainnet tape-out, deploy, OKLink verify, and micro-cap runbook | Live on X Layer mainnet (chain 196) | `chips/tapeout-mainnet.ts`, `scripts/deploy-mainnet.sh`, `scripts/preflight.ts`, `scripts/insure.ts`, `scripts/status.ts`, `docs/MAINNET_RUNBOOK.md` |
| Full Gate-0 X Layer Anvil fork E2E (`$20` micro-budget flow) | On main | `scripts/e2e.sh` (`npm run e2e:fork`) |
| Submission pack, audit report, video shotlist, X thread, outreach certs | Stamped with live mainnet addresses & OKLink tx hashes | `docs/AUDIT-REPORT.md`, `docs/SUBMISSION.md`, `docs/VIDEO_SHOTLIST.md`, `docs/X_THREAD.md`, `docs/OUTREACH_CERTS.md`, `scripts/fill-submission.ts` |
| Mainnet deployment (`deployments/xlayer-mainnet.json`) | **LIVE on X Layer mainnet** (block `77896421`) | `deployments/xlayer-mainnet.json`, `deployments/xlayer-mainnet-cert.json` |

## Live X Layer Mainnet Deployment (Chain 196)

| Component | Address / Link |
| --- | --- |
| Dashboard (Vercel) | [https://ceiling-cover.vercel.app](https://ceiling-cover.vercel.app) |
| DeWEB App (TapeKit / `.tape`) | [https://3-2-499.tapekit.org/](https://3-2-499.tapekit.org/) (`3.2.499.tape`, container `0x5602D22720F0404C6b41861c34246d1cEBf1f7eC`) |
| ChatGPT Dots / MCP Gateway (Railway, `chain` mode) | [https://gateway-production-26d85310.up.railway.app](https://gateway-production-26d85310.up.railway.app) |
| TapeOut Processor (`Ceiling`, index 499) | [`0x63954A885f8743098F84Ab85eda40592d7545239`](https://www.oklink.com/xlayer/address/0x63954A885f8743098F84Ab85eda40592d7545239) (Pricing `#1`, Claims `#2`, Ultra-micro Policy `#3`) |
| CoverPool | [`0xf4a82F379F3d1c84ce38f3dC6ED22fFa3C5f9746`](https://www.oklink.com/xlayer/address/0xf4a82F379F3d1c84ce38f3dC6ED22fFa3C5f9746) |
| VaultFactory | [`0x60F33d540880BBb48d26de1bd845b62a4545CDeb`](https://www.oklink.com/xlayer/address/0x60F33d540880BBb48d26de1bd845b62a4545CDeb) (impl `0x510F63c0E7Fc04B77332E786b305900C53C8f59C`) |
| CertificateRegistry | [`0xAC049dc7254fFE02036cB9C5c366307B5877022E`](https://www.oklink.com/xlayer/address/0xAC049dc7254fFE02036cB9C5c366307B5877022E) |
| CoverDesk | [`0x2F242d250329b7c98bE55bF1d8d40603cE44B7a1`](https://www.oklink.com/xlayer/address/0x2F242d250329b7c98bE55bF1d8d40603cE44B7a1) |
| FlagRegistry | [`0x72b427D285a40068B9469a4D5f26e07B8140950f`](https://www.oklink.com/xlayer/address/0x72b427D285a40068B9469a4D5f26e07B8140950f) |
| ClaimsDesk | [`0xBC1f52194c0A98c1b240c078B360d851fE547678`](https://www.oklink.com/xlayer/address/0xBC1f52194c0A98c1b240c078B360d851fE547678) |
| Insured Agent Vault (`policyId = 1`) | [`0x5EBCF071905ac3b1dCa24Be91bB66a10AFdA8817`](https://www.oklink.com/xlayer/address/0x5EBCF071905ac3b1dCa24Be91bB66a10AFdA8817) |
| P1–P7 Certificate ID | `0xfcc5d3a26cad2d0668bf2f1cff3f2329a0aa556d920dd18d313d0612b5207fdd` ([register tx](https://www.oklink.com/xlayer/tx/0x766ff93496c256976a67308ba5ca85f32545fe11c72608113fe519283df1dd1d)) |
| Live Staged Attack & Trigger A Claim Settlement | `$5,000` [Held](https://www.oklink.com/xlayer/tx/0xedeb3961714d9fbae5d6d01eeb1214fec51e4e82d955d35d4c5ff2bd62e33c1f) · `$1.50` [Refused](https://www.oklink.com/xlayer/tx/0xd539f53f95c002e50b9997b4845847b4e1a8b4dfbf8457fb8a6745d0606a9039) · `$1.25` [Paid](https://www.oklink.com/xlayer/tx/0xbd06ba66b4d3bc6c14c9ae3dec51aba155c572df6151d1ee07be2a8c08559c6d) · `$0.25` [Settled](https://www.oklink.com/xlayer/tx/0x5c4fd45b335b22d5fcb61a3c0687e97cd2077bfab3e2923b72b8cdee48b9d0f8) |

## Known limits and accepted v1 disclosures

The second security review (synced through PR #4 freeze `720b462`, now merged on `main`) is documented in [docs/AUDIT-REPORT.md](docs/AUDIT-REPORT.md). All High/Medium/Low fixes (`H-01`, `M-01`, `M-04`, `M-05`, `M-06`, `L-03`, `L-05`, `L-06`, `L-07`, `L-09 / P7`) are merged on `main`. The following v1 limitations remain accepted and disclosed:

- **Owner powers sit outside cover.** The owner can `withdraw`, `release` a held payment, `setAgent`, and `setAllowed` (`contracts/src/CeilingVault.sol`). Claims require `Outcome.Paid`. Owner-released payments and owner withdrawals are not covered losses.
- **TapeOut beacon trust.** Live mainnet inspection confirmed TapeOut processor factory `0x1f09DAeFA827f02CBb40967cc91b259763760761` has `isSealed() == false`. Certificates record `circuitImplementation` and `block`, while `CertificateRegistry` does not auto-pause on beacon upgrades in v1.
- **Trigger B timeline.** Trigger B enforces a 72-hour refund window before 2-of-3 reviewer sign-off opens. It is verified by time-warped Foundry unit tests (`contracts/test/Contracts.t.sol`, `contracts/test/FixCheck.t.sol`) and cannot finish end to end on mainnet before the 7 December 2026 deadline. Trigger A is the live mainnet settlement path.
- **Accepted audit items (`M-02`, `M-03`, `L-01`, `L-02`, `L-04`, `L-08`, 2-of-N flagger threshold, event-only `sealedRef`).** See [docs/AUDIT-REPORT.md](docs/AUDIT-REPORT.md) for the exact behaviour and mitigations of each item.

## Quick start and verification

```sh
npm ci
npm run typecheck
npm test
forge build --root contracts
forge test --root contracts --no-match-contract XLayerForkTest
npm run lint:md
```

### Scripts

| Command | Purpose |
| --- | --- |
| `npm run verify:judge` | Independently verify all 7 live X Layer mainnet, Z3 P1–P7, DeWEB SHA-256, and Railway gateway proofs (read-only, `-- --json` supported) |
| `npm run typecheck` | Typecheck root (`tsc --noEmit`) and `agent/` (`tsc --noEmit -p agent`) |
| `npm test` | Run all unit tests across `chips/`, `prover/`, `app/`, `agent/`, `agent/demo/`, `api/keeper/`, `api/x402/`, `api/tapesend/`, and `scripts/` |
| `npm run test:browser` | Run Playwright browser E2E against a local Anvil fork (`app/e2e/fork.test.ts`) |
| `npm run test:x402-fork` | Run x402 fork integration tests (`api/x402/test/fork.test.ts`) |
| `npm run lint:md` | Lint markdown docs with `markdownlint-cli2` |
| `npm run ceiling -- ...` | Compile chips, prove/verify P1–P7 certificates, and register on-chain |
| `npm run tapeout` | Fork tape-out rehearsal (`chips/tapeout.ts`) |
| `npm run tapeout:mainnet` | Guarded mainnet/fork tape-out planner and broadcaster (`chips/tapeout-mainnet.ts`) |
| `npm run preflight` | Preflight balance, contract, and pool checks (`--budget micro` for `$20` max mainnet cap) |
| `npm run insure` | Guarded pool seed, vault create/fund, and cover buy (`--budget micro`) |
| `npm run status` | Read live pool solvency, policy, vault, and payment status JSON |
| `npm run e2e:fork` | Full Gate-0 Anvil X Layer fork E2E (`$20` micro-budget flow end to end) |
| `npm run demo` | Run the staged prompt-injection attack demo (`agent/demo/attack.ts`) |
| `npm run x402` | Start the x402 cover quote/buy HTTP server (`api/x402/src/main.ts`) |
| `npm run keeper:flag` / `expire` / `watch` / `review` / `reward` / `flagger` | Run keeper CLI tools (`api/keeper/`) |
| `npm run deweb` | Publish single-file HTML via DeWEB chunked upload (`scripts/deweb-publish.ts`) |
| `npm run tapesend` / `tapesend:fork` | Send or fork-test encrypted TapeSend notices (`api/tapesend/`) |
| `npm run submission -- <deployment.json>` | Generate `docs/SUBMISSION.md` from a recorded deployment file |

## Chips, prover, and certificates

The compiler and simulator in `chips/index.ts` use TypeScript and typed arrays with no Node dependencies.

```sh
npm run ceiling -- compile policy --out /tmp/ceiling-policy.json
npm run ceiling -- prove --netlist /tmp/ceiling-policy.json --out /tmp/ceiling-local-cert.json
npm run ceiling -- verify /tmp/ceiling-local-cert.json --netlist /tmp/ceiling-policy.json
```

`compile` also accepts `pricing` and `claims`. Use `--params` with the policy's seven integer constants to override the defaults. The CLI emits a certificate only when all seven properties **P1–P7** are proven (including **P7**: `pay => amount <= holdAbove`).

To certify a deployed policy, supply `VaultFactory.vaultCodehash()`:

```sh
npm run ceiling -- prove "$PROCESSOR" "$CIRCUIT_ID" --vault-codehash "$VAULT_CODEHASH" --out /tmp/ceiling-cert.json
npm run ceiling -- verify /tmp/ceiling-cert.json --vault-codehash "$VAULT_CODEHASH"
```

### Three ways to verify a certificate

1. **In-browser SAT re-check:** Open the web app (`app/index.html` built via `app/build.mjs`), click **Verify P1–P7 in browser** (powered by `app/src/sat.ts`, zero external assets), and run live CDCL SAT proofs over the policy netlist directly in the browser.
2. **CLI Z3 verifier:** `npm run ceiling -- verify` re-proves P1–P7 against the local netlist or on-chain bytecode at the certificate's block.
3. **On-chain challenge:** `CertificateRegistry.challenge(bytes32,uint256)` evaluates the chip on-chain and slashes the prover bond if any breaking input exists.

`register` signs `CertificateRegistry.certificateId` and requires explicit broadcast guards: loopback Anvil fork (`--broadcast`), or on chain ID 196 mainnet all three of `--send`, `CEILING_MAINNET_SEND=1`, and `--confirm <certId>`.

## Flagship web app, DeWEB bundle, and Vercel mirror

`app/build.mjs` compiles `app/src/main.ts`, `app/src/logic.ts`, and the zero-dependency CDCL SAT solver `app/src/sat.ts` into:

- A pure single-file **DeWEB HTML** bundle (zero external requests, under 160 KB) containing the flagship landing page, live 3-chip simulator, in-browser P1–P7 SAT prover, and full owner app (vault, quote, buy, deposit, file claim, settle).
- An optional **Vercel static mirror** (`--vercel [distDir]`) containing `index.html`, `og-card.svg`, and `vercel.json` with OpenGraph/Twitter cards and security headers.

```sh
node app/build.mjs deployments/xlayer-fork.example.json /tmp/ceiling.html --vercel /tmp/ceiling-vercel
```

## Mainnet tape-out and `$20` max-budget micro-cap flow

The complete mainnet tape-out, deploy, verify, and cover runbook lives in [docs/MAINNET_RUNBOOK.md](docs/MAINNET_RUNBOOK.md) and [deployments/README.md](deployments/README.md). Confirmed policy templates (`api-buyer`, `social-tipper`, `shopper`, and `micro-demo` for the `$20` max mainnet budget) live in `deployments/templates.json`.

- **Gate-0 fork rehearsal (one command, `$0` spend):** `npm run e2e:fork` spins up a pinned loopback Anvil fork of X Layer (chain 196), funds actors to the exact `$20` micro-budget (`0.10` OKB + `0.15` BEM deployer, `$10` USDT0 owner), tapes out all 3 chips (`pricing`, `claims`, `micro-demo` policy), deploys all 7 hardened contracts via `DeployMainnet.s.sol`, proves and registers P1–P7, seeds a `$7` USDT0 pool, creates and funds a `$2.50` vault, buys `$6` cover for `$0.50`, stages 3 payments (`$5,000` Held, `$2.20` Refused, `$2.00` Paid), confirms a 2-of-2 flag, settles Trigger A returning `$1.00` to the vault, and verifies `npm run status` solvency.
- **Mainnet dry-run commands (no broadcast):**

```sh
CEILING_DEPLOYER=0xYourAddress npm run tapeout:mainnet
npm run preflight -- --stage fund --budget micro
npm run insure -- --budget micro --seed-pool 7 --fund 2.5 --limit 600 --certificate <id>
npm run status
```

Every mainnet broadcast requires all three guards (`--send`, `CEILING_MAINNET_SEND=1`, and `--confirm <planHash>`).

## Agent SDK, MCP, keepers, x402, DeWEB, and TapeSend

- **Agent SDK, MCP, and Onchain OS skill:** See [agent/README.md](agent/README.md) and [agent/skill/SKILL.md](agent/skill/SKILL.md).
- **Staged prompt-injection demo:** See [agent/demo/README.md](agent/demo/README.md) (`npm run demo`).
- **Keepers:** See [api/keeper/README.md](api/keeper/README.md).
- **x402 cover endpoint:** See [api/x402/README.md](api/x402/README.md) (`npm run x402`).
- **DeWEB publish & TapeSend notices:** See [docs/DEWEB.md](docs/DEWEB.md) and [docs/TAPESEND.md](docs/TAPESEND.md).

## Submission pack and addresses

- [docs/AUDIT-REPORT.md](docs/AUDIT-REPORT.md) — security review synced to PR #4 freeze `720b462` and accepted v1 disclosures.
- [docs/SUBMISSION.md](docs/SUBMISSION.md) — generated submission draft (`npm run submission -- <deployment.json>` refuses placeholder records).
- [docs/VIDEO_SHOTLIST.md](docs/VIDEO_SHOTLIST.md) — three-minute capture script.
- [docs/X_THREAD.md](docs/X_THREAD.md) — X Growth launch thread draft.
- [docs/OUTREACH_CERTS.md](docs/OUTREACH_CERTS.md) — external TapeOut certificate outreach notes.
- [deployments/xlayer-mainnet.example.json](deployments/xlayer-mainnet.example.json) & [deployments/xlayer-fork.example.json](deployments/xlayer-fork.example.json) — deployment record shapes (fixture addresses are never mainnet).
