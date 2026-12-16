# Ceiling: product and build plan

 · 

## Summary

Ceiling sells cover to AI agents for the money they could lose, and sets the price from a proof instead of a guess. It reads the agent's TapeOut chip on X Layer, proves the most the agent can ever spend in a day, and insures exactly that amount in USDT0.

The pitch in one line: insurers can't read an LLM, but they can read a chip.

<bold>What ships by the deadline</bold> (, 23:59 UTC, which is 05:29 IST on Dec 8):

- Three chips taped out on Ceiling's own processor on X Layer mainnet: policy, pricing and claims

- The prover: a worst-case certificate for any Ceiling policy chip, checkable by anyone, including in the browser

- Seven contracts on mainnet: vault and factory, certificate registry, cover desk, pool, claims desk, flag registry

- The app on DeWEB: insure an agent, deposit as an LP, file a claim, read any certificate, see the pool's solvency

- An x402 endpoint so an agent can buy its own cover in USDT0

- Evidence it is real: cover sold to real agents, one real claim paid on mainnet, certificates for agent chips other teams already shipped

<bold>Why it wins</bold>

- Empty lane: none of the <code>~150</code> public entries offers insurance, while <code>14</code> entries put an agent's wallet behind a chip. Those teams become Ceiling's first customers.

- It answers a problem the insurance industry has stated in public: AI is too much of a black box to underwrite.

- It fits both judges' plans: TapeOut's open proposals for bounded agent payments, and OKX's agent marketplace, x402 and Proof of Reserves record.

## The problem

Agents with wallets lose money in ways no prompt or test can rule out, and insurers are writing AI out of their policies instead of covering it. What is missing is a hard, provable limit on how much an agent can lose.

Date

What happened

Loss

What failed

With a proven ceiling

Jul 6, 2026

Zscaler planted payment instructions in fake API docs; <code>4</code> of <code>26</code> models tested paid (<link href='https://www.securityweek.com/prompt-injection-attacks-trick-ai-agents-into-making-crypto-payments/'>SecurityWeek</link>)

Test only

The model obeyed text on a web page

A new payee gets a small cap, and cover pays back the leak

May 4, 2026

A gifted membership token unlocked transfers on Grok's Bankr wallet, then a crafted reply ordered one (<link href='https://beincrypto.com/grok-wallet-bankr-drb-prompt-injection/'>BeInCrypto</link>, <link href='https://oecd.ai/en/incidents/2026-05-04-4a73'>OECD AIM</link>)

About <code>$150,000</code> in DRB; Bankr says <code>80%</code> came back, which is disputed

A stranger could raise the wallet's powers and give the order

The chip ignores who asks: at most the daily cap leaves

Feb 22, 2026

Lobstar Wilde was asked for 4 SOL (about <code>$310</code>) and sent 52.4 million tokens (<link href='https://cointelegraph.com/news/openai-employee-s-ai-agent-accidentally-sent-442k-to-beggar'>Cointelegraph</link>)

<code>$441,788</code> on paper; the recipient sold some for about <code>$40,000</code>

No limit on payment size; a decimal slip is suspected

A per-payment cap refuses the transfer

<bold>Insurers are walking away.</bold>

- In Nov 2025, Great American, Chubb and W. R. Berkley asked US regulators to let them exclude AI liabilities; an underwriter called model output too much of a black box. An Aon executive's fear was one agent mishap triggering <code>10,000</code> losses at once (<link href='https://techcrunch.com/2025/11/23/ai-is-too-risky-to-insure-say-people-whose-job-is-insuring-risk/'>TechCrunch</link>).

- A January 2026 ISO form lets carriers exclude generative AI harms from standard liability policies. AIUC's report puts more than <code>90%</code> of insurers' agent exposure in policies never designed for it, and a Gallagher survey found <code>1 in 5</code> insurance professionals had clients with AI losses (<link href='https://www.insurancebusinessmag.com/ca/news/technology/insurers-face-hidden-ai-liability-as-agent-risks-multiply-582434.aspx'>Insurance Business</link>).

<bold>Research names the gap.</bold> Hu and Chen's AAMAS 2026 paper argues agents should buy cover from insurers, but checks claims through private audit access and bonded appeals, and leaves cryptographic proof as future work. Its authors call it a design pattern, not a protocol (<link href='https://arxiv.org/abs/2512.08737'>arXiv</link>).

Today's agent insurers estimate risk by watching agents: crypto-focused AgentCover Pro prices from on-chain behaviour and monitoring (<link href='https://techfinancials.co.za/2026/02/13/crypto-insurance-bdic-unveils-agentcover-pro-to-protect-ai-driven-payments-stablecoins-and-cross-chain-transfers/'>TechFinancials</link>). Watching can estimate how often an agent fails. It cannot bound how much it can lose, and insurers need that bound to price a policy.

## Who it's for

The buyer is whoever funds an agent that spends money. Agent platforms are the way to reach them, liquidity providers supply the capital, and anyone the agent pays can check its certificate for free.

Who

Their job

What Ceiling gives them

Pays

Agent owners: builders, small teams and traders running agents that pay for APIs, data, goods or trades

Let the agent spend without risking more than a known amount, and get money back when it is tricked

A proven daily ceiling, cover for losses under it, an insured badge

Premium in USDT0

Agent platforms and wallets: OKX AI listings, agent wallet providers, the <code>14</code> TapeOut agent-chip teams

Offer agent wallets that are safe by default and carry less liability

Certificates and cover they can embed with one call

Nothing; earns a referral share

Liquidity providers

Earn stablecoin yield with a worst case they can see

Premium income; every policy's maximum payout is on-chain

Supplies capital

Counterparties: merchants, APIs, agents hiring agents

Know an agent cannot overspend and has backing before dealing with it

A free certificate check on any agent

Nothing

Verifiers: judges, auditors, journalists

Check claims without trusting Ceiling

The proof re-run in their own browser

Nothing

<bold>Why existing controls leave them exposed.</bold> OKX AI builders can already set spending limits and allowlists (<link href='https://www.okx.com/en-au/learn/okx-ai'>OKX</link>), and MetaMask's Agent Wallet enforces daily limits and allowlists with up to <code>$10,000</code> of Transaction Protection for transactions it deems safe (<link href='https://www.theblock.co/news/business/2026-06-08-metamask-debuts-agent-wallet-giving-ai-bots-self-custody-access-ethereum-403865'>The Block</link>). Those limits live inside the wallet provider, so no counterparty or outside insurer can check them, and the protection is the provider's own promise. Ceiling makes the limit public and provable, and backs the cover with an open pool.

<bold>First customers.</bold> The <code>14</code> TapeOut entries that already put an agent wallet behind a chip get a free certificate and launch pricing. Next come agents listed on OKX AI and agents that buy APIs per call through x402.

