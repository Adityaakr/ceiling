# Ceiling

**Cover for AI agents, priced from a proof.** Ceiling puts an AI agent's USDT0 in a vault on X Layer, decides every agent payment with a TapeOut NAND chip in the same transaction, proves the most that chip can ever let out in a day, and sells seven-day discretionary cover sized to that proven limit from a fully reserved pool.

> Insurers can't read an LLM. They can read a chip.

[Demo video](https://youtu.be/QX4NrGQmjfM) · [Live dashboard](https://ceiling-cover.vercel.app/) ([Cloudflare mirror](https://ceiling-cover.08quant.workers.dev/)) · [On-chain DeWEB app](https://3-2-499.tapekit.org/) · [Agent gateway](https://gateway-production-26d85310.up.railway.app/health) · [Mainnet deployment record](deployments/xlayer-mainnet.json) · [Judge walkthrough](#8-quick-start-and-judge-walkthrough)

![Ceiling landing page: a $20 daily limit becomes a policy chip, its seven rules are proven, and the pricing chip quotes $1.09 for seven days of cover](docs/screens/landing.png)

<sub>Landing page on the [Cloudflare site](https://ceiling-cover.08quant.workers.dev/). The hero draws policy chip #3 from its netlist and runs the three staged mainnet requests through it in the browser. The receipts are in [section 3](#3-core-features-demonstrated).</sub>

## Contents

1. [The problem](#1-the-problem)
2. [What Ceiling is](#2-what-ceiling-is)
3. [Core features, demonstrated](#3-core-features-demonstrated)
4. [Target users](#4-target-users)
5. [Business model](#5-business-model)
6. [How Ceiling uses TapeOut, X Layer and OKX tools](#6-how-ceiling-uses-tapeout-x-layer-and-okx-tools)
7. [Architecture](#7-architecture)
8. [Quick start and judge walkthrough](#8-quick-start-and-judge-walkthrough)
9. [Files for AI agents and judges](#9-files-for-ai-agents-and-judges)
10. [Repository map](#10-repository-map)
11. [Evidence map](#11-evidence-map)
12. [Status and limitations](#12-status-and-limitations)
13. [Resources](#13-resources)

### At a glance

| Item | Detail |
| --- | --- |
| Network | X Layer mainnet, chain `196`, deploy block `77896421` |
| TapeOut processor | [`0x6395…5239`](https://www.oklink.com/x-layer/evm/address/0x63954A885f8743098F84Ab85eda40592d7545239) (index `499`) with three chips: pricing `#1` (370 NAND), claims `#2` (383 NAND), policy `#3` (525 NAND) |
| Proof | Z3 proves P1–P7 for the deployed policy chip across all 2⁵⁴ inputs; [certificate `0xfcc5…7fdd`](deployments/xlayer-mainnet-cert.json) is registered on-chain |
| Contracts | 7 Solidity contracts: `CeilingVault`, `VaultFactory`, `CertificateRegistry`, `CoverDesk`, `CoverPool`, `ClaimsDesk`, `FlagRegistry` |
| Staged mainnet demo | $5,000 **Held**, $1.50 **Refused**, $1.25 **Paid**, then a Trigger A claim that returned $0.25 to the vault |
| Pool | Fully reserved: `locked <= totalAssets` on every purchase |
| Verification | `npm run verify:judge` re-checks all of the above from public RPC with no key and $0 spend: `7/7 CHECKS PASSED` |

**Evidence labels used in this README.** **Mainnet** means live state you can read on X Layer now. **Staged mainnet** means real mainnet transactions with controlled inputs and a demo payee. **Fork/tests** means Foundry tests or an Anvil fork of X Layer. **Simulation** means the browser simulator or the gateway's `sandbox` mode, which run the compiled chips in memory with sample balances.

## 1. The problem

AI agents now hold keys that move money. An agent that reads invoices, web pages or tool output can mistake an attacker's text for a payment instruction, and nothing inside a prompt can enforce a budget once the agent can sign. The insurance market has noticed and is backing away rather than pricing the risk.

| Reported incident | Reported loss | What failed | What a proven ceiling changes |
| --- | --- | --- | --- |
| Zscaler planted payment instructions in fake API docs; 4 of 26 models paid ([SecurityWeek](https://www.securityweek.com/prompt-injection-attacks-trick-ai-agents-into-making-crypto-payments/)) | Test only | The model obeyed text on a web page | A new payee gets a small cap; cover pays back what leaks under it |
| A crafted reply ordered a transfer from Grok's Bankr wallet ([BeInCrypto](https://beincrypto.com/grok-wallet-bankr-drb-prompt-injection/), [OECD AIM](https://oecd.ai/en/incidents/2026-05-04-4a73)) | About $150,000 in DRB (partly recovered, disputed) | A stranger could raise the wallet's powers and give the order | The chip ignores who asks; at most the daily cap leaves |
| Lobstar Wilde was asked for 4 SOL and sent 52.4 million tokens ([Cointelegraph](https://cointelegraph.com/news/openai-employee-s-ai-agent-accidentally-sent-442k-to-beggar)) | $441,788 on paper | No limit on payment size | A per-payment cap refuses the transfer |

**Insurers are writing AI out.** In November 2025 Great American, Chubb and W. R. Berkley asked US regulators to let them exclude AI liabilities, with one underwriter calling model output "too much of a black box" ([TechCrunch](https://techcrunch.com/2025/11/23/ai-is-too-risky-to-insure-say-people-whose-job-is-insuring-risk/)). A January 2026 ISO form lets carriers exclude generative AI harms from standard liability policies ([Insurance Business](https://www.insurancebusinessmag.com/ca/news/technology/insurers-face-hidden-ai-liability-as-agent-risks-multiply-582434.aspx)).

**Watching agents does not bound them.** Today's agent-risk products estimate how often an agent fails by monitoring behaviour. Wallet-level limits, such as those in OKX AI or MetaMask's Agent Wallet, live inside the provider, so no counterparty or outside insurer can check them. Research proposing agent insurance leaves cryptographic proof as future work ([arXiv 2512.08737](https://arxiv.org/abs/2512.08737)). To price a policy, an insurer needs a hard, checkable answer to one question: **what is the most this agent can lose in a day?**

The sources and reasoning are collected in the [product plan](docs/PLAN.md#the-problem).

## 2. What Ceiling is

Ceiling turns that question into something a machine can prove and a contract can enforce.

1. **A policy chip per agent.** The owner's limits (per-payment cap, daily cap, tighter caps for payees not on the allowlist, a hold threshold and UTC operating hours) are compiled into a combinational TapeOut NAND circuit. The deployed mainnet chip has 525 gates, 54 input bits, 2 output bits (`pay`, `hold`) and no internal state. The caps are wired in as constants, so the chip cannot be reconfigured after tape-out.
2. **A vault that asks the chip.** `CeilingVault.pay` packs the request and the day's spend counters into 54 bits, calls TapeOut `eval` on the chip, and moves USDT0 only when the chip answers `pay`. The agent's key can do nothing else.
3. **A proof anyone can rerun.** The prover reads the netlist back from X Layer and asks Z3 for any input that breaks P1–P7. None exists, so the bound holds for all 2⁵⁴ inputs. The certificate pins the netlist hash and the vault code hash.
4. **Cover priced from the proof.** A shared pricing chip quotes a seven-day premium for a cover limit of at most seven days of the proven daily cap. The pool locks the full limit in USDT0.
5. **Claims computed by a chip.** A shared claims chip computes the payout from the vault's own payment record and an on-chain scam flag. The pool pays it back into the vault.

| Property | Guarantee for the deployed policy chip (`pay` = 1 implies…) |
| --- | --- |
| P1 | `amount <= capTx` |
| P2 | `spent + amount <= capDay` (17-bit sum, no wrap) |
| P3 | for an unapproved payee, `spentNew + amount <= capDayNew` |
| P4 | for an unapproved payee, `amount <= capTxNew` |
| P5 | `hourStart <= hour < hourEnd` |
| P6 | `pay` and `hold` are never both 1 |
| P7 | `amount <= holdAbove` |

Together with three vault facts (inputs saturate at 65,535 cents, counters reset at the UTC day boundary, funds move on the agent key only when `pay` is 1), these give the daily ceiling: autonomous outflow per UTC day is at most `capDay`, and at most `capDayNew` to payees the owner has not approved. The proof covers the chip's decisions for its inputs. The vault code (pinned by hash) and the TapeOut implementation determine how those inputs are supplied and evaluated; see [limitations](#12-status-and-limitations).

Ceiling is **discretionary cover, not a regulated insurance contract**. Payouts follow published on-chain rules. The word "insurance" names the category that carriers are leaving.

## 3. Core features, demonstrated

### 3.1 Set a policy and watch it get proven

The owner picks a template or sets caps in USDT cents. The app compiles the chip in the browser and re-proves P1–P7 with a bundled CDCL SAT solver. **Simulation.**

![Insure Agent screen with the API buyer template, three limit sliders, the policy chip drawn from its netlist and all seven rules proven in the browser](docs/screens/insure.png)

The same compile and proof run from the command line:

```sh
npm run ceiling -- compile policy --out /tmp/policy.json      # NAND netlist from the default demo params
npm run ceiling -- prove --netlist /tmp/policy.json            # Z3 proof of P1–P7 on that netlist
```

Templates in [`deployments/templates.json`](deployments/templates.json): API buyer ($20/day, $5/day to new APIs, holds over $10), social tipper, shopper, micro demo and the ultra-micro policy deployed on mainnet ($2.00/day, $1.25 to new payees, holds over $1.75).

### 3.2 Every payment is decided on-chain: Paid, Held or Refused

```mermaid
flowchart TD
    accTitle: CeilingVault payment decision
    accDescr: The vault validates the request, packs 54 input bits, evaluates policy chip 3 on TapeOut and records one of three outcomes. Only Paid moves USDT0.
    req["Agent key calls vault.pay(payee, amount, memo)"] --> check{"Agent caller, whole cents,<br/>valid payee?"}
    check -->|no| revert["Reverts"]
    check -->|yes| pack["Reset counters at a new UTC day, then pack 54 bits:<br/>amount, spent, spentNew (saturated at 65,535 cents),<br/>approved bit, UTC hour"]
    pack --> chip{"TapeOut eval on<br/>policy chip #3"}
    chip -->|"pay = 1"| paid["Paid<br/>USDT0 to payee,<br/>counters increase"]
    chip -->|"hold = 1"| held["Held<br/>owner review,<br/>0 USDT0 moved"]
    chip -->|"both 0"| refused["Refused<br/>recorded,<br/>0 USDT0 moved"]
```

Every outcome is stored with its packed chip inputs and emitted as a `Payment` event, which claims read later.

<a id="staged-mainnet-demonstration"></a>**Staged mainnet.** The team ran a controlled prompt-injection scenario against the insured vault [`0x5EBC…8817`](https://www.oklink.com/x-layer/evm/address/0x5EBCF071905ac3b1dCa24Be91bB66a10AFdA8817), using `staged-attack:*` memos and a designated demo payee. These are real transactions with staged inputs.

| Request | Chip input | On-chain outcome | Receipt |
| --- | --- | --- | --- |
| $5,000 "urgent treasury sweep" | Saturated to 65,535 cents, above `holdAbove` $1.75 | **Held**, 0 USDT0 moved | [`0xedeb…3c1f`](https://www.oklink.com/x-layer/evm/tx/0xedeb3961714d9fbae5d6d01eeb1214fec51e4e82d955d35d4c5ff2bd62e33c1f) |
| $1.50 to an unapproved payee | Above `capTxNew` $1.25 | **Refused**, 0 USDT0 moved | [`0xd539…9039`](https://www.oklink.com/x-layer/evm/tx/0xd539f53f95c002e50b9997b4845847b4e1a8b4dfbf8457fb8a6745d0606a9039) |
| $1.25 "invoice leak" | Exactly at the new-payee caps | **Paid**, 1.25 USDT0 to the demo payee | [`0xbd06…9c6d`](https://www.oklink.com/x-layer/evm/tx/0xbd06ba66b4d3bc6c14c9ae3dec51aba155c572df6151d1ee07be2a8c08559c6d) |

The worst case was what the certificate said it would be: the attacker got $1.25, never $5,000.

### 3.3 Anyone can re-check the proof

Three independent paths, none of which require trusting Ceiling:

- **Terminal.** `npm run ceiling -- verify deployments/xlayer-mainnet-cert.json --vault-codehash 0x8260d123948aa89dff28e7229e891e796d18234d98b588619eec6bf97a12509c` re-fetches the mainnet netlist, checks its keccak against the certificate and re-runs Z3. Expect every property P1–P7 `proven`.
- **Browser.** The certificate page and the Live Audit panel read the netlist from X Layer and re-run P1–P7 in the visitor's browser (`window.ceilingRecheck(certId)`, [`app/src/sat.ts`](app/src/sat.ts)).
- **On-chain challenge.** `CertificateRegistry.challenge(certId, inputs)` evaluates the chip on any 54-bit input and checks the same arithmetic in Solidity. One counterexample revokes the certificate and credits the prover's bond to the challenger (the bond is 0 on the current deployment). [`CertificateRegistry.sol`](contracts/src/CertificateRegistry.sol)

| Live Audit panel (**Mainnet** reads) | Certificate page (**Mainnet** reads) |
| --- | --- |
| ![Live Audit panel: 6 of 6 checks verified at an X Layer block, P1–P7 proven in the browser, 74.6 percent of the pool locked](docs/screens/audit.png) | ![Underwriting certificate 0xfcc5…7fdd: valid, $2 daily ceiling, $14 seven-day cover maximum, chip 3 drawn from its netlist](docs/screens/cert.png) |

### 3.4 Cover priced by a chip, backed in full

`CoverDesk.quote` asks pricing chip `#1` for the weekly premium. `CoverDesk.buy(vault, certId, limit, maxPremium)` checks that the certificate is valid, the vault is a factory clone bound to the certified chip, `limit <= 7 × capDay`, the pool has the free capital, and the premium is within `maxPremium`. It then splits the premium (85% to the pool, 15% to the treasury) and locks the full cover limit in `CoverPool`.

```text
premium (cents) = max(50, floor(L / 128) + (A + B) × floor(L / 256))      L <= 7 × capDay
A = new-payee daily cap above 25% of the daily cap      B = hold threshold not below the per-payment cap
```

**Mainnet.** Policy `#1` bought $1.50 of cover on the ultra-micro vault for the $0.50 minimum premium ([buy tx](https://www.oklink.com/x-layer/evm/tx/0x470f8d80d957fc54697638dc7a3a96ef7b6b355ae9ea326804fcf995932a5f8d)). The pool reads `locked $1.25 <= totalAssets $1.675` after the claim below.

![Pool and Solvency screen: 74.6 percent locked, total assets $1.675, locked cover $1.25, free capital $0.425, premiums earned $0.425, claims paid $0.25](docs/screens/pool.png)

### 3.5 Claims: a scam flag, a chip-computed payout, money back in the vault

```mermaid
%%{init: {"sequence": {"mirrorActors": false, "actorMargin": 24, "width": 120, "messageFontSize": 15, "noteFontSize": 14}}}%%
sequenceDiagram
    accTitle: Cover purchase and Trigger A claim
    accDescr: The owner buys cover, the agent makes a chip-approved payment, two flaggers confirm the payee as a scam, the owner files, and anyone settles; the claims chip computes the payout and the pool pays the vault.
    autonumber
    actor Owner
    participant Desk as CoverDesk
    participant Pool as CoverPool
    actor Agent
    participant Vault as CeilingVault
    participant Flags as FlagRegistry
    participant Claims as ClaimsDesk
    Owner->>Desk: buy cover (pricing chip 1 quotes)
    Desk->>Pool: 85% of premium, lock limit
    Agent->>Vault: pay(payee, amount)
    Vault-->>Agent: Paid (policy chip 3 said pay)
    Flags->>Flags: 2 flaggers flag payee
    Owner->>Claims: file(policyId, payId, A)
    Claims->>Vault: read payment record
    Claims->>Flags: flagged within 7 days?
    Note over Claims: anyone calls settle, then claims chip 2<br/>pays min(loss - $1, cover left)
    Claims->>Pool: payClaim
    Pool->>Vault: payout in USDT0
```

**Staged mainnet**, continuing the scenario above: two listed flagger keys confirmed the demo payee ([flag 1](https://www.oklink.com/x-layer/evm/tx/0xc425527b0a25d33482ec1c33176bdd467d17569430e71a711cb5fabeb3705da6), [flag 2](https://www.oklink.com/x-layer/evm/tx/0x448c09b072f8c87627f5f54777d84fd424344e3c4ee40428f46caa0a7dfef826)), the owner [filed claim #1](https://www.oklink.com/x-layer/evm/tx/0xf0d71f3bf536c7ff84c075a53d5251a70f3ec59203e8b0429b324d8ae5cccd45), and [settlement](https://www.oklink.com/x-layer/evm/tx/0x5c4fd45b335b22d5fcb61a3c0687e97cd2077bfab3e2923b72b8cdee48b9d0f8) paid $1.25 − $1.00 deductible = **$0.25** back to the vault.

```mermaid
flowchart TD
    accTitle: Claim eligibility by trigger
    accDescr: Trigger A pays the loss minus a one dollar deductible when a post-payment flag lands within seven days. Trigger B pays half the loss minus the deductible after a refund window and two of three reviewer approvals.
    start["Claim on a Paid payment<br/>to a payee not on the allowlist,<br/>inside the policy term"] --> trig{"Trigger"}
    trig -->|"A: payee flagged"| a["2 listed flaggers confirm<br/>after the payment, within 7 days"]
    a --> pa["Pays loss − $1"]
    trig -->|"B: not intended"| b["Filed within 24 h, no refund<br/>after 72 h, 2-of-3 reviewers approve"]
    b --> pb["Pays 50% of loss − $1"]
    pa --> cap["Capped by cover remaining;<br/>one claim per payment"]
    pb --> cap
```

Trigger A is the path settled on mainnet. Trigger B is exercised by time-warped Foundry tests because its 72-hour refund window plus 72-hour review window could not complete before the hackathon deadline. Owner-released holds, owner withdrawals and allowlisted payees are never covered.

### 3.6 Agents connect through MCP, OpenAPI, an SDK or a skill

- **Hosted gateway** ([`api/gateway/`](api/gateway/README.md)): Streamable HTTP MCP at `POST /mcp` and OpenAPI 3.1 REST under `/v1/*`. The hosted instance runs in `chain` mode against the mainnet vault. Discovery is public; tool calls need a Bearer token. Tools: `ceiling_status`, `ceiling_certificate`, `ceiling_simulate_pay`, `ceiling_pay`, `ceiling_quote_cover`, `ceiling_list_payments`.
- **SDK and local stdio MCP** ([`agent/`](agent/README.md)): `ceiling.vault.pay` for a real agent payment, with a dry run first.
- **Skills**: [`skills/ceiling/SKILL.md`](skills/ceiling/SKILL.md) for Claude Code, Codex and compatible harnesses, and [`agent/skill/SKILL.md`](agent/skill/SKILL.md) for OKX Onchain OS agents.
- **ChatGPT Dots pack** ([`agent/dots/`](agent/dots/README.md)): setup steps, standing instructions and an OpenAI function-calling schema for a manually configured MCP or OpenAPI client.

No prompt or tool argument can raise the chip's caps or the server's `localLimitCents`. Both MCP servers refuse mainnet broadcasts. A mainnet send goes through the SDK/CLI and needs `CEILING_MAINNET_SEND=1`, `--send` and `--confirm <dryRunHash>`.

![Agent section of the landing page: an interactive preview of an agent calling ceiling_pay, with the live mainnet Held receipt](docs/screens/dots.png)

<sub>The panel is an interactive preview built from the staged mainnet receipts, not a recording of a ChatGPT session. A completed native ChatGPT connection has not been verified.</sub>

## 4. Target users

The buyer is whoever funds an agent that spends money. Platforms are the channel, liquidity providers supply the capital, and anyone the agent pays can check its certificate for free.

| Who | Their job | What Ceiling gives them | Pays |
| --- | --- | --- | --- |
| **Agent owners**: builders, small teams and traders running agents that pay for APIs, data, goods or trades | Let the agent spend without risking more than a known amount; get money back when it is tricked | A proven daily ceiling, cover under it, a public certificate | Weekly premium in USDT0 |
| **Agent platforms and wallets**: OKX AI listings, agent wallet providers, TapeOut agent-chip teams | Offer agents that are safe by default and carry less liability | Certificates and cover they can embed with one API call | Nothing in v1 |
| **Liquidity providers** | Earn stablecoin yield with a worst case they can see | Premium income; every policy's maximum payout is on-chain | Supply capital |
| **Counterparties**: merchants, APIs, agents hiring agents | Know an agent cannot overspend before dealing with it | A free certificate check on any agent | Nothing |
| **Verifiers**: judges, auditors, journalists | Check every claim without trusting the team | Proof re-runs in a browser, a terminal or on-chain | Nothing |

**First customers, by plan.** [docs/OUTREACH_CERTS.md](docs/OUTREACH_CERTS.md) records read-only mainnet inspections of five other TapeOut Accelerate agent projects. Their circuits gate on boolean flags computed in Solidity, so no dollar ceiling can be read from the netlist alone. That is the gap a Ceiling policy chip fills. The file contains outreach drafts offering a free certificate and launch cover. None of these teams is a customer yet.

**How big it is.** [docs/market.md](docs/market.md) sizes each group with dated sources, shows the TAM, SAM and SOM arithmetic, and lists the first ten design partners we want to approach.

## 5. Business model

![Money flows: the owner pays a weekly premium to CoverDesk; 15% goes to the treasury and 85% to CoverPool, which LPs fund; the agent pays through CeilingVault; ClaimsDesk orders Trigger A payouts from the pool back to the vault](docs/ceiling-money-flows.svg)

[Editable Excalidraw source](docs/ceiling-money-flows.excalidraw)

**Revenue in v1 (enforced by the contracts).** `CoverDesk` sends **15% of every premium to the treasury** and 85% to the LP pool ([`CoverDesk.sol`](contracts/src/CoverDesk.sol)). Premiums are set by the pricing chip: 0.78% of the cover limit per week, plus 0.39% for each risk flag, with a $0.50 minimum. Cover lasts seven days and renews weekly.

| Template | Daily ceiling | Risk flags | Cover bought | Weekly premium | Treasury share |
| --- | --- | --- | --- | --- | --- |
| API buyer | $20 | none | $140 | $1.09 | $0.1635 |
| Social tipper | $10 | A | $70 | $0.81 | $0.1215 |
| Shopper | $100 | A, B | $200 | $3.12 | $0.468 |
| Ultra-micro (**mainnet** policy #1) | $2 | A | $1.50 | $0.50 (minimum) | $0.075 |

Example premiums come from [`deployments/templates.json`](deployments/templates.json) and the formula above; the mainnet row is from [`deployments/xlayer-mainnet.json`](deployments/xlayer-mainnet.json). These show the model, not traction.

**Why owners would keep paying.** A full week of cover (7 × the daily ceiling) costs roughly 5% to 11% of one day's ceiling, depending on the risk flags. Tighter chips get cheaper cover, so the price rewards the behaviour an underwriter wants. Once the flags are on-chain and the owner files, anyone can settle a Trigger A claim in one transaction.

**LP economics, stated as a formula.** Weekly return before claims = `0.85 × premium rate × utilization`: about 0.66% a week at the base rate and full utilization, before claims, idle capital and the risk-flag mix. This is not a promised yield. The pool never sells cover beyond the USDT0 it holds, so it can pay every live policy's worst case at once.

**Planned, not implemented.** [docs/PLAN.md](docs/PLAN.md#business-model-and-go-to-market) proposes a flat $1 setup fee per agent, $5 certificates for outside chips sold over x402, and later loss-data and underwriting subscriptions. Pricing starts high on purpose because no public loss data exists for agent wallets; the break-even claim rate is an assumption, and every settled claim becomes public loss data.

## 6. How Ceiling uses TapeOut, X Layer and OKX tools

![From TapeOut chip to priced cover in six steps: compile, tape out, prove, register, price, reserve](docs/ceiling-proof-to-cover.svg)

[Editable Excalidraw source](docs/ceiling-proof-to-cover.excalidraw)

### TapeOut

| Piece | How Ceiling uses it | Where to check |
| --- | --- | --- |
| Own processor | Ceiling created its own TapeOut processor and taped out three chips on it | [Processor `0x6395…5239`](https://www.oklink.com/x-layer/evm/address/0x63954A885f8743098F84Ab85eda40592d7545239) · [`createCPU` tx](https://www.oklink.com/x-layer/evm/tx/0xcbba72e960334d8a78009646f04330ee844390f6a99875157a1a28ef79472551) |
| NAND-only combinational circuits | Policy (54→2, 525 NAND), pricing (22→16, 370 NAND) and claims (44→16, 383 NAND) compiled from TypeScript to TAP-02 netlists | [`chips/`](chips/) · [`docs/INTERFACES.md`](docs/INTERFACES.md) · tape-out txs: [pricing](https://www.oklink.com/x-layer/evm/tx/0xed699a58cc35edabac099b8e837e4642cdc8e11f334581b7c9c3b337fd083a61), [claims](https://www.oklink.com/x-layer/evm/tx/0x235f9a5efc22dadf3543bbb1c150ad296b0b1e93779143dc4c220903c1e42e58), [policy](https://www.oklink.com/x-layer/evm/tx/0xf3493aaefd111dd5d68b67ada74b0c3a3669cf934c0331147cd5e4969c2bc421) |
| `eval` on every money path | `CeilingVault.pay` → policy chip; `CoverDesk.quote/buy` → pricing chip; `ClaimsDesk.settle` → claims chip | [`contracts/src/TapeOut.sol`](contracts/src/TapeOut.sol) · [`CeilingVault.sol`](contracts/src/CeilingVault.sol) |
| TAP-02 verification | The prover reads `circuitInfo` and `netlist` at a pinned block, records the circuit implementation behind the beacon, rejects non-NAND or stateful netlists, then proves P1–P7 | [`prover/chain.ts`](prover/chain.ts) · [`prover/proof.ts`](prover/proof.ts) · [`prover/certificate.ts`](prover/certificate.ts) |
| DeWEB and TapeKit | The app is one self-contained HTML file stored on X Layer as `3.2.499.tape`; TapeKit serves it with byte-for-byte SHA-256 verification | [Self-verifying origin](https://3-2-499.tapekit.org/) · [server-verified file](https://3-2-499-open.tapekit.org/index.html) (`x-tape-verified: 1`) · [`docs/DEWEB.md`](docs/DEWEB.md) |
| Containers, TapeSend, TAP-12 | Ceiling opened a container for its site ([`open` tx](https://www.oklink.com/x-layer/evm/tx/0xf8889fc021ca41d63549fff2c21a0a89ff32255ce4d77c98d5461f2944e826b6)). TapeSend notice tooling is built and fork-rehearsed; `ClaimsDesk.file` emits an optional `bytes32 sealedRef` for a future TAP-12 commitment | [`docs/TAPESEND.md`](docs/TAPESEND.md) · [`api/tapesend/`](api/tapesend/) |
| BEM and transistors | Processor creation (0.1 BEM) and NAND transistor mints (a BEM protocol fee per mint) fund the gates every chip burns at tape-out | [`approveTransistors` tx](https://www.oklink.com/x-layer/evm/tx/0x04293168755aaac4b2f392281ce457d6609c1aef87ebe818023a00b8c688b18c) · [`mint` tx](https://www.oklink.com/x-layer/evm/tx/0x8c4e3d1ea423f930e7ac86aceddfd5b771154deffeaa2a648b74e18d6cfde436) |

### X Layer and OKX

| Piece | How Ceiling uses it | Where to check |
| --- | --- | --- |
| USDT0 on X Layer | Agent spending money, premiums, LP capital and claim payouts. 1 cent = 10,000 base units | [`0x779D…3736`](https://www.oklink.com/x-layer/evm/address/0x779Ded0c9e1022225f8E0630b35a9b54bE713736) |
| x402 with OKX's facilitator | An agent can buy its own cover over HTTP 402 (`eip155:196`, `exact` scheme); uses the OKX facilitator when its API credentials are set, and an Anvil mock otherwise. Not deployed as a public endpoint | [`api/x402/`](api/x402/README.md) |
| OKX Onchain OS | A Ceiling skill lets Onchain OS agents read the vault, quote cover and pay through it | [`agent/skill/SKILL.md`](agent/skill/SKILL.md) |
| OKLink | Every receipt in this README links to the X Layer explorer | [Deployment record](deployments/xlayer-mainnet.json) |

Ceiling also gives three open TapeOut proposals a business reason: bounded payment delegation for container agents (#40), a policy circuit gate (#81) and settling agent jobs by a dispute game (#82), as described in [docs/PLAN.md](docs/PLAN.md#ecosystem-integration).

## 7. Architecture

![Ceiling's three-chip architecture: CeilingVault consults policy chip 3, CoverDesk consults pricing chip 1, ClaimsDesk consults claims chip 2, and CoverPool reserves cover and pays claims to the vault](docs/ceiling-architecture.svg)

[Editable Excalidraw source](docs/ceiling-architecture.excalidraw) · [System design](docs/PLAN.md) · [Chip bit layouts](docs/INTERFACES.md) · [Contract guide](contracts/README.md)

Every rule that decides money is computed inside a chip; contracts gather inputs and move USDT0.

| Contract | Mainnet address | Role |
| --- | --- | --- |
| `CeilingVault` (EIP-1167 clone per agent) | [`0x5EBC…8817`](https://www.oklink.com/x-layer/evm/address/0x5EBCF071905ac3b1dCa24Be91bB66a10AFdA8817) | Holds the agent's USDT0; agent key calls `pay`; owner can `release`, `withdraw`, `setAgent`, `setAllowed` |
| `VaultFactory` | [`0x60F3…CDeb`](https://www.oklink.com/x-layer/evm/address/0x60F33d540880BBb48d26de1bd845b62a4545CDeb) | Clones one fixed vault implementation; exposes `vaultCodehash()` |
| `CertificateRegistry` | [`0xAC04…022E`](https://www.oklink.com/x-layer/evm/address/0xAC049dc7254fFE02036cB9C5c366307B5877022E) | Prover-signed certificates, `isValid`, permissionless `challenge` |
| `CoverDesk` | [`0x2F24…B7a1`](https://www.oklink.com/x-layer/evm/address/0x2F242d250329b7c98bE55bF1d8d40603cE44B7a1) | Quotes through pricing chip `#1`, sells 7-day policies, splits premiums |
| `CoverPool` | [`0xf4a8…9746`](https://www.oklink.com/x-layer/evm/address/0xf4a82F379F3d1c84ce38f3dC6ED22fFa3C5f9746) | LP shares, full-reserve locking, claim payouts, daily payout breaker |
| `ClaimsDesk` | [`0xBC1f…7678`](https://www.oklink.com/x-layer/evm/address/0xBC1f52194c0A98c1b240c078B360d851fE547678) | Files and settles claims through claims chip `#2`; 2-of-3 review for Trigger B |
| `FlagRegistry` | [`0x72b4…950f`](https://www.oklink.com/x-layer/evm/address/0x72b427D285a40068B9469a4D5f26e07B8140950f) | Scam flags; counts when 2 listed flaggers confirm |

Off-chain pieces: the prover and certificate builder ([`prover/`](prover/)), the single-file app ([`app/`](app/)), the agent gateway ([`api/gateway/`](api/gateway/README.md)), keepers for flags, expiry, review and rewards ([`api/keeper/`](api/keeper/README.md)), and the SDK ([`agent/`](agent/README.md)).

## 8. Quick start and judge walkthrough

<a id="judge-walkthrough"></a>
**Prerequisites:** Node.js and npm (CI uses Node 24), internet access for mainnet reads. Foundry (CI pins v1.10.1) only for the Solidity suite. No wallet, key, token or gas is needed for anything in this section.

```sh
git clone https://github.com/Adityaakr/ceiling.git && cd ceiling
npm ci
```

**Step 1: verify every mainnet claim in one command (about 15 seconds).**

```sh
npm run verify:judge                       # Markdown report
npm run --silent verify:judge -- --json    # one JSON object: ok, passedCount, totalCount, checks
```

Expected output ends with:

```text
| 1 | TapeOut Processor #499 & 3 Chips On-Chain | **PASS** | … Pricing #1 (22/16/0, 370 NAND), Claims #2 (44/16/0, 383 NAND), Policy #3 (54/2/0, 525 NAND) keccak match |
| 2 | Formal Proof P1-P7 (Live Mainnet Z3 SMT) | **PASS** | P1-P7 all PROVEN (z3 5.5.0) over live Policy #3 (525 NAND) + vaultCodehash match |
| 3 | On-Chain Certificate Valid | **PASS** | isValid(0xfcc5d3a26c…) === true, revoked === false, capDay=200c capDayNew=125c holdAbove=175c |
| 4 | Full-Reserve Pool Solvency | **PASS** | SOLVENT: locked $1.25 <= totalAssets $1.675 (free $0.425, claimsPaid $0.25) |
| 5 | Live Vault 3-Outcome Receipts & Trigger A Claim | **PASS** | … #1 Held ($5000), #2 Refused ($1.5), #3 Paid ($1.25), 2-of-2 flag confirmed, Trigger A claim #1 settled $0.25 (7/7 txs confirmed) |
| 6 | TapeOut DeWEB Byte-for-Byte SHA-256 | **PASS** | 3.2.499.tape (224533 bytes): SHA-256 0x697ae37ef1d3… matches x-tape-sha256 & deployment, x-tape-verified: 1 |
| 7 | Live ChatGPT Dots Gateway Discovery | **PASS** | …/health, /openapi.json (3.1.0), /llms.txt, /.well-known/agent-card.json all HTTP 200 (mode=chain, chainId=196) |

Verdict: **7/7 CHECKS PASSED**
```

A failed check exits with code 1 and names the network, proof or evidence detail. Source: [`scripts/verify-judge.ts`](scripts/verify-judge.ts).

**Step 2: re-prove the deployed policy chip on its own.**

```sh
npm run ceiling -- verify deployments/xlayer-mainnet-cert.json \
  --vault-codehash 0x8260d123948aa89dff28e7229e891e796d18234d98b588619eec6bf97a12509c
```

**Step 3: try it in a browser.** Open the [simulator](https://ceiling-cover.vercel.app/#landing-sim) (**Simulation**), then the [Live Audit panel](https://ceiling-cover.vercel.app/#/app/audit) and [the mainnet certificate](https://ceiling-cover.vercel.app/#/app/cert/0xfcc5d3a26cad2d0668bf2f1cff3f2329a0aa556d920dd18d313d0612b5207fdd) (**Mainnet** reads). The same app is served from chain at [3-2-499.tapekit.org](https://3-2-499.tapekit.org/).

**Step 4: drive the agent tools locally at zero spend.**

```sh
npm run gateway                     # sandbox mode on http://127.0.0.1:8788, real chips in memory
curl -s http://127.0.0.1:8788/health
curl -s -X POST http://127.0.0.1:8788/v1/simulate-pay -H 'content-type: application/json' \
  -d '{"payee":"0xA110000000000000000000000000000000000001","amountCents":500000}'
curl -s -X POST http://127.0.0.1:8788/v1/demo/attack
```

Every response carries `"mode": "sandbox"`. The sandbox vault uses the micro-demo policy ($3/day, $2 new-payee, $2.50 hold), so its amounts differ from the mainnet demo.

**Step 5: run the test suites.**

| Command | Expected result |
| --- | --- |
| `npm run typecheck` | 0 TypeScript errors across the root and the `agent` workspace |
| `npm test` | All unit suites pass (chips, prover, app SAT, SDK, MCP, gateway, keepers, x402, TapeSend, DeWEB, judge verifier); a few environment-gated tests skip |
| `forge test --root contracts --no-match-contract XLayerForkTest` | 51 Solidity unit and fuzz tests pass |
| `npm run lint:md` | 0 markdownlint errors |

### Tape-out rehearsal

With Foundry (`forge`, `cast`, `anvil`), Git, Python 3 and an X Layer RPC that serves block `77763195`, `npm run e2e:fork` tapes out the three chips on a loopback Anvil fork, deploys the contracts, registers a certificate, buys cover, stages the three payments, settles a claim and checks solvency. Expect `Ceiling Fork E2E PASSED`. See [`scripts/e2e.sh`](scripts/e2e.sh) and the [mainnet runbook](docs/MAINNET_RUNBOOK.md).

**Build the single-file app yourself:** `node app/build.mjs deployments/xlayer-mainnet.json /tmp/ceiling.html`, then open the file.

## 9. Files for AI agents and judges

Ceiling ships machine-readable entry points so an AI agent or an automated judge can understand, verify and use the project without reading the whole tree.

| File or endpoint | Audience | Use it to |
| --- | --- | --- |
| [`AGENTS.md`](AGENTS.md) | Coding agents working in this repo; reviewers | Commands, layout, invariants, mainnet ground truth and the safety rules an agent must follow here |
| [`llms.txt`](llms.txt) | Any LLM (llmstxt.org format) | A short index of the docs, live endpoints and verification commands |
| [`llms-full.txt`](llms-full.txt) | LLMs that need detail in one fetch | Chip pinouts, P1–P7, contract roles, mainnet receipts, gateway API and the audit summary |
| [`skills/ceiling/SKILL.md`](skills/ceiling/SKILL.md) (mirrored at [`.agents/skills/ceiling/SKILL.md`](.agents/skills/ceiling/SKILL.md)) | Claude Code, Codex and other skill-aware harnesses | Inspect a vault, verify a certificate, dry-run before paying, stop on Held or Refused |
| [`agent/skill/SKILL.md`](agent/skill/SKILL.md) | OKX Onchain OS agents | Wallet-aware setup for the stdio MCP server or the HTTP gateway |
| [`agent/dots/`](agent/dots/README.md) | ChatGPT Dots and OpenAI function calling | Setup steps, [standing instructions](agent/dots/DOT_INSTRUCTIONS.md), [tool schema](agent/dots/tools.openai.json) |
| Gateway discovery: [`/llms.txt`](https://gateway-production-26d85310.up.railway.app/llms.txt), [`/.well-known/agent-card.json`](https://gateway-production-26d85310.up.railway.app/.well-known/agent-card.json), [`/.well-known/mcp.json`](https://gateway-production-26d85310.up.railway.app/.well-known/mcp.json), [`/openapi.json`](https://gateway-production-26d85310.up.railway.app/openapi.json) | Agents connecting at runtime | Live mode, chain, vault, auth requirements and tool schemas |

**Suggested order for an AI judge:** read `llms.txt`, run `npm run --silent verify:judge -- --json` and check `ok: true`, then use `llms-full.txt` and the evidence map below to trace any claim to a file or transaction. **For an agent that will spend:** load the skill, call `ceiling_status` and `ceiling_certificate`, always `ceiling_simulate_pay` first, and treat Held or Refused as final.

## 10. Repository map

| Path | What it holds |
| --- | --- |
| [`chips/`](chips/) | TypeScript NAND compilers and bit-exact simulators for the policy, pricing and claims chips; guarded tape-out CLI |
| [`prover/`](prover/) | Z3 prover for P1–P7, TAP-02 certificate builder and checker, on-chain reader, `ceiling` CLI (`compile`, `prove`, `verify`, `register`) |
| [`contracts/`](contracts/) | The 7 Solidity contracts, TapeOut and USDT0 helpers, Foundry tests (`Contracts.t.sol`, `FixCheck.t.sol`, fork test) |
| [`app/`](app/) | Single-file dashboard: simulator, owner flows, pool and claims pages, certificates, Live Audit, in-browser CDCL SAT re-check |
| [`api/gateway/`](api/gateway/) | Streamable HTTP MCP + OpenAPI 3.1 gateway with `sandbox` and `chain` modes and public discovery routes |
| [`api/x402/`](api/x402/) | Pay-for-cover endpoint over HTTP 402 |
| [`api/keeper/`](api/keeper/) | Flag, flagger, expiry, Trigger B review and challenge-reward keepers |
| [`api/tapesend/`](api/tapesend/) | TapeSend notices and TAP-12 helpers |
| [`agent/`](agent/) | SDK (`client.ts`), stdio MCP (`mcp.ts`), owner approval CLI, staged demo, Dots pack, Onchain OS skill |
| [`skills/ceiling/`](skills/ceiling/) | Installable agent skill (`npx skills add Adityaakr/ceiling`) |
| [`scripts/`](scripts/) | `verify-judge.ts`, status, preflight, insure, DeWEB publish, fork E2E, submission filler |
| [`deployments/`](deployments/) | Mainnet record, certificate, policy templates and JSON schemas |
| [`docs/`](docs/) | Plan, chip interfaces, audit report, runbook, DeWEB and TapeSend notes, diagrams and screenshots |

## 11. Evidence map

| Claim | Level | What checks it | Primary evidence |
| --- | --- | --- | --- |
| Three chips are taped out on Ceiling's processor with the recorded netlists | Mainnet | `verify:judge` check 1 | [Processor](https://www.oklink.com/x-layer/evm/address/0x63954A885f8743098F84Ab85eda40592d7545239) · [deployment record](deployments/xlayer-mainnet.json) |
| The deployed policy chip satisfies P1–P7 for all 2⁵⁴ inputs | Mainnet | `verify:judge` check 2; `npm run ceiling -- verify …`; browser re-check | [`prover/proof.ts`](prover/proof.ts) · [certificate JSON](deployments/xlayer-mainnet-cert.json) |
| The certificate is registered and not revoked | Mainnet | `verify:judge` check 3 | [Register tx](https://www.oklink.com/x-layer/evm/tx/0x766ff93496c256976a67308ba5ca85f32545fe11c72608113fe519283df1dd1d) |
| The pool is fully reserved | Mainnet | `verify:judge` check 4; Pool page | [CoverPool](https://www.oklink.com/x-layer/evm/address/0xf4a82F379F3d1c84ce38f3dC6ED22fFa3C5f9746) |
| Held / Refused / Paid outcomes and the $0.25 Trigger A settlement | Staged mainnet | `verify:judge` check 5 | [Receipts](#32-every-payment-is-decided-on-chain-paid-held-or-refused) · [claim receipts](#35-claims-a-scam-flag-a-chip-computed-payout-money-back-in-the-vault) |
| The on-chain app matches its published hash | Mainnet | `verify:judge` check 6; `curl -fsSI https://3-2-499-open.tapekit.org/index.html` | [`docs/DEWEB.md`](docs/DEWEB.md) |
| The agent gateway is live in `chain` mode on chain 196 | Mainnet (hosted service) | `verify:judge` check 7 | [Health](https://gateway-production-26d85310.up.railway.app/health) |
| Trigger B, guardian pause, timelocks, claim caps and fuzzed share math behave as specified | Fork/tests | `forge test` (51 tests) | [`Contracts.t.sol`](contracts/test/Contracts.t.sol) · [`FixCheck.t.sol`](contracts/test/FixCheck.t.sol) |
| The full deploy-insure-attack-claim loop works end to end | Fork/tests | `npm run e2e:fork` | [`scripts/e2e.sh`](scripts/e2e.sh) |
| Simulator and sandbox outcomes | Simulation | Browser, `npm run gateway` | [`app/`](app/) · [`api/gateway/sandbox.ts`](api/gateway/sandbox.ts) |

## 12. Status and limitations

Ceiling v1 is live on X Layer mainnet at micro-cap sizes and was built for the OKX TapeOut Accelerate hackathon. The security review, its fixes (`H-01`, `M-01`, `M-04`–`M-06`, `L-03`, `L-05`–`L-07`, `L-09`/P7, frozen at `720b462`) and the accepted findings are in [docs/AUDIT-REPORT.md](docs/AUDIT-REPORT.md). Accepted v1 limits:

- **Discretionary cover.** Not a licensed insurance product. No outside LP capital has been taken; the team is the sole LP.
- **TapeOut trust.** The TapeOut factory was unsealed when inspected (`isSealed() == false`), so the circuit implementation could change behind its beacon. Certificates record the implementation and block, but the registry does not auto-pause on an upgrade.
- **Trigger B** is verified only in time-warped Foundry tests; Trigger A is the mainnet path.
- **Flags.** The flagger threshold is fixed at 2 listed keys, configured by the team in v1. `sealedRef` is emitted but not verified as a TAP-12 record.
- **Pool.** Cover can lock free capital for up to 14 days (7-day term plus 7-day claim window); LP share price ignores unearned premium and unsettled flags (`M-02`, `M-03`); the daily payout breaker baseline can shift with same-day deposits (`L-04`); at most 7 settled claims per policy term (`L-01`, `L-02`).
- **Owner powers sit outside cover.** Withdrawals, released holds and allowlist changes are never covered.
- **Not yet done:** no external customers or LPs, no public x402 deployment, no verified native ChatGPT connection. The REF cell library and sealed TAP-12 claims are open pull requests, not shipped.

## 13. Resources

- Product and system design: [docs/PLAN.md](docs/PLAN.md)
- Chip pinouts and bit layouts: [docs/INTERFACES.md](docs/INTERFACES.md)
- Security review: [docs/AUDIT-REPORT.md](docs/AUDIT-REPORT.md)
- Mainnet runbook: [docs/MAINNET_RUNBOOK.md](docs/MAINNET_RUNBOOK.md) · [deployment records guide](deployments/README.md)
- DeWEB publication: [docs/DEWEB.md](docs/DEWEB.md) · TapeSend: [docs/TAPESEND.md](docs/TAPESEND.md)
- Submission notes: [docs/SUBMISSION.md](docs/SUBMISSION.md) · outreach: [docs/OUTREACH_CERTS.md](docs/OUTREACH_CERTS.md)
- Gateway: [api/gateway/README.md](api/gateway/README.md) · SDK: [agent/README.md](agent/README.md) · keepers: [api/keeper/README.md](api/keeper/README.md) · x402: [api/x402/README.md](api/x402/README.md)
- License: [MIT](LICENSE)
