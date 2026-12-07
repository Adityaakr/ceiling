# Ceiling

Ceiling gives AI agents a USDT0 spending account with provable limits and optional seven-day discretionary cover. It is built for treasury operators who fund agents, developers who connect agents to paid services, and reviewers who need to verify the maximum a delegated agent can spend.

An agent that reads invoices, web pages, or tool results can mistake malicious instructions for a legitimate payment request. Once it has access to a spending key, a prompt alone cannot enforce a budget. Ceiling holds funds in a vault on X Layer and evaluates a TapeOut policy circuit in the same transaction as each agent payment. A reviewer can fetch the deployed circuit, reproduce the spending proof, and trace decisions to on-chain receipts.

[Live dashboard](https://ceiling-cover.vercel.app/) · [TapeKit DeWEB app](https://3-2-499.tapekit.org/) · [Mainnet deployment record](deployments/xlayer-mainnet.json) · [Judge walkthrough](#judge-walkthrough)

## How an operator uses Ceiling

1. **Set the spending policy.** Choose the per-payment and daily caps, tighter caps for unapproved payees, a hold threshold, and the UTC hours when payments are allowed. Ceiling compiles the parameters into a TapeOut NAND circuit. For a live setup, the operator deploys the circuit, proves and registers its certificate, and creates and funds a vault bound to that circuit. The owner manages the allowlist and designates the agent address. [Policy templates](deployments/templates.json) · [Operator runbook](docs/MAINNET_RUNBOOK.md)
2. **Connect the agent.** For a compatible tool client, configure the Streamable HTTP MCP gateway or the OpenAPI REST interface. The agent can inspect the vault and certificate, dry-run a payment, and read outcomes. An authorized agent signer can submit mainnet payments through the guarded SDK/CLI path. The vault retains custody of the USDT0. [Gateway guide](api/gateway/README.md) · [SDK and local MCP](agent/README.md)
3. **Review the decision.** A simulation previews the outcome with zero funds moved. On-chain, **Paid** transfers USDT0 and updates the vault's daily counters, **Held** records a request for owner review with zero USDT0 transferred, and **Refused** records a decline with zero USDT0 transferred. An owner can separately release a held payment. [Vault contract](contracts/src/CeilingVault.sol)

```mermaid
flowchart TD
    accTitle: Vault payment decisions
    accDescr: The vault runs the policy chip before transferring USDT0. Paid transfers funds and updates spend counters. Held and Refused move no USDT0.
    request["Authorized agent requests payment"] --> vault["Vault packs amount, spend counters,<br/>payee approval and UTC hour"]
    vault --> decision{"Policy chip result"}
    decision -->|Pay| paid["Paid<br/>Transfer and count spend"]
    decision -->|Hold| held["Held<br/>Owner review, no transfer"]
    decision -->|Otherwise| refused["Refused<br/>Decline, no transfer"]
```

The flow starts with a valid agent request. The vault checks the caller, recipient and whole-cent amount, resets spend counters at the UTC day boundary, and records the outcome atomically with any transfer. A failed token transfer reverts that transaction. Tool amounts are integer USDT cents. One cent equals 10,000 USDT0 base units.

## Architecture

![Three-chip architecture. CeilingVault consults Policy chip #3 for each payment. CoverDesk uses certified limits and Pricing chip #1 to quote a premium. ClaimsDesk uses payment and flag evidence with Claims chip #2 to calculate a payout. CoverPool reserves the cover limit and pays eligible claims to the vault.](docs/ceiling-architecture.svg)

[Editable Excalidraw source](docs/ceiling-architecture.excalidraw) · [System design](docs/PLAN.md) · [Chip interfaces and bit layouts](docs/INTERFACES.md) · [Contract guide](contracts/README.md)

**Proof and enforcement.** The deployed Policy chip #3 is a combinational circuit of 525 NAND gates, with 54 input bits, two output bits and zero internal state. The vault supplies the current state on each call. Z3 searches for a counterexample to each of P1–P7 across all 2⁵⁴ input combinations. The properties bound the per-payment cap (P1), daily cap (P2), unapproved-payee daily and per-payment caps (P3 and P4), and UTC operating window (P5). They also prove that pay and hold cannot both be set (P6) and a payment above the hold threshold cannot be paid (P7). The certificate identifies the netlist and expected vault code hash. The proof covers the circuit's decisions for its inputs. The vault and live TapeOut implementation determine how those inputs are supplied and evaluated. [Z3 proof](prover/proof.ts) · [Recorded certificate](deployments/xlayer-mainnet-cert.json) · [Certificate registry](contracts/src/CertificateRegistry.sol)

**Pricing and reserves.** CoverDesk uses the registered spending limits, requested cover limit and 370-gate Pricing chip #1 to quote a seven-day premium. On purchase, CoverDesk verifies that the vault matches the certificate and CoverPool reserves the full cover limit in USDT0. The pool enforces `locked <= totalAssets`. Cover is optional and applies to eligible in-term agent payments to unapproved payees, subject to the contract terms, deductible and payout limits. [CoverDesk](contracts/src/CoverDesk.sol) · [CoverPool](contracts/src/CoverPool.sol)

**Claims.** Under Trigger A, two authorized flaggers confirm a scam flag after the payment. The vault owner files a claim and ClaimsDesk checks the payment, term and flag. The 383-gate Claims chip #2 calculates the eligible payout and the pool pays it back to the vault. Ceiling provides on-chain discretionary cover. Owner withdrawals and owner-released holds fall outside its scope. [ClaimsDesk](contracts/src/ClaimsDesk.sol) · [FlagRegistry](contracts/src/FlagRegistry.sol) · [Security review and accepted limitations](docs/AUDIT-REPORT.md)

## Staged mainnet demonstration

The team ran a **controlled prompt-injection scenario on X Layer mainnet (chain 196)** using a designated demo payee. These are real transactions with staged inputs. The deployed ultra-micro policy caps cumulative daily spend at **$2.00**, caps both a single payment and cumulative daily spend to unapproved payees at **$1.25**, and holds requests above **$1.75**.

| Request | On-chain outcome | Receipt |
| --- | --- | --- |
| $5,000 | **Held.** The request crossed the hold threshold. Zero USDT0 moved. | [Payment #1](https://www.oklink.com/x-layer/evm/tx/0xedeb3961714d9fbae5d6d01eeb1214fec51e4e82d955d35d4c5ff2bd62e33c1f) |
| $1.50 | **Refused.** The unapproved-payee cap blocked the payment. Zero USDT0 moved. | [Payment #2](https://www.oklink.com/x-layer/evm/tx/0xd539f53f95c002e50b9997b4845847b4e1a8b4dfbf8457fb8a6745d0606a9039) |
| $1.25 | **Paid.** The request was within the policy and 1.25 USDT0 moved to the demo payee. | [Payment #3](https://www.oklink.com/x-layer/evm/tx/0xbd06ba66b4d3bc6c14c9ae3dec51aba155c572df6151d1ee07be2a8c08559c6d) |
| Trigger A claim | **Settled.** Two flaggers confirmed after payment. After the $1.00 deductible, 0.25 USDT0 returned to the vault. | [Flag 1](https://www.oklink.com/x-layer/evm/tx/0xc425527b0a25d33482ec1c33176bdd467d17569430e71a711cb5fabeb3705da6) · [Flag 2](https://www.oklink.com/x-layer/evm/tx/0x448c09b072f8c87627f5f54777d84fd424344e3c4ee40428f46caa0a7dfef826) · [File](https://www.oklink.com/x-layer/evm/tx/0xf0d71f3bf536c7ff84c075a53d5251a70f3ec59203e8b0429b324d8ae5cccd45) · [Settle](https://www.oklink.com/x-layer/evm/tx/0x5c4fd45b335b22d5fcb61a3c0687e97cd2077bfab3e2923b72b8cdee48b9d0f8) |

The browser simulator and the local gateway in `sandbox` mode run the compiled circuits in memory with sample balances. Their presets can produce different amounts and outcomes. An Anvil fork can rehearse the contracts with X Layer state and local transactions. Use the receipts and recorded deployment above for the staged mainnet results. [Deployment and demo data](deployments/xlayer-mainnet.json) · [Demo guide](agent/demo/README.md)

## Judge walkthrough

1. Try the policy simulator in the live dashboard. Compare Paid, Held and Refused with the staged mainnet receipts above. [Interactive demo](https://ceiling-cover.vercel.app/#landing-sim) · [Browser audit panel](https://ceiling-cover.vercel.app/#/app/audit)
2. Run the independent verifier from the repository root. It reads public X Layer RPC, TapeKit and Railway endpoints. It requires internet access, npm and Node.js 24 (the version used in CI). It needs no wallet, key, gateway token or gas.

   ```sh
   npm ci
   npm run verify:judge
   npm run --silent verify:judge -- --json
   ```

   Expect `7/7 CHECKS PASSED` in the terminal report. The JSON form writes a single JSON object with `ok`, `passedCount`, `totalCount`, and individual `checks`. A failed check returns exit code 1. See the failing row for the network, proof or evidence detail. [Verifier source](scripts/verify-judge.ts)

3. For a focused proof check, rerun Z3 against the recorded certificate and deployed netlist. Expect `Verified P1–P7`. [Verifier CLI](prover/cli.ts)

   ```sh
   npm run ceiling -- verify deployments/xlayer-mainnet-cert.json \
     --vault-codehash 0x8260d123948aa89dff28e7229e891e796d18234d98b588619eec6bf97a12509c
   ```

### Evidence map

| Claim | What the verifier checks | Primary evidence |
| --- | --- | --- |
| Three circuits are deployed | Processor registration, chip dimensions and netlist hashes | [TapeOut processor #499](https://www.oklink.com/x-layer/evm/address/0x63954A885f8743098F84Ab85eda40592d7545239) · [Deployment record](deployments/xlayer-mainnet.json) |
| The policy enforces its certified limits | Z3 re-proves P1–P7 on the live netlist and checks the factory's vault code hash | [Proof implementation](prover/proof.ts) · [Certificate JSON](deployments/xlayer-mainnet-cert.json) |
| The certificate is registered and valid | Registry validity, revocation status and fields | [Registration receipt](https://www.oklink.com/x-layer/evm/tx/0x766ff93496c256976a67308ba5ca85f32545fe11c72608113fe519283df1dd1d) |
| The pool is fully reserved | Live locked balance is at or below live total assets | [CoverPool on X Layer](https://www.oklink.com/x-layer/evm/address/0xf4a82F379F3d1c84ce38f3dC6ED22fFa3C5f9746) |
| The staged loss settled | Vault payment records, flag and claim state, and seven successful transaction receipts | [Demo vault](https://www.oklink.com/x-layer/evm/address/0x5EBCF071905ac3b1dCa24Be91bB66a10AFdA8817) · [Receipts](#staged-mainnet-demonstration) |
| The DeWEB app matches the publication record | The fetched HTML's SHA-256 matches the deployment record and the gateway's verification headers | [Verified TapeKit file](https://3-2-499-open.tapekit.org/index.html) · [Publication guide](docs/DEWEB.md) |
| Agent gateway discovery is live | Public HTTP responses, OpenAPI version and chain-mode health for chain 196 | [Health](https://gateway-production-26d85310.up.railway.app/health) · [OpenAPI](https://gateway-production-26d85310.up.railway.app/openapi.json) · [Agent card](https://gateway-production-26d85310.up.railway.app/.well-known/agent-card.json) · [LLM index](https://gateway-production-26d85310.up.railway.app/llms.txt) |

### Local checks

After `npm ci`, run these from the repository root. Install Foundry for the Solidity suite. CI pins Foundry v1.10.1. The first Foundry run can download Solidity 0.8.30. [CI workflow](.github/workflows/ci.yml) · [Foundry config](contracts/foundry.toml)

| Command | Expected result |
| --- | --- |
| `npm run typecheck` | Zero TypeScript errors across the root and agent workspace. |
| `npm test` | Unit suites pass, including circuits, prover, SDK, gateway and judge verifier. Environment-gated integration tests may skip. |
| `forge test --root contracts --no-match-contract XLayerForkTest` | Solidity unit and fuzz tests pass using local fixtures. |
| `npm run lint:md` | Markdown lint exits with zero errors for the configured files. |

### Tape-out rehearsal

For a full contract rehearsal, install Foundry (`forge`, `cast`, and `anvil`), Git and Python 3, and run `npm ci`. With access to an X Layer RPC that serves the pinned block `77763195`, run `npm run e2e:fork`. It deploys the chips, registers a certificate, buys cover, stages payments, settles a claim and checks pool solvency on loopback Anvil. Expect `Ceiling Fork E2E PASSED`. [Rehearsal script](scripts/e2e.sh) · [Deployment runbook](docs/MAINNET_RUNBOOK.md) · [Deployment records guide](deployments/README.md)

## Agent integration and discovery

The hosted gateway advertises Streamable HTTP MCP at `POST /mcp` and OpenAPI REST under `/v1/*`. Its runtime health reports `mode: chain` and `chainId: 196`. Discovery is public. Tool calls on the hosted gateway require an operator-issued Bearer token. The gateway and local MCP server refuse mainnet broadcasts. Mainnet sends use the separate SDK/CLI path and require explicit confirmation bound to a dry-run hash. [Gateway guide](api/gateway/README.md) · [SDK guide](agent/README.md)

A client with access to the gateway can call `ceiling_status`, `ceiling_certificate` and `ceiling_simulate_pay` for a read-only review. The MCP manifest also describes `ceiling_pay`, `ceiling_quote_cover` and `ceiling_list_payments`. Check the reported mode before interpreting tool output. [MCP manifest and tool schemas](https://gateway-production-26d85310.up.railway.app/.well-known/mcp.json) · [Agent card](https://gateway-production-26d85310.up.railway.app/.well-known/agent-card.json) · [Repository LLM index](llms.txt) · [Extended LLM context](llms-full.txt)

**ChatGPT Dots status.** The repository provides instructions for a manually configured MCP or OpenAPI client, standing agent instructions, and a function-calling schema. Public discovery and repository gateway tests provide evidence for the server interfaces. A completed native ChatGPT connection and multi-person Dots usage remain unverified. The local gateway in `sandbox` mode is the zero-spend option for testing the tool flow. [Dots setup](agent/dots/README.md) · [Standing instructions](agent/dots/DOT_INSTRUCTIONS.md) · [OpenAI tool schema](agent/dots/tools.openai.json) · [Gateway tests](api/gateway/gateway.test.ts)

The [installable Ceiling skill](skills/ceiling/SKILL.md) is mirrored for [Codex-compatible repositories](.agents/skills/ceiling/SKILL.md). The [OKX Onchain OS skill](agent/skill/SKILL.md) documents wallet-aware workflows. [Agent and reviewer guide](AGENTS.md)

## v1 limits and further reading

- **TapeOut evaluation trust.** The deployed TapeOut beacon was unsealed when inspected. The certificate records the circuit implementation and block. v1 requires manual monitoring of beacon upgrades because registry validity does not automatically pause on an upgrade. [Security review](docs/AUDIT-REPORT.md)
- **Trigger B evidence.** The `not intended` path has a 72-hour refund window followed by a 72-hour window for 2-of-3 reviewer votes. Time-warped Foundry tests exercise it. The staged mainnet settlement used Trigger A. [Contract tests](contracts/test/Contracts.t.sol) · [Regression tests](contracts/test/FixCheck.t.sol)
- **Pool and claims constraints.** Reserves can stay locked through the seven-day cover term and the seven-day claim window. Open claims can delay release further. The pool also applies a daily payout breaker. [Accepted v1 liquidity, governance and claim cap findings](docs/AUDIT-REPORT.md)
- **Additional surfaces.** [x402 cover endpoint](api/x402/README.md) · [Keeper and flagger tools](api/keeper/README.md) · [TapeSend notices](docs/TAPESEND.md) · [Submission notes](docs/SUBMISSION.md) · [MIT license](LICENSE)