## Product walkthrough

Five people touch Ceiling. The owner insures an agent in one sitting, the agent pays through its vault, an LP funds the pool, a claimant gets money back, and anyone can check a certificate without trusting Ceiling.

<bold>Owner: insure an agent</bold> (the DeWEB app, OKX Wallet on X Layer)

- Pick a template (API buyer, shopper, social tipper) and set the limits: per-payment cap, daily cap, a smaller daily cap for payees not on the allowlist, active hours, and the amount above which a payment waits for the owner.

- Watch the chip build and the proof run in the browser: "This agent can never pay out more than $100 a day, or more than $10 a day to payees you haven't approved. Proven for every input."

- Click "Tape out". Ceiling's processor tapes out the chip for a flat USDT0 fee, so the owner needs no BEM, and the chip NFT is sent to the owner.

- Create a vault bound to that chip, register the agent's key, and deposit the agent's spending money in USDT0.

- Choose cover for a 7-day term, up to 7 times the daily ceiling. The pricing chip quotes the premium; once it is paid, the agent gets a public certificate page and an "insured" badge link.

<bold>Agent: pay, and insure itself</bold>

- Pays with <code>vault.pay(payee, amount, memo)</code> using its own key, through the Ceiling SDK, an MCP tool or an Onchain OS skill.

- The vault asks the chip inside the same transaction. The payment goes through, waits for the owner, or is refused, and each outcome is logged with the chip's inputs.

- Before a risky job, it buys or extends its own cover through Ceiling's x402 endpoint, paying the premium in USDT0 with no gas.

<bold>LP: fund the pool</bold>

- Opens the pool page: reserves, live cover, total worst-case exposure, premiums earned, claims paid.

- Deposits USDT0 and receives pool shares.

- Withdraws any capital not backing live cover; the rest frees up as policies expire, within 7 days.

<bold>Claimant: get money back</bold>

- Gets a TapeSend notice, or an alert in the app, for every payment to a payee the owner never approved.

- Files a claim against that payment, using one of two triggers:Payee flagged: a flag source marks the payee within 7 days; pays the loss minus a small deductible.

- Not intended: filed within 24 hours; pays 50% of the loss if the payee hasn't refunded within 72 hours and a reviewer signs off.

- The claims chip computes the payout from the vault's own record of the payment, and the pool pays it. Amount, trigger and payout are public; private evidence goes over encrypted TapeSend.

<bold>Verifier: check without trusting Ceiling</bold>

- Opens any certificate page: processor, chip ID, netlist hash, the rules in plain words, and the proof result with its block number.

- Clicks "Re-check": the browser reads the netlist from X Layer and runs the proof again locally.

- Tries any payment against the chip with a free eval call. If the chip ever breaks its ceiling, the input that shows it can be submitted to an on-chain challenge, which revokes the certificate and pays a bounty.

## Architecture

Three money paths run on X Layer: an agent's payment, a cover purchase and a claim. Each one ends in an <code>eval</code> call on a TapeOut chip, and Ceiling's contracts only gather inputs and move USDT0.

Read each row left to right as one path; the pool sits between the purchase path and the claim path, which lock cover into it and pay out of it. Beside these paths, the prover reads each policy chip's netlist and registers its certificate, the keeper syncs flags and sends TapeSend notices, and the app itself is served from DeWEB.

## The chips

Ceiling runs on three combinational chips on its own processor: one policy chip per agent, plus one shared pricing chip and one shared claims chip. Every rule that decides money is computed inside a chip; contracts only gather the inputs and move funds. The policy chip taped out on mainnet is <code>525</code> NAND. The prototype compiler matched its spec on <code>400,000</code> random and edge-case inputs.

### Policy chip: Ceiling policy interface v1

One chip per agent. The owner's limits are wired in as constants, so the chip cannot be reconfigured after tape-out. Inputs are packed least significant bit first, as TAP-02 requires.

Pins

Name

Meaning

0 to 15

<code>amount</code>

This payment in cents, saturated at <code>65,535</code>

16 to 31

<code>spent</code>

Today's autonomous spend to all payees, cents, saturated

32 to 47

<code>spentNew</code>

Today's autonomous spend to payees not on the allowlist, cents, saturated

48

<code>approved</code>

1 if the payee is on the owner's allowlist

49 to 53

<code>hour</code>

UTC hour, 0 to 23

out 0

<code>pay</code>

Execute now

out 1

<code>hold</code>

Wait for the owner (an owner-released payment is not covered)

Constant

Meaning

Example

<code>capTx</code>

Per-payment cap

<code>$50</code>

<code>capTxNew</code>

Per-payment cap for a payee not on the allowlist

<code>$10</code>

<code>capDay</code>

Daily cap across all payees: the ceiling

<code>$100</code>

<code>capDayNew</code>

Daily cap for payees not on the allowlist

<code>$25</code>

<code>holdAbove</code>

Larger payments wait for the owner

<code>$40</code>

<code>hourStart</code>, <code>hourEnd</code>

Active hours, UTC

<code>0</code>, <code>24</code>

<![CDATA[inHours = hourStart ]]><<![CDATA[= hour ]]><<![CDATA[ hourEnd
okNew   = approved OR (spentNew + amount ]]><<![CDATA[= capDayNew AND amount ]]><<![CDATA[= capTxNew)
capsOk  = amount ]]><<![CDATA[= capTx AND spent + amount ]]><<![CDATA[= capDay AND okNew
pay     = inHours AND capsOk AND amount ]]><<![CDATA[= holdAbove
hold    = inHours AND amount > holdAbove]]>

Sums are computed in 17 bits so they never wrap. The vault must saturate every value at <code>65,535</code>, never truncate, and caps must stay below that value; a truncated <code>$655.36</code> would read as zero.

### Prototype numbers

Measure

Value

Gates

<code>525</code> NAND for mainnet chip #3 (the count changes with the limits); two 9-NAND ripple adders and five constant comparators at 1 to 2 NAND per bit

Netlist

<code>3,297</code> bytes, NAND records only, <code>nState = 0</code>

Spec check

<code>400,000</code> random and boundary inputs, zero mismatches

Eval gas

About <code>1.16M</code>, from about <code>47,000</code> + <code>2,360</code> per NAND, measured on X Layer mainnet with Latch's live chips (13 NAND: <code>77,627</code> gas; 101 NAND: <code>285,431</code> gas)

Cost per payment

About <code>0.000023</code> OKB at <code>0.02</code> gwei

### Pricing chip

One shared chip. Inputs: cover limit <code>L</code> in cents (20 bits), risk flag A (new-payee daily cap above 25% of the ceiling), risk flag B (no hold threshold below the per-payment cap). Output: weekly premium in cents (16 bits).

