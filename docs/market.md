# Who uses Ceiling

Ceiling is for people who give an AI agent a wallet and worry about what it will do with it. This page names them, counts them, and works out what they are worth at the prices the pricing chip charges today.

No company or project named here is a customer or partner. They are potential users. Ceiling has no outside users yet: the one insured vault on X Layer is ours, and the team is the pool's only backer.

**How to read the numbers.** "Measured" means we read it ourselves from a chain or a live dashboard, on the date given. "Reported" means the linked source says so. "Estimate" means our own arithmetic or assumption. We label every one.

## The short version

| Segment | Who pays | Size | Type and date |
| --- | --- | --- | --- |
| [Teams whose agents pay per call](#1-teams-whose-agents-pay-per-call) | The agent's owner, weekly premium | 41,708 paying addresses in 30 days | Measured on [x402scan](https://www.x402scan.com/), 16 Dec 2026 |
| [Agent owners on X Layer](#2-agent-owners-on-x-layer) | The agent's owner, weekly premium | 16,528 agents, 11,367 owner addresses, 600 holding $1 or more in USDT0 | Measured on X Layer, block `78693830`, 16 Dec 2026 |
| [Agent wallets and frameworks](#3-agent-wallets-and-frameworks) | The platform, per agent (planned) | 40 organisations in the x402 Foundation | Reported by the [Linux Foundation](https://www.linuxfoundation.org/press/linux-foundation-announces-operational-launch-of-x402-foundation-to-standardize-internet-native-payments-for-ai-agents-and-applications), 14 Jul 2026 |
| [Sellers and marketplaces agents pay](#4-sellers-and-marketplaces-agents-pay) | Nothing; they bring buyers | 12,288 sellers paid in 30 days | Measured on [x402scan](https://www.x402scan.com/), 16 Dec 2026 |

The market is small today. At our prices, covering every address that paid over x402 last month would bring in $1.1M to $2.4M of premium a year, and we would keep 15% of it. We think it is worth entering early because the spending is real, the losses are documented, and the limits on offer can't be checked by anyone outside the wallet.

## The risk they share

An agent that reads the web can be told to pay. These are the cases we could trace to a source.

| What happened | Loss | Source |
| --- | --- | --- |
| A stranger's reply got Grok and Bankrbot to send 3 billion DRB from a wallet on Base, 4 May 2026 | $150,000 to $200,000 (reported; outlets disagree) | [OECD AI incident record](https://oecd.ai/en/incidents/2026-05-04-4a73) |
| The Lobstar Wilde agent was asked for a small sum and sent 52.4 million of its tokens, February 2026 | $441,788 on paper (reported) | [Cointelegraph, 23 Feb 2026](https://cointelegraph.com/news/openai-employee-s-ai-agent-accidentally-sent-442k-to-beggar) |
| Live websites hid payment instructions for AI agents inside fake API docs. In Zscaler's test, 4 of 26 models paid | None, test only (reported) | [Zscaler ThreatLabz, 2 Jul 2026](https://www.zscaler.com/blogs/security-research/indirect-prompt-injection-web-content-targets-ai-agents) |

Two losses and a lab test are not a loss table. Nobody has published claim rates for agent wallets, so our prices are a starting guess, and [the README says so](../README.md#5-business-model).

## The segments

### 1. Teams whose agents pay per call

**Who.** Small teams running agents that buy data, search, speech or compute one request at a time over x402, the open standard for paying inside an HTTP request. They are the closest match to the product.

**Size (measured).** In the 30 days to 16 December 2026, x402scan counted 41,708 buyer addresses, 8,581,197 payments and $2,045,416. That is about $49 per buyer a month and $0.24 per payment.

Three warnings about that count:

- An address is not a person, and it may not be an agent. One team can run hundreds.
- Some of the traffic is noise. An Artemis and Visa report classed 39% of x402 transactions and 89% of dollar volume up to 21 April 2026 as wash, test or internal transfers, [as cited by Daniel McGlynn](https://www.danielmcglynn.com/the-x402-counter-has-shown-the-same-four-numbers-since-march/).
- Trackers disagree. [DefiLlama](https://api.llama.fi/summary/dexs/x402) showed $4,151,841 for the 30 days to 15 December 2026, across a different set of chains.

**Their pain.** The agent has to pay without asking, or it is useless. One poisoned page can spend the wallet.

**What Ceiling gives them.** A daily limit the agent can't argue with, and money back when a flagged scam gets paid under that limit.

**How they pay.** A weekly premium in USDT0. The minimum is $0.50, which covers a $2-a-day agent for the week. That is 4.4% of what the average x402 buyer spends. The $20-a-day policy costs $1.09 a week.

### 2. Agent owners on X Layer

**Who.** Builders who list agents on [OKX AI](https://web3.okx.com/learn/okx-ai), the marketplace OKX opened on 30 June 2026, and teams that run their own agents on X Layer. Examples from the public registry are [QuantPulse Perp Lab](https://8004scan.io/agents/xlayer/16523) and [QTrade Agent Portfolio](https://8004scan.io/agents/xlayer/16518). Five TapeOut teams also run agent chips here: Latch, Bastion Warden, TapeFlow, ChipShop and TapeTip.

**Size (measured).** The [ERC-8004 agent registry on X Layer](https://www.oklink.com/x-layer/evm/address/0x8004A169FB4a3325136EB29fA0ceB6D2e539a432) holds 16,528 agents owned by 11,367 addresses. Of those addresses, 600 hold $1 or more in USDT0, 88 hold $20 or more, and 21 hold $100 or more. Together they hold $11,548. Run `npx tsx scripts/market-count.ts 78693830` to repeat the count. ([8004scan](https://8004scan.io/networks), an independent index, listed 16,342 agents the same day.)

We only counted USDT0, so owners who keep USDG, OKB or another token look poorer than they are. Registration also proves little: a [study of three other chains](https://arxiv.org/abs/2606.26028) up to 13 May 2026 found that only 3% to 15% of registered agents had a valid file and a live service.

**Their pain.** OKX AI lets builders set spending limits and allowlists. A customer hiring the agent has no way to verify them.

**What Ceiling gives them.** A public certificate that states the most the agent can send in a day. Anyone can check it on the same chain the agent already uses.

**How they pay.** The same weekly premium. The contracts are live on X Layer, so this segment can buy first.

### 3. Agent wallets and frameworks

**Who.** Companies that hand agents a wallet: OKX Agentic Wallet, [Bankr](https://docs.bankr.bot/), [Coinbase AgentKit](https://github.com/coinbase/agentkit), [MetaMask Agent Wallet](https://www.theblock.co/news/business/2026-06-08-metamask-debuts-agent-wallet-giving-ai-bots-self-custody-access-ethereum-403865), [Crossmint](https://www.crossmint.com/learn/agent-wallets-compared).

**Size (reported).** The x402 Foundation had 40 member organisations at its 14 July 2026 launch. That counts companies that care about agent payments. It is not a list of wallets. MetaMask already offers up to $10,000 of protection on transactions it judges safe, so at least one large wallet thinks cover is worth offering.

**Their pain.** When an agent is tricked, the user blames the wallet.

**What Ceiling gives them.** A limit an outsider can verify, and cover from someone else's balance sheet. The [gateway](https://gateway-production-26d85310.up.railway.app/health) already exposes quotes and payment checks over MCP and OpenAPI.

**How they pay.** Nothing in v1. We plan to test three charges with the first platforms: $1 per agent set up, $5 per certificate for a chip built elsewhere, and a gateway fee. The first two prices come from [our plan](PLAN.md#business-model-and-go-to-market). The gateway fee has no price yet.

### 4. Sellers and marketplaces agents pay

**Who.** Anyone who takes money from agents. Examples are API sellers on x402, the OKX AI marketplace, and [Laso Finance](https://laso.finance), which sells prepaid and gift cards. Laso took $150,720 from 113 buyers over x402 in the 30 days to 12 November 2026, [according to Hedwig AI](https://www.hedwigai.com/blog/stripe-and-x402-revenue).

**Size (measured).** x402scan counted 12,288 sellers paid in the 30 days to 16 December 2026.

**Their pain.** A hijacked agent's payment turns into a dispute with its owner.

**What Ceiling gives them.** A free certificate check before they accept an agent's money.

**How they pay.** They don't. A seller who asks for a certificate sends us the owner who buys one.

## What the market is worth

Two policies set the range. Both prices come from the live pricing chip's formula, `max($0.50, cover / 128)` per week with no risk flags, times 52 weeks.

| Policy | Daily limit | Cover (7 days) | Weekly premium | Yearly premium | Our 15% |
| --- | --- | --- | --- | --- | --- |
| Small | $2 | $14 | $0.50 | $26.00 | $3.90 |
| API buyer | $20 | $140 | $1.09 | $56.68 | $8.50 |

Counts are measured. Everything multiplied from them is an **estimate**, and assumes one policy per address, renewed all year.

| Level | Who is in it | Count | Yearly premium | Our 15% |
| --- | --- | --- | --- | --- |
| **TAM** | Every address that paid over x402 in 30 days | 41,708 | 41,708 x $26.00 = $1,084,408, up to 41,708 x $56.68 = $2,364,009 | $162,661 to $354,601 |
| **SAM** | Agent owners on X Layer, where the contracts are live, with $1 or more in USDT0 | 600 | 600 x $26.00 = $15,600, up to 600 x $56.68 = $34,008 | $2,340 to $5,101 |
| **SOM**, first year | 10% of the SAM, half on each policy. The 10% is a target we chose | 60 | 30 x $26.00 + 30 x $56.68 = $2,480 | $372 |

Most x402 buyers are on Base and Solana. Reaching the TAM means deploying there, and that work has not started.

**The pool has to grow too.** Every policy locks its full cover. The SOM needs 30 x $14 + 30 x $140 = $4,620 of USDT0. The pool held $1.675 at block `78693773` on 16 December 2026, with $1.25 of that locked.

### What would make it a business

$372 a year is a pilot. Two things would change that, and neither is proven.

1. **Bigger limits.** The chip can cap a day at up to $655.34. Full cover on that is $4,587.38 and costs $35.83 a week, or $1,863.16 a year. A hundred trading agents at that size would pay $186,316 a year, of which we keep $27,947. The pool would need $458,738. This is an estimate of what the price allows, with no evidence yet of who would buy it.
2. **Platforms.** One wallet that turns Ceiling on by default could bring more agents than we could sign up one at a time.

There is precedent for the second half of the product. Nexus Mutual had [about $70M of on-chain cover active on 16 November 2026](https://coinpaprika.com/education/defi-insurance). For the first half, AIUC [raised $40M in September 2026](https://siliconangle.com/?p=847003) to certify agents by testing them. A test estimates how often an agent fails. Our certificate states the most it can lose in a day.

## The first 10 design partners

We want ten teams who will run a real agent behind a chip for a month and tell us what breaks. Each offer is the same: we compile and certify their chip for free, and pay the first week's premium on a $2-a-day policy. We have not agreed this with anyone.

| # | Team | Why them | How we reach them |
| --- | --- | --- | --- |
| 1 | Latch | Vaults on X Layer with caps checked in Solidity | [GitHub issue](https://github.com/sollid-web/latch/issues) |
| 2 | Bastion Warden | Runs a policy chip with an OKB cap and no USDT0 limit | [GitHub issue](https://github.com/zColdWater/bastion-warden-tapeout/issues) |
| 3 | TapeFlow | Its chip reads pass/fail flags, so the dollar limit isn't in the chip | [GitHub issue](https://github.com/bingfasamsung-boop/tapeflow-tapeout-accelerate/issues) |
| 4 | ChipShop | Sells to AI agents that pay in USDT0 | [GitHub issue](https://github.com/vincentofweb3/chipshop/issues) |
| 5 | TapeTip | Agent tipping, close to our social tipper policy. It still settles on testnet, so it goes last of the five | [GitHub issue](https://github.com/jozzy001mail/tape-tip/issues) |
| 6 | OKX Onchain OS | Its skills set up the wallet OKX AI agents use | [Skill repo](https://github.com/okx/onchainos-skills), with our [Onchain OS skill](../agent/skill/SKILL.md) |
| 7 | Bankr | Its users have seen this attack up close | [Open skills repo](https://github.com/BankrBot/skills) |
| 8 | Coinbase AgentKit | Open framework for agents with wallets | [GitHub issue](https://github.com/coinbase/agentkit/issues) |
| 9 | elizaOS | Open agent framework with plugins | [GitHub issue](https://github.com/elizaOS/eliza/issues) |
| 10 | Laso Finance | 113 buyers paid it over x402 in 30 days, and cards are an obvious target for a hijacked agent | Contact through [its site](https://laso.finance) |

Teams 1 to 5 are on X Layer and come first. [Our outreach file](OUTREACH_CERTS.md) has the chip inspections and draft messages. Teams 6 to 10 bring many agents each. Bankr's agents and most AgentKit agents would need a vault on X Layer, or Ceiling on their own chain.

### The order we'd do it in

1. **Weeks 1 to 4.** Message teams 1 to 5. The goal is three vaults we don't own, each making real payments.
2. **Weeks 5 to 8.** Publish the skill where Onchain OS and Bankr users look for one. Write to the 88 X Layer owners holding $20 or more in USDT0, where their agent's public profile gives a contact.
3. **Weeks 9 to 12.** Take the payment and refusal counts from those vaults to one wallet platform and test the per-agent fee.

We'll judge it on vaults owned by other people, renewals after the free week, and claims paid. If fewer than three of the ten renew with their own money, the price or the product is wrong.

## Sources and method

- **x402scan.** Read from the [home page](https://www.x402scan.com/) on 16 December 2026; its latest block was 22:45 UTC. Amounts are in units of one millionth of a dollar. The site shows a rolling 30 days, so today's figures will differ.
- **X Layer.** [`scripts/market-count.ts`](../scripts/market-count.ts) reads every agent's owner and each owner's USDT0 balance from public RPC at one block. It needs no key.
- **Premiums.** Computed with `quoteCover` in [`app/src/logic.ts`](../app/src/logic.ts), which runs the same pricing chip.
- **Reported figures.** Linked beside each claim and read on 16 December 2026.
