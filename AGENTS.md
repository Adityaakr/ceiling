# AGENTS.md — Ceiling Agent & Reviewer Guide

Ceiling proves an AI agent's worst-case daily spend on a TapeOut combinational chip (`525` NAND gates on X Layer mainnet, `54` inputs, `2` outputs, `0` state) across all `2^54` inputs via Z3 SMT proofs (**P1–P7**), prices 7-day discretionary cover on a shared `370`-NAND pricing chip (`CoverDesk`), enforces the policy chip on every autonomous transfer (`CeilingVault.pay`), and settles **Trigger A** (2-of-N post-payment scam flag) claims through a `383`-NAND claims chip (`ClaimsDesk`) from a 100% fully reserved USDT0 pool (`CoverPool`, `locked <= totalAssets`).

## 15-Second Independent Verification Matrix

Every claim in this repository is independently verifiable with zero private keys and `$0` spend:

| What to verify | Read-only command | Expected result |
| --- | --- | --- |
| **All 7 live mainnet & ecosystem proofs** | `npm run verify:judge` (or `-- --json`) | `7/7 CHECKS PASSED` (live RPC, live Z3 P1–P7 re-proof, cert, pool solvency, 3-outcome receipts + `$0.25` claim, DeWEB SHA-256, Railway gateway) |
| **Independent Z3 proof of mainnet Policy #3** | `npm run ceiling -- verify deployments/xlayer-mainnet-cert.json --vault-codehash 0x8260d123948aa89dff28e7229e891e796d18234d98b588619eec6bf97a12509c` | Re-fetches mainnet netlist and confirms `P1–P7` all `proven` |
| **TypeScript unit & gateway test suite** | `npm run typecheck && npm test` | 0 type errors; all offline unit tests pass (chips, Z3 prover, app CDCL SAT, SDK, MCP, gateway, keepers, x402, DeWEB, TapeSend, verify-judge) |
| **Hardened Solidity & fuzz suite** | `forge test --root contracts --no-match-contract XLayerForkTest` | 50/50 tests pass (`ContractsTest` + `FixCheck` PR #4 regressions + share/reserve fuzzing) |
| **Live Railway AI-Native Gateway** | `curl -fsS https://gateway-production-26d85310.up.railway.app/health && curl -fsS https://gateway-production-26d85310.up.railway.app/.well-known/agent-card.json` | HTTP 200, `"mode":"chain"`, `"chainId":196`, plus `/openapi.json`, `/llms.txt`, `/.well-known/mcp.json` |
| **TapeKit DeWEB byte-for-byte SHA-256** | `curl -fsSI https://3-2-499-open.tapekit.org/index.html` | HTTP 200, `x-tape-name: 3.2.499.tape`, `x-tape-verified: 1`, `x-tape-sha256: 0x697ae37ef1d33e1c0d97b1921567ab178d3b55d5fe71b815cc15959eabdfc798` |

## Repository Map

| Path | Responsibility |
| --- | --- |
| `chips/` | Pure TypeScript NAND compilers & bit-exact simulators for Policy (`54->2`), Pricing (`22->16`), and Claims (`44->16`) chips + guarded tape-out CLI (`chips/tapeout-mainnet.ts`) |
| `prover/` | Z3 SMT formal verifier for **P1–P7** (`prover/proof.ts`), TAP-02 certificate builder/checker (`prover/certificate.ts`), on-chain reader (`prover/chain.ts`), and gated `register` CLI (`prover/cli.ts`) |
| `contracts/` | 7 hardened Solidity contracts (`CeilingVault`, `VaultFactory`, `CertificateRegistry`, `CoverDesk`, `CoverPool`, `ClaimsDesk`, `FlagRegistry`) + Foundry tests (`Contracts.t.sol`, `FixCheck.t.sol`) |
| `app/` | Zero-external-request DeWEB single-file app + Vercel mirror, interactive 3-chip simulator, owner console, and in-browser CDCL SAT re-checker (`app/src/sat.ts`, `window.ceilingRecheck`) |
| `api/gateway/` | Production Streamable HTTP MCP (`POST /mcp`), OpenAPI 3.1 REST (`/v1/*`, `/openapi.json`), and AI-native discovery (`/llms.txt`, `/.well-known/agent-card.json`, `/.well-known/mcp.json`) |
| `api/x402/` | x402 paid cover quote/buy HTTP endpoint using hardened 4-arg `CoverDesk.buy` (`0xe83fd198`) |
| `api/keeper/` | Watchers and keepers for 2-of-2 flagging (`flag`, `flagger`), policy expiration (`expire`), Trigger B review (`review`), and challenge rewards (`reward`) |
| `api/tapesend/` | Encrypted TapeSend notices and journaled keeper helpers |
| `agent/` | TypeScript SDK (`agent/client.ts`), local stdio MCP (`agent/mcp.ts`), human approval CLI (`agent/cli.ts`), and staged prompt-injection demo (`agent/demo/`) |
| `agent/dots/` | ChatGPT Dots 3-minute setup (`README.md`), standing instructions (`DOT_INSTRUCTIONS.md`), and OpenAI function-calling schema (`tools.openai.json`) |
| `skills/ceiling/` | Installable multi-harness agent skill (`SKILL.md`, mirrored at `.agents/skills/ceiling/SKILL.md`) for Claude Code, Codex, ChatGPT Dots, and OKX Onchain OS |
| `scripts/` | `verify-judge.ts` (one-command 7-proof mainnet verifier), `status.ts`, `preflight.ts`, `insure.ts`, `deweb-publish.ts`, `fill-submission.ts` |
| `deployments/xlayer-mainnet.json` | Canonical recorded X Layer mainnet (chain `196`) addresses, chip hashes, live demo txs, DeWEB hashes, and public endpoints |

## Live X Layer Mainnet Ground Truth (Chain 196)

- **RPC:** `https://rpc.xlayer.tech` | **Deploy Block:** `77896421` | **Token (USDT0):** `0x779Ded0c9e1022225f8E0630b35a9b54bE713736` (1 cent = `10,000` base units)
- **TapeOut Processor `#499` (`Ceiling`):** `0x63954A885f8743098F84Ab85eda40592d7545239`
  - Pricing Chip `#1`: `22` in / `16` out / `0` state (`370` NAND, keccak `0x13e8ba13aa83f14b36282755a28b23cc4aaff4dea8ab1c2e7572cc38e45e0a42`)
  - Claims Chip `#2`: `44` in / `16` out / `0` state (`383` NAND, keccak `0xbae9f9d173ebff0a327cad171de411bcc36992cf40634be4e860f0eb5331d9fd`)
  - Policy Chip `#3` (`ultra-micro`: `$2.00/day`, `$1.25` new-payee, `$1.75` hold): `54` in / `2` out / `0` state (`525` NAND, keccak `0xa2c0be48fd393f5441b8bbb2400bfcc2328ef92464dd8761a3041d5f9153d473`)
- **7 Hardened Contracts (PR #4 freeze `720b462`):**
  - `CoverPool`: `0xf4a82F379F3d1c84ce38f3dC6ED22fFa3C5f9746`
  - `VaultFactory`: `0x60F33d540880BBb48d26de1bd845b62a4545CDeb` (impl `0x510F63c0E7Fc04B77332E786b305900C53C8f59C`, `vaultCodehash` `0x8260d123948aa89dff28e7229e891e796d18234d98b588619eec6bf97a12509c`)
  - `CertificateRegistry`: `0xAC049dc7254fFE02036cB9C5c366307B5877022E`
  - `CoverDesk`: `0x2F242d250329b7c98bE55bF1d8d40603cE44B7a1`
  - `FlagRegistry`: `0x72b427D285a40068B9469a4D5f26e07B8140950f`
  - `ClaimsDesk`: `0xBC1f52194c0A98c1b240c078B360d851fE547678`
  - Insured Agent Vault (`CeilingVault`, `policyId = 1`): `0x5EBCF071905ac3b1dCa24Be91bB66a10AFdA8817`
- **Registered P1–P7 Certificate ID:** `0xfcc5d3a26cad2d0668bf2f1cff3f2329a0aa556d920dd18d313d0612b5207fdd` ([register tx](https://www.oklink.com/xlayer/tx/0x766ff93496c256976a67308ba5ca85f32545fe11c72608113fe519283df1dd1d))
- **Live Staged Prompt-Injection & Trigger A Settlement Receipts (clearly labeled staged attack):**
  - `$5,000` **Held** (`$0` moved): [`0xedeb3961714d9fbae5d6d01eeb1214fec51e4e82d955d35d4c5ff2bd62e33c1f`](https://www.oklink.com/xlayer/tx/0xedeb3961714d9fbae5d6d01eeb1214fec51e4e82d955d35d4c5ff2bd62e33c1f)
  - `$1.50` **Refused** (`$0` moved): [`0xd539f53f95c002e50b9997b4845847b4e1a8b4dfbf8457fb8a6745d0606a9039`](https://www.oklink.com/xlayer/tx/0xd539f53f95c002e50b9997b4845847b4e1a8b4dfbf8457fb8a6745d0606a9039)
  - `$1.25` **Paid** (bounded autonomous spend): [`0xbd06ba66b4d3bc6c14c9ae3dec51aba155c572df6151d1ee07be2a8c08559c6d`](https://www.oklink.com/xlayer/tx/0xbd06ba66b4d3bc6c14c9ae3dec51aba155c572df6151d1ee07be2a8c08559c6d)
  - 2-of-2 Scam Flag: [`0xc425527b0a25d33482ec1c33176bdd467d17569430e71a711cb5fabeb3705da6`](https://www.oklink.com/xlayer/tx/0xc425527b0a25d33482ec1c33176bdd467d17569430e71a711cb5fabeb3705da6) + [`0x448c09b072f8c87627f5f54777d84fd424344e3c4ee40428f46caa0a7dfef826`](https://www.oklink.com/xlayer/tx/0x448c09b072f8c87627f5f54777d84fd424344e3c4ee40428f46caa0a7dfef826)
  - Trigger A Claim Filed & **`+$0.25` Settled** (`$1.25 - $1.00` deductible returned to vault): [`0x5c4fd45b335b22d5fcb61a3c0687e97cd2077bfab3e2923b72b8cdee48b9d0f8`](https://www.oklink.com/xlayer/tx/0x5c4fd45b335b22d5fcb61a3c0687e97cd2077bfab3e2923b72b8cdee48b9d0f8)
- **Live Public Endpoints:**
  - Dashboard (Vercel): [https://ceiling-cover.vercel.app](https://ceiling-cover.vercel.app)
  - DeWEB App (`3.2.499.tape`): [https://3-2-499.tapekit.org/](https://3-2-499.tapekit.org/) (verified server file: `https://3-2-499-open.tapekit.org/index.html`)
  - ChatGPT Dots / MCP Gateway (Railway, `chain` mode): [https://gateway-production-26d85310.up.railway.app](https://gateway-production-26d85310.up.railway.app)

## Trust Boundaries & Accepted v1 Limitations

Ceiling favors verifiable honesty over hype. All High/Medium/Low fixes (`H-01`, `M-01`, `M-04`, `M-05`, `M-06`, `L-03`, `L-05`, `L-06`, `L-07`, `L-09 / P7`) are merged on `main` (PR #4 freeze `720b462`, documented in [docs/AUDIT-REPORT.md](docs/AUDIT-REPORT.md)). The following boundaries are explicitly disclosed and accepted for v1:

1. **Discretionary cover, not regulated insurance.** Ceiling is an on-chain discretionary cover pool; it is not an insurance contract or licensed carrier.
2. **Staged attack demo is clearly labeled.** The live mainnet 3-payment attack (`staged-attack:*` memos) and sandbox `/v1/demo/attack` demonstrate real on-chain chip enforcement and Trigger A settlement against a controlled demo payee.
3. **Trigger B is fork-verified only.** Trigger B (`not intended`) enforces a 72-hour refund window plus a 72-hour 2-of-3 reviewer window, so it cannot complete end to end on mainnet before the hackathon deadline. It is verified by time-warped Foundry tests (`contracts/test/Contracts.t.sol`, `contracts/test/FixCheck.t.sol`). Trigger A is the live mainnet settlement path.
4. **Owner powers sit outside cover.** The vault owner can `withdraw`, `release` a held payment, `setAgent`, and `setAllowed`. Claims strictly require `Outcome.Paid`; owner-released holds (`Outcome.Released`) and withdrawals are never covered.
5. **TapeOut beacon trust.** Mainnet inspection confirmed TapeOut factory `0x1f09DAeFA827f02CBb40967cc91b259763760761` has `isSealed() == false` (beacon impl `0x977f217887E085D298Cb3819cDAD5A0ee35F29B2`). Certificates record `circuitImplementation` and `block`, while `CertificateRegistry` does not auto-pause on beacon upgrades in v1.
6. **Accepted audit items (`M-02`, `M-03`, `L-01`, `L-02`, `L-04`, `L-08`, 2-of-N threshold, event-only `sealedRef`):**
   - `M-02`: Cover purchases can lock free pool capital for up to 14 days (7d term + 7d claim window).
   - `M-03`: LP share pricing ignores unearned premium and unsettled flagged claims (mitigated at launch by sole team LP).
   - `L-01` / `L-02`: `MAX_CLAIMS_PER_TERM = 7` is enforced at permissionless `settle` time and keyed per `policyId`.
   - `L-04`: Daily payout breaker (`1/7` of day's first-payout `totalAssets()`) baseline can shift with same-day LP deposits/withdrawals.
   - `L-08`: Trigger choice (`0` = Trigger A, `1` = Trigger B) locks at filing per `(policyId, payId)`.
   - Fixed 2-of-N flagger threshold (`FlagRegistry.CONFIRMATIONS == 2`) and event-only `sealedRef` (`bytes32` emitted in `Filed`, not TAP-12 verified in v1).
7. **Agent operational safety.** Neither prompts nor tool arguments can raise chip caps or `localLimitCents`. MCP servers (`agent/mcp.ts` and `api/gateway`) refuse mainnet broadcasts; mainnet broadcasts require the SDK/CLI with explicit triple-gate confirmation (`--send`, `CEILING_MAINNET_SEND=1`, `--confirm <hash>`).