<![CDATA[premium = max(50, (L >> 7) + A * (L >> 8) + B * (L >> 8))]]>

That is <code>0.78%</code> of the cover limit per week, plus <code>0.39%</code> for each risk flag, with a <code>$0.50</code> minimum. Shifts cost no gates, so the chip is two adders, a comparator and a selector: about <code>300</code> NAND.

### Claims chip

One shared chip. Inputs: the loss in cents, the trigger (0 = payee flagged, 1 = not intended), the cover remaining, and seven facts the claims desk reads from the vault, the flag registry and the review queue: paid by the chip, inside the policy term, payee flagged within 7 days, payee not on the allowlist, filed within 24 hours, refund window passed with no refund, reviewer sign-off. Output: payout in cents.

<![CDATA[eligible = paidByChip AND inTerm AND (trigger == 0 ? flagged : (newPayee AND filedIn24h AND noRefund]]><![CDATA[ AND reviewed]]><![CDATA[))
base     = trigger == 0 ? loss : loss >> 1
payout   = eligible ? min(max(base - 100, 0), remaining) : 0]]>

The <code>$1</code> deductible and the 50% share keep small claims cheap to settle, but they do not stop an owner who pays an address they control and then claims. So in v1 only flagged-payee claims pay automatically; "not intended" claims also need a reviewer's sign-off. Target: about <code>300</code> NAND.

### Costs on X Layer

Read from mainnet at block <code>77,702,009</code> on Dec 5, 2026:

Item

Cost

Create Ceiling's processor (<code>createCPU</code>)

<code>0.1</code> BEM, once

Mint NAND transistors

<code>0.01</code> BEM protocol fee per mint call; mint price <code>0</code> on an own processor

Tape out one chip

<code>0.0013</code> OKB plus gas

Open a container (site and TapeSend identity)

<code>0.08</code> OKB, once

<code>.tape</code> name binding

Monthly fee <code>0</code> today

Gas price

<code>0.02</code> gwei

### Stretch: a REF cell library

Tape out the adder and comparator cells once, then build each agent's chip as REF records with its caps wired to the constant signals 0 and 1. Tape-out burns only top-level gates, so each new agent costs a few transistors, and each cell's proof is done once. Ship this only after the flat chips work end to end.

## The proof

The prover reads a chip's netlist bytes from X Layer and asks a solver for any input that breaks a property. When none exists, the property holds for all <code>2^54</code> inputs, and that result becomes the agent's certificate. On the prototype, Z3 proves all six properties in under <code>50</code> ms.

Property

What it guarantees

Prototype

P1

<code>pay</code> implies <code>amount <= capTx</code>

Proven, <code>2</code> ms

P2

<code>pay</code> implies <code>spent + amount <= capDay</code>

Proven, <code>20</code> ms

P3

<code>pay</code> and a payee not on the allowlist imply <code>spentNew + amount <= capDayNew</code>

Proven, <code>13</code> ms

P4

<code>pay</code> and a payee not on the allowlist imply <code>amount <= capTxNew</code>

Proven, <code>4</code> ms

P5

<code>pay</code> implies the hour is inside the active window

Proven, <code>3</code> ms

P6

<code>pay</code> and <code>hold</code> are never both 1

Proven, <code>1</code> ms

A chip compiled with a <code>$120</code> daily cap but certified at <code>$100</code> fails P2 in <code>19</code> ms, and the solver returns the exact input that breaks it.

<bold>How a proof runs</bold>

- Pin a block. Read <code>circuitInfo(id)</code> and <code>netlist(id)</code>, and record the circuit implementation behind the beacon, as TAP-02 section 7 asks of verifiers.

- Decode the records and reject anything TAP-02 calls malformed. v1 accepts NAND-only netlists with <code>nState = 0</code>; REF and LATCH are refused for now.

- Turn each NAND into a Boolean formula over the 54 input bits, read the two outputs as <code>pay</code> and <code>hold</code>, and rebuild <code>amount</code>, <code>spent</code>, <code>spentNew</code> and <code>hour</code> as bit-vectors.

- For each property, ask the solver for an input where it fails. No such input means proven; an input found is a counterexample.

<bold>From chip to ceiling.</bold> The six properties plus three vault facts give the daily ceiling: the vault saturates every value, resets its counters at the UTC day boundary, and moves money on the agent's key only when <code>pay</code> is 1. Together they mean autonomous outflow per UTC day is at most <code>capDay</code>, and at most <code>capDayNew</code> to payees not on the allowlist. The certificate pins the vault's code hash, so a different vault voids it.

<bold>Certificate.</bold> A JSON file on DeWEB, with its hash registered on-chain:

<![CDATA[{
  "format": "ceiling-cert/1", "tap02": "draft 2026-09-28",
  "chainId": 196, "block": 0, "processor": "0x...", "circuitId": 0,
  "netlistKeccak": "0x...", "nIn": 54, "nOut": 2, "nState": 0, "gates": 531,
  "circuitImplementation": "0x...", "refClosure": [], "vaultCodehash": "0x...",
  "params": { "capTx": 5000, "capTxNew": 1000, "capDay": 10000, "capDayNew": 2500, "holdAbove": 4000, "hourStart": 0, "hourEnd": 24 },
  "properties": { "P1": "proven", "P2": "proven", "P3": "proven", "P4": "proven", "P5": "proven", "P6": "proven" },
  "ceilingPerDay": 10000, "ceilingPerWeek": 70000, "riskFlags": { "A": false, "B": false },
  "solver": "z3 4.x", "provedAt": "2026-12-06T00:00:00Z"
}]]>

<bold>Three ways to check it without trusting Ceiling</bold>

- <bold>In the browser.</bold> The DeWEB app bundles a SAT solver compiled to JavaScript, reads the netlist from X Layer, and re-runs the six checks on the visitor's machine. Keep the bundle under DeWEB's per-file size limit.

- <bold>From a terminal.</bold> <code>ceiling prove <processor> <circuitId></code> runs the same checks in Node and can emit a DRAT proof for an independent checker such as drat-trim.

- <bold>On-chain challenge.</bold> Anyone can call <code>challenge(certId, inputs)</code> on the certificate registry. It evaluates the chip on those inputs and checks the same arithmetic in Solidity; a single breaking input revokes the certificate, stops new cover on that chip, and pays a bounty. The pool's exposure stays capped by each policy's cover limit, even if a certificate turns out wrong.

## Contracts

Seven small Solidity contracts on X Layer, with no upgrade path. Each one either gathers inputs for a chip or moves money on a chip's answer. Agent funds sit in a plain vault, not in a TapeOut container: Latch tried container custody first, left <code>15</code> USDT0 stuck behind a protocol fee, and moved to its own vault.

Contract

Holds

Key functions

Who can call

<code>CeilingVault</code> (one clone per agent)

The agent's USDT0, its allowlist, today's counters, every payment record

<code>pay(payee, amount, memo)</code>, <code>release(payId)</code>, <code>setAllowed(payee, on)</code>, <code>setAgent(key)</code>, <code>withdraw(to, amount)</code>, <code>refund(payId, amount)</code>

Agent key: <code>pay</code>. Owner: everything else. Payee: <code>refund</code>

<code>VaultFactory</code>

One fixed vault implementation

<code>create(owner, agent, processor, circuitId)</code> (EIP-1167 clone)

Anyone

<code>CertificateRegistry</code>

Each certificate: chip, limits, ceiling, risk flags, JSON hash, status

<code>register(cert, sig)</code>, <code>challenge(certId, inputs)</code>, <code>isValid(certId)</code>

Prover key: <code>register</code>. Anyone: <code>challenge</code>

<code>CoverDesk</code>

Every policy: vault, certificate, cover limit, term, cover remaining

<code>quote(certId, limit)</code>, <code>buy(vault, certId, limit, maxPremium)</code>, <code>expire(policyId)</code>

Anyone pays a premium; anyone expires a finished policy

<code>CoverPool</code>

LP capital in USDT0; locked cover

<code>deposit(assets)</code>, <code>withdraw(shares)</code>, <code>lock</code>, <code>unlock</code>, <code>payClaim</code>

LPs: deposit, withdraw free capital. <code>CoverDesk</code>: lock, unlock. <code>ClaimsDesk</code>: payClaim

<code>ClaimsDesk</code>

Every claim and its facts

<code>file(policyId, payId, trigger)</code>, <code>review(claimId, ok)</code>, <code>settle(claimId)</code>

Owner: <code>file</code>. Reviewer: <code>review</code>. Anyone: <code>settle</code>

<code>FlagRegistry</code>

First flag time and source per address

<code>flag(who, source, evidence)</code>, <code>flaggedAt(who)</code>

Listed flaggers

<bold>What </bold><bold><code>pay</code></bold><bold> does</bold>, in one transaction:

- Check the caller is the agent key, and roll the counters if the UTC day has changed.

- Pack the inputs: amount, <code>spent</code> and <code>spentNew</code> saturated at <code>65,535</code> cents, the allowlist bit, the UTC hour.

- Call <code>processor.eval(circuitId, inputs)</code> and read <code>pay</code> and <code>hold</code>.

- On <code>pay</code>: transfer USDT0 and add the amount to the counters. On <code>hold</code>: queue it for the owner. Otherwise: refuse.

- Emit <code>Payment(payId, payee, amount, approved, outcome, inputs, circuitId)</code>, which claims read later.

<bold>What </bold><bold><code>buy</code></bold><bold> checks</bold>: the certificate is valid, the vault is a clone of the pinned implementation bound to the certified chip, the cover limit is at most <code>7 x capDay</code>, and the pool's free capital covers it. It then takes the premium from <code>quote</code>, which calls the pricing chip: <code>85%</code> goes to the pool and <code>15%</code> to the treasury. Finally it locks the cover limit in the pool for 7 days.

<bold>What </bold><bold><code>settle</code></bold><bold> does</bold>: it reads the payment from the vault, the flag time from <code>FlagRegistry</code>, the refund state and the review, and feeds the seven facts to the claims chip. It pays the chip's answer from the pool back into the vault, so the agent's balance is made whole.

<bold>Invariants to test</bold>

- Per vault and UTC day, payments with outcome <code>pay</code> total at most <code>capDay</code>, and at most <code>capDayNew</code> to payees not on the allowlist.

- The pool's locked cover never exceeds its assets, so cover is never sold beyond free capital.

- Payouts on a policy never exceed its cover limit, and each payment is claimed at most once.

- Only <code>ClaimsDesk</code> moves pool money out, apart from LP withdrawals of free capital.

- Owner-released payments and owner withdrawals never count as covered losses.

## Pricing

v1 charges <code>0.78%</code> of the cover limit per week, plus <code>0.39%</code> for each of two risk flags, with a <code>$0.50</code> minimum. The proven ceiling caps how much cover an agent can buy: at most 7 days of its daily ceiling.

<![CDATA[\text{premium} = \max\left(50,\ \left\lfloor \frac{L}{128} \right\rfloor + (A + B)\left\lfloor \frac{L}{256} \right\rfloor\right) \text{ cents},\quad L \le 7 \times \text{capDay}]]>

Term

Value

Cover limit <code>L</code>

Chosen by the owner, in cents, at most <code>7 x capDay</code>

Term

7 days; renew weekly

Flag A

Daily cap for payees not on the allowlist is above 25% of the ceiling

Flag B

No hold threshold below the per-payment cap

Deductible

<code>$1</code> per claim

Split

<code>85%</code> to the pool, <code>15%</code> to the treasury

Agent

Ceiling per day

Flags

Cover bought

Premium per week

API buyer: <code>$5</code> a day to new APIs, holds payments over <code>$10</code>

<code>$20</code>

none

<code>$140</code>

<code>$1.09</code>

Social tipper: <code>$10</code> a day to anyone, holds tips over <code>$5</code>

<code>$10</code>

A

<code>$70</code>

<code>$0.81</code>

Shopper: <code>$50</code> a day to new stores, no hold

<code>$100</code>

A, B

<code>$200</code>

<code>$3.12</code>

<bold>Why these numbers.</bold> Nobody has public loss data for agent wallets yet, so v1 starts high on purpose. With <code>85%</code> of premium going to the pool, base cover breaks even if about 1 policy in 45 per week files a claim that uses 30% of its limit; that rate is an assumption, not data. Every claim is public, so the claims log becomes the first open loss table for agent wallets, and later prices come from it.

<bold>Repricing.</bold> A pricing chip never changes. A new price means a new chip, which <code>CoverDesk</code> switches to for new policies only after a 48-hour timelock; live policies keep their price. Next steps once there is data: a no-claims discount, and separate rates per template.

## Claims

v1 covers two things: a payment the chip allowed to a payee later flagged as a scam, which pays automatically, and a payment to a payee the owner never approved and never intended, which pays half after review. Everything else is excluded.

Trigger

What must be true

Pays

When

A: payee flagged

The chip allowed the payment, inside the policy term, and a listed source flags the payee no later than 7 days after it

Loss minus <code>$1</code>

As soon as the flag is on-chain; anyone can call <code>settle</code>

B: not intended

The chip allowed the payment to a payee not on the allowlist, the claim is filed within 24 hours, the payee has not refunded after 72 hours, and a reviewer approves

50% of the loss, minus <code>$1</code>

After 72 hours and review

Every payout is capped by the cover remaining on the policy, and each payment can be claimed once.

<bold>Excluded</bold>

- Payments the owner released from the hold queue, owner withdrawals, and anything done with the owner's key

- Trigger B on payees the owner put on the allowlist

- Trading losses, price moves, gas and fees

- Payments before the policy started or after it ended

- Payments from a vault or chip other than the certified ones

<bold>Flag sources.</bold> A keeper writes flags to <code>FlagRegistry</code> with a source code and an evidence hash:

- GoPlus malicious-address API: free, and answers by address (<link href='https://docs.gopluslabs.io/reference/malicious-address-api'>GoPlus docs</link>).

- OKX Onchain OS security scan run on the payment itself.

- Ceiling's flag desk: two of three signers, with evidence published on DeWEB.

A flag counts only when it is recorded after the payment and within seven days. A flag that already existed does not make later payments claimable. Allowlisted payees are excluded from both triggers. v2 feeds the flag into the policy chip as an input, so the vault refuses flagged payees outright.

<bold>Filing and evidence.</bold> Owners file with <code>ClaimsDesk.file</code> and need nothing else. An owner who has opened their chip's container can file a "not intended" claim as a TAP-12 commitment instead: the evidence stays sealed, and the TapeSend hub fixes the filing time on-chain. The reviewer answers with a public TAP-12 verdict, so anyone can rebuild every decision.

<bold>Review in v1.</bold> Trigger B goes to a 2-of-3 claims desk run by the team, which must decide within 72 hours of the refund window closing. A reviewer cannot raise a payout: the claims chip computes it, and a reviewer can only approve or reject. v2 replaces the desk with a bonded dispute game, the pattern TapeOut's open Circuit Jobs proposal describes.

## Pool and proof of solvency

The v1 pool is fully reserved: it never sells more cover than the USDT0 it holds, so it can pay every live policy's worst case at the same moment. Anyone can check this on-chain at any block.

<bold>How it works</bold>

- LPs deposit USDT0 and receive shares. Premiums raise the share price; claims lower it.

- Each policy locks its cover limit for its 7-day term. <code>buy</code> reverts if locked cover would exceed the pool's assets.

- LPs can withdraw free capital (assets minus locked) at any time. Locked capital frees up as policies expire or are paid out, within 7 days.

<bold>Proof of solvency.</bold> Two numbers carry it: <code>totalAssets()</code> and <code>locked()</code>, the sum of cover remaining on live policies. The contract keeps <code>locked <= totalAssets</code> on every purchase, and the pool page shows both with the block number. Each policy's maximum payout is its cover limit, which can never exceed 7 days of a proven ceiling. OKX's Proof of Reserves shows an exchange can pay its depositors; this shows a pool can pay every policy's worst case at once.

<bold>Why full reserving matters here.</bold> An Aon executive's worry, as TechCrunch reported it, was one AI mishap triggering <code>10,000</code> losses at once. A fully reserved pool survives exactly that case: every loss is capped by a chip, and every cap is reserved in advance.

<bold>LP return, as a formula.</bold> Weekly return before claims = <code>0.85 x premium rate x utilization</code>. At the base rate and full utilization that is <code>0.66%</code> a week, before claims; claims, idle capital and the risk-flag mix all move it. Publish it as a formula with live inputs, never as a promised APR.

<bold>Launch capital.</bold> The team seeds the pool with an amount it can afford to lose, for example <code>200</code> USDT0, and outside LP deposits open after the demo. Total cover sold can never exceed the pool.

<bold>v2.</bold> Reserve against stress-tested losses instead of every cap, add a junior tranche that takes first losses, and bring in a licensed reinsurer for the senior layer.

## Ecosystem integration

Ceiling uses TapeOut where only TapeOut works, the chips and their proofs, and X Layer where the agent economy already runs: USDT0, x402 and OKX's agent stack. Every row below leaves something a judge can check on-chain or open in a browser.

<bold>TapeOut</bold>

Piece

How Ceiling uses it

What a judge can check

Circuits: own processor, <code>tapeout</code>, <code>eval</code>

Three chip types; every payment, quote and claim calls <code>eval</code>

Processor address, circuit IDs, live <code>eval</code> on any input

TAP-02

Netlists built to the spec; the prover records what section 7 asks of verifiers

Certificate fields: block, implementation, REF closure

Containers

Ceiling's container holds the site and the TapeSend identity; owners can open their chip's container

Container addresses from the opener

DeWEB and TapeKit

The app and every certificate page are served from chain at <code><circuit>-2-<processor>.tapekit.org</code> and a <code>.tape</code> name

Byte-for-byte SHA-256 checks in the gateway's status page

TapeSend hub

Notices to each agent chip's endpoint: new payee paid, cover bought, claim settled

<code>Sent</code> events from Ceiling's container

TAP-12

"Not intended" claims as sealed commitments, answered by public verdicts

Commitment and verdict records in the hub

TapeCode

Builds the public landing and docs site from the product brief, then deploys it to DeWEB

The site and its audit report

FabX

The adder and comparator cells are fixed specs of the kind FabX miners compete on; any smaller verified design cuts gas on every insured payment

Gate counts before and after

BEM and transistors

<code>0.1</code> BEM to create the processor; NAND mints for every chip; each insured agent burns about <code>525</code> NAND

Burn per tape-out in the transistor contract

Ceiling also gives TapeOut's open proposals a business reason: bounded payment delegation for container agents (idea #40), a policy circuit gate (#81) and settling agent jobs by a dispute game (#82).

<bold>X Layer and OKX</bold>

Piece

How Ceiling uses it

What a judge can check

USDT0 (<code>0x779D…3736</code>, 6 decimals, EIP-3009)

Agent spending money, premiums, payouts, LP capital (<link href='https://developers.bitgo.com/docs/okbxlayer-erc20-tokens'>BitGo token list</link>)

Transfers on OKLink

x402 through OKX's facilitator

Agents buy cover over HTTP 402 with no gas; network <code>eip155:196</code>, <code>exact</code> scheme (<link href='https://web3.okx.com/onchainos/dev-docs/payments/methods-onetime'>Onchain OS docs</link>)

A paid call and its settlement transaction

OKX Agentic Wallet and Onchain OS

The agent key can be an Agentic Wallet; a Ceiling skill and MCP tool let Onchain OS agents pay through their vault (<link href='https://www.okx.com/en-sg/learn/agent-payments-protocol'>OKX APP</link>)

The skill in a public repo

OKX AI marketplace

The certificate link and insured badge go in agent listings; listed agents are the first outside customers (<link href='https://www.okx.com/en-au/learn/okx-ai'>OKX AI</link>)

Listings that show the badge

OKX Onchain OS security

One of the three flag sources for claims

Flags with source code 2 in <code>FlagRegistry</code>

APP escrow (coming soon, per OKX)

v2 claim trigger: an escrow dispute won but left unpaid

Not in v1

## Security, abuse and legal framing

The chip bounds what the agent's key can do; the contracts bound what the pool can pay; the owner's key is out of scope and excluded. The table lists what can go wrong and what stops it.

Threat

Effect

What stops it

Agent is prompt-injected and pays a scammer

Loss up to the daily caps

The chip refuses anything past the caps; triggers A and B pay back what got through

Agent key is stolen

Same as above: the key can only call <code>pay</code>

Same caps; the owner rotates the key with <code>setAgent</code>

Owner key is stolen

Everything in the vault

Excluded; recommend a hardware or multisig owner

Owner pays an address they control, then claims

Pool pays for a fake loss

Trigger B needs review; trigger A needs an outside flag; <code>$1</code> deductible; payouts go back into the vault; a cap on claims per term

False flags from a compromised flagger key

Wrong automatic payouts

Listed sources only; the flag desk is 2 of 3; the keeper key cannot pay anything; v2 uses staked flaggers

Wrong certificate (compiler or prover bug)

The agent can lose more than its certificate says

Anyone can submit the breaking input on-chain: the certificate is revoked and a bounty paid. Pool exposure stays capped by cover limits

Vault truncates a value instead of saturating it

A large payment reads as small

Saturating packing, fuzz tests, and the vault code hash pinned in every certificate

Processor implementation changes behind its beacon

Chip behaviour could change

Certificates record the implementation; the keeper pauses new cover if it changes. An open TAP pull request says X Layer's circuit beacon is already renounced

Bug in the claims path

Pool drained

Only <code>ClaimsDesk</code> can pay; payouts capped per policy; a breaker that can only pause payouts above a daily share of the pool

Many agents fail at once

Many claims together

Full reserving: every cap is funded in advance

Tampered front end

Owner signs the wrong thing

The app is served from DeWEB with SHA-256 checks and no off-chain scripts

<bold>Testing before any mainnet send</bold>

- Foundry unit tests and fuzz tests for every invariant in Contracts.

- Fork tests against X Layer mainnet with the real processor and USDT0. Latch's rule is a good one: rehearse on a fork first, then send.

- A second reviewer, a person or a separate model, reads the vault and the claims desk before launch.

- Small caps at launch: about <code>$100</code> a day per agent and about <code>$200</code> of cover per policy.

<bold>Legal framing.</bold> v1 is discretionary cover, not insurance: payouts follow published rules, but the product promises no regulated insurance contract. Nexus Mutual has sold on-chain cover this way since 2019 (<link href='https://nexusmutual.io/blog/the-state-of-crypto-insurance-q2-2026'>Nexus Mutual</link>). The product should say "cover" throughout and use "insurance" only to name the category. Get a lawyer's review before taking outside LP money; regulated reinsurance comes later, through a licensed partner.

## Business model and go-to-market

Ceiling earns <code>15%</code> of every premium, plus a flat setup fee per agent. It reaches buyers through the places their agents already live: TapeOut's own agent projects, OKX AI listings, Onchain OS skills and x402 directories.

Revenue line

Price

Who pays

Share of premiums

<code>15%</code> of each premium

Agent owners, or agents paying over x402

Setup

Flat <code>$1</code> per agent, set above the tape-out fee and gas

Agent owners

Certificates for outside chips

<code>$5</code> per certificate over x402

Platforms and other TapeOut projects

Later: loss data and enterprise underwriting

Subscription

Insurers, wallet providers

<bold>Why owners pay, and keep paying</bold>

- A week of full cover costs 5% to 11% of one day's ceiling, and cover lapses the week they stop paying.

- Tighter chips get cheaper cover, so owners keep their limits tight. That is the behaviour insurers want, and Ceiling's price rewards it.

- The insured badge and certificate link help an agent get hired on OKX AI, where reputation already decides who gets work.

- Claims settle in hours, on-chain, with a public rule. Card-style chargebacks do not exist for stablecoin payments.

<bold>How to reach them</bold>

Segment

Channel

First move

The <code>14</code> TapeOut agent-chip teams

Event Telegram, their GitHub repos

A free certificate for their chip, then launch-priced cover

OKX AI builders: trading, on-chain and research agents

OKX AI listings, Onchain OS plugin listing

Insured badge in the listing; a <code>ceiling</code> skill that pays through a vault

Agents buying APIs per call

x402 discovery listings

List the cover endpoint so agents can find and buy it

Agent wallet platforms

Partnerships after the hackathon

Embed certificates and cover in their wallet setup

LPs

X Layer ecosystem channels

Live solvency page and a weekly claims report

<bold>Where the market is.</bold> AIUC raised <code>$40M</code> in September 2026, <code>$55M</code> in total, to certify agents by running each through about <code>5,000</code> attack combinations (<link href='https://siliconangle.com/?p=847003'>SiliconANGLE</link>). Testing estimates how often an agent fails. Ceiling sells the piece testing cannot give a wallet: a proven bound on what it can lose.

<bold>Numbers to show at Demo Day</bold>

- Agents insured, with at least 3 owned by people outside the team

- Cover sold and premiums collected, in USDT0

- At least one real claim paid on mainnet

- Certificates issued, including chips from other teams

- Payments routed through vaults, with the count the chips refused

## Build plan

Build in the order that makes the demo real fastest: chips on mainnet tonight, one insured agent end to end by Sunday night, a real claim paid by Monday afternoon, and submission by Monday 23:00 IST. That leaves six hours of buffer before the hard deadline at 05:29 IST on Tuesday. Times below are IST.

Bars are working blocks in IST, shaded bands are sleep, and the diamond at the end of each bar is that phase's gate from the lists below. The only fixed date is the hard deadline.

<bold>Before starting:</bold> about <code>0.15</code> OKB and <code>0.2</code> BEM on X Layer, about <code>250</code> USDT0 (pool seed, demo spend, premiums), an OKX API key for the x402 facilitator, and a fresh deployer wallet that is not a vault's owner.

<bold>Repo layout</bold>

<![CDATA[ceiling/
  chips/        compiler (TypeScript), specs, generated netlists, tests
  prover/       netlist to SAT, CLI, browser bundle, certificate writer
  contracts/    Foundry: vault, factory, registry, cover desk, pool, claims, flags
  app/          single-file DeWEB build, Satoshi embedded, no off-chain scripts
  api/          x402 cover endpoint, tape-out service, keeper
  agent/        SDK, MCP tool, Onchain OS skill, demo agent
  deployments/  xlayer-mainnet.json: processor, circuit IDs, contract addresses]]>

<bold>Phase 1, Sat 19:00 to 02:00: chips on mainnet</bold>

- Port the prototype compiler to TypeScript so the browser and the CLI share it

- Build the pricing and claims chips with spec functions and randomized tests

- Prover CLI: read netlist bytes, prove P1 to P6, write the certificate JSON

- Rehearse on a mainnet fork, then <code>createCPU</code> ("Ceiling"), mint NAND, tape out the pricing chip, the claims chip and the first demo policy chip

- Gate: on-chain <code>eval</code> matches local simulation on <code>10,000</code> random inputs for all three chips, and the prover passes on bytes read from mainnet

<bold>Phase 2, Sun 08:00 to 24:00: contracts and the first insured agent</bold>

- Vault and factory with saturating packing; unit and fuzz tests for the daily-cap invariants

- Certificate registry with on-chain <code>challenge</code>; cover desk; pool; claims desk; flag registry

- Fork tests with the real processor and USDT0, then deploy and seed the pool with <code>200</code> USDT0

- Insure your own agent from a script: chip, certificate, vault, premium, policy

- Owner flow and certificate page in the app, with in-browser re-check

- Gate: one agent insured end to end on mainnet, one payment refused by the chip, and the certificate re-checks in a browser

<bold>Phase 3, Mon 08:00 to 17:00: agents, x402 and a real claim</bold>

- x402 cover endpoint on OKX's facilitator; SDK and MCP tool with <code>pay</code> and <code>buyCover</code>

- Demo agent (an LLM with the MCP tool) pays real APIs through its vault

- Staged prompt injection against your own agent: the chip blocks the big transfer, a small payment leaks to a demo scam address, the flag desk flags it, and anyone settles the claim

- Keeper: flag sync, TapeSend notices, policy expiry

- Publish the app to DeWEB, bind a <code>.tape</code> name, and check the gateway's status page

- Outreach: certificates for other teams' chips where their pins allow a bound, and cover for at least 3 outside agents

- Gate: app live on DeWEB, one claim paid on mainnet, at least 3 outside agents insured

<bold>Phase 4, Mon 17:00 to 23:00: story and submission</bold>

- README: addresses, circuit IDs, certificate links, how to verify, what was built during the event

- Record and edit the video to the script below

- Fill the form, post the X thread tagging X Layer and TapeOut, post a Chinese summary and an update in the event Telegram

- Gate: form submitted by 23:00 IST Monday

<bold>Cut order if behind.</bold> Cut from the top; never cut the bottom item.

- REF cell library

- TAP-12 claim records (file on-chain only)

- TapeCode docs site

- Trigger B review flow (ship trigger A only)

- In-browser re-check (keep the CLI and the on-chain challenge)

- x402 endpoint (agents buy cover through the app)

- Never cut: chips on mainnet, a certificate with proof, an insured agent with one real paid claim, the DeWEB app and the video

<bold>Rules for every mainnet send:</bold> rehearse on a fork first, simulate every transaction, save progress so scripts can resume, and keep caps small. These rules come from Latch's go-live scripts, which shipped cleanly on the same chain.

## Demo video script

Three minutes, everything live on mainnet, real transaction hashes on screen. The video shows a ceiling proven, cover bought, an attack contained, and a claim paid, in that order.

Time

On screen

Voiceover

0:00 to 0:20

The Lobstar Wilde transfer, then the Grok wallet headline

"In February an AI agent was asked for 4 SOL and sent $441,000 in tokens. In May, Grok was talked into sending $150,000. Neither wallet had a ceiling."

0:20 to 0:35

The insurers' exclusion headline

"And insurers are walking away. One underwriter called AI too much of a black box."

0:35 to 0:55

The policy chip's gates, then its netlist bytes on X Layer

"On TapeOut, an agent's money rules can be a chip. A chip has a finite set of inputs, so we can check every one of them. The worst case stops being a guess."

0:55 to 1:35

The DeWEB app: set limits, chip builds, six proofs go green in the browser, tape-out, vault, cover bought for <code>$1.09</code>

"I set a $20 daily ceiling. The proof runs right here in the browser. The chip goes on X Layer, and a week of cover costs a dollar."

1:35 to 2:15

Terminal: the agent reads a poisoned API page, tries <code>$5,000</code> and is refused; a small payment to a new address goes through; the flag lands; <code>settle</code> pays it back into the vault

"Now I attack my own agent. It tries to send $5,000. The chip says no. A few dollars slip through to a scam address, inside the cap. It gets flagged, and anyone can settle the claim. The pool pays the vault back."

2:15 to 2:35

The pool page: assets against locked cover, insured agents including other teams'

"Every policy's worst case is reserved in advance. If ten thousand agents fail at once, the pool still pays."

2:35 to 2:50

A <code>402</code> response, then a paid cover purchase with no gas

"Agents can buy their own cover over x402, in USDT0."

2:50 to 3:00

Logo, processor address, circuit IDs

"Insurers can't read an LLM. They can read a chip. This is Ceiling, on X Layer."

<bold>Production notes</bold>

- Record at 1080p with the cursor visible, and put the OKLink transaction pages on screen for every on-chain step.

- Add English and Chinese subtitles: TapeOut's team and much of its community read Chinese first.

- Label the attack as staged against your own agent. Judges reward honesty about what is real.

## Submission form answers and judging map

Draft answers for the Google Form; replace each <code>0x...</code> with the real value from <code>deployments/xlayer-mainnet.json</code> before sending.

Field

Answer

Project

Ceiling: insurance for AI agents, priced by proof

Product

Ceiling reads an AI agent's money rules from a TapeOut chip on X Layer, proves the most the agent can ever lose, and sells cover for exactly that amount in USDT0. Payments run through a vault that asks the chip first; claims are computed by a claims chip and paid from a fully reserved pool.

Target users and how to reach them

Owners of agents that spend money: TapeOut agent projects, OKX AI listings, Onchain OS agents and x402 API buyers. Reached through the event community, OKX AI listings, an Onchain OS skill and x402 directories; liquidity providers through X Layer channels.

Revenue model

<code>15%</code> of every premium, a flat <code>$1</code> setup fee per agent, and <code>$5</code> per certificate for chips built elsewhere.

Why users pay and keep using

Standard business policies now exclude AI. A week of cover costs 5% to 11% of one day's ceiling, claims settle on-chain in hours, and the insured badge helps agents win work on OKX AI. Cover lapses weekly, so it renews weekly.

Processor and circuit IDs

Processor <code>0x...</code>; pricing chip <code>#1</code>; claims chip <code>#2</code>; policy chips <code>#3</code> onward

Access link

<code>https://<circuit>-2-<processor>.tapekit.org</code>, the <code>.tape</code> name, and the GitHub repo

TapeOut features used

Own processor, tape-out, and <code>eval</code> in every payment, quote and claim; netlist proofs following TAP-02; containers; DeWEB served through TapeKit; TapeSend notices and TAP-12 claim records; TapeCode docs site; FabX-style cells; BEM for the processor and transistor mints

Built during the event

All of it: a new project started after the event opened

Demo video

YouTube link, under 3 minutes

Criterion

What Ceiling shows

Evidence a judge can open

User value and commercial potential

A product for a gap insurers have named in public, with revenue from day one

Premiums and a paid claim on OKLink; the insurers' exclusion coverage

Innovation

Cover priced from a proof, chips that read chips, and a fully reserved pool whose worst case is known

Certificates, the browser re-check, the on-chain challenge

Ecosystem integration

Circuits in every money path, DeWEB, TapeSend and TAP-12, x402 through OKX's facilitator, USDT0

Processor, circuit IDs, the DeWEB status page, <code>Sent</code> events

Product readiness and UX

Insure an agent in one sitting, no BEM needed, agents buy their own cover

The live DeWEB app; the x402 endpoint

Demo video

Problem, live proof, contained attack and paid claim in three minutes

The video

## Risks, open questions and next milestones

The biggest risks are setup friction on mainnet, getting outside users in two days, and claims fraud; each has a fallback that keeps the demo real. Prize money is paid in milestone stages, so the milestones after the event matter as much as the demo.

Risk

Fallback

BEM is hard to buy on X Layer in small amounts

Latch's scripts pay BEM fees on X Layer, so a route exists; ask in the event Telegram for the current one first thing

<code>createCPU</code> reverts

Latch's notes name the usual causes: a name already taken, and the mint price setting. Pick a unique name and simulate first

OKX facilitator key takes time

Sell cover in the app by direct USDT0 transfer; x402 moves down the cut order

No outside agents by Monday

Certificates for other teams' chips still show reach; offer three TapeOut teams free cover for the first week

No listed source will flag the demo scam address

Use the flag desk with published evidence, and label the incident as staged

Gas spikes make <code>1.2M</code>-gas payments costly

REF cell library, or narrower amount fields

A judge asks whether this is regulated insurance

Discretionary cover, with the legal framing from the security section

The deadline moves

It is marked provisional; watch the event page and Telegram daily

<bold>Open questions for the TapeOut team</bold> (ask in the event Telegram)

- Can outside projects post FabX design tasks?

- Is X Layer's circuit beacon renounced, as an open TAP pull request says?

- How does the TapeKit gateway treat a DeWEB site's calls to an off-chain API?

- Is TAP-12 support planned in TapeOut's messaging clients?

<bold>After the hackathon</bold>

Milestone

Target

Done when

Open beta

2 weeks after the event

<code>50</code> insured agents, automated flag sources, outside review of the vault and claims desk

Distribution

6 weeks

REF cell library live, Onchain OS skill published, insured badge in OKX AI listings, staked flaggers

Scale

3 months

Bonded dispute game for trigger B, junior and senior pool tranches, first reinsurance talks, APP escrow trigger once OKX ships escrow

Loss table

Each quarter

A public report of every claim, loss and payout: the first open loss table for agent wallets

## Sources

- <link href='https://cointelegraph.com/news/openai-employee-s-ai-agent-accidentally-sent-442k-to-beggar'>Cointelegraph: Lobstar Wilde transfer</link>

- <link href='https://beincrypto.com/grok-wallet-bankr-drb-prompt-injection/'>BeInCrypto: Grok wallet drain</link> and <link href='https://oecd.ai/en/incidents/2026-05-04-4a73'>OECD AI incident record</link>

- <link href='https://www.securityweek.com/prompt-injection-attacks-trick-ai-agents-into-making-crypto-payments/'>SecurityWeek: prompt injections that trick agents into paying</link>

- <link href='https://techcrunch.com/2025/11/23/ai-is-too-risky-to-insure-say-people-whose-job-is-insuring-risk/'>TechCrunch: insurers seek AI exclusions</link>

- <link href='https://www.insurancebusinessmag.com/ca/news/technology/insurers-face-hidden-ai-liability-as-agent-risks-multiply-582434.aspx'>Insurance Business: AIUC's Underwriting the Agent Economy</link>

- <link href='https://arxiv.org/abs/2512.08737'>Hu and Chen, Insured Agents (AAMAS 2026)</link>

- <link href='https://techfinancials.co.za/2026/02/13/crypto-insurance-bdic-unveils-agentcover-pro-to-protect-ai-driven-payments-stablecoins-and-cross-chain-transfers/'>TechFinancials: AgentCover Pro</link>

- <link href='https://siliconangle.com/?p=847003'>SiliconANGLE: AIUC raises $40M</link>

- <link href='https://www.okx.com/en-au/learn/okx-ai'>OKX AI marketplace</link> and <link href='https://www.okx.com/en-sg/learn/agent-payments-protocol'>OKX Agent Payments Protocol</link>

- <link href='https://web3.okx.com/onchainos/dev-docs/payments/methods-onetime'>Onchain OS x402 seller docs</link>

- <link href='https://www.theblock.co/news/business/2026-06-08-metamask-debuts-agent-wallet-giving-ai-bots-self-custody-access-ethereum-403865'>The Block: MetaMask Agent Wallet</link>

- <link href='https://developers.bitgo.com/docs/okbxlayer-erc20-tokens'>BitGo: X Layer token list (USDT0)</link>, cross-checked on-chain

- <link href='https://docs.gopluslabs.io/reference/malicious-address-api'>GoPlus malicious-address API</link>

- <link href='https://nexusmutual.io/blog/the-state-of-crypto-insurance-q2-2026'>Nexus Mutual: State of Crypto Insurance, Q2 2026</link>

- <link href='https://github.com/TapeOutProtocol/TAPs'>TapeOut TAPs: TAP-02, TAP-10, TAP-12 and open ideas</link>, including <link href='https://github.com/TapeOutProtocol/TAPs/issues/40'>idea #40</link>, <link href='https://github.com/TapeOutProtocol/TAPs/issues/81'>#81</link>, <link href='https://github.com/TapeOutProtocol/TAPs/issues/82'>#82</link> and <link href='https://github.com/TapeOutProtocol/TAPs/pull/107'>PR #107</link>

- <link href='https://github.com/sollid-web/latch'>Latch: vault, tape-out and DeWEB scripts on X Layer</link>

- X Layer mainnet reads at block <code>77,702,009</code> through <code>rpc.xlayer.tech</code>: fees, gas price and eval gas