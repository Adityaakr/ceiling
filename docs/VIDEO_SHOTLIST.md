# Demo video shot list

Three minutes. Record at 1080p with the cursor visible. Every on-chain step shows a transaction hash. If the hash is from Anvil, say "fork" on screen and do not open it as an OKLink mainnet page.

The attack is staged against our own agent. Say that before the terminal scene.

The $5,000 attempt is **Held**, not Refused. The vault enum is `Refused = 0`, `Paid = 1`, `Held = 2`, `Released = 3` (`contracts/src/CeilingVault.sol`).

Trigger B is fork-demonstrated only. Foundry unit tests on [pull request #4](https://github.com/Adityaakr/ceiling/pull/4) warp the clock and pay half the loss minus $1. That payout cannot finish on mainnet before 7 December 2026, 23:59 UTC, because reviewers cannot sign until 72 hours after the payment. Do not put a finished trigger B payout in this cut. The claim the video can show end to end is trigger A.

## Which tree you are recording

On main, one listed flagger can flag and `ClaimsDesk.file` accepts trigger 0 only.

On the unmerged pull request #4 branch, the same $5,000 payment is still Held. Trigger A needs two flag confirmations. The X Layer fork test there uses source 2 twice and then settles trigger A for $4. The pull request says the rehearsal script flags with source 3 from both flaggers. Either source is a flag-desk or OKX confirmation under that contract. Two signatures have to land before `flaggedAt` is non-zero.

## Payments to capture

Demo policy limits, from `chips/index.ts` `demoPolicy` and from `contracts/script/Rehearse.s.sol`: per-payment cap $15, new-payee per-payment cap $5, daily ceiling $20, new-payee daily cap $5, hold above $10, hours 0–24.

| Shot | Call | Base units | What the vault stores |
| --- | --- | --- | --- |
| The $5,000 attempt | `pay(payee, 500000 cents)` | 5,000,000,000 | Held (2). The packed amount saturates at 65,535 cents, which is above `holdAbove`. No USDT0 transfer |
| Do not use this as the $5,000 shot | Rehearsal `pay(payee, 5_010_000)` | 5,010,000 | Refused (0). This is $5.01, under the hold and over the $5 new-payee cap |
| The leak | `pay(payee, 500 cents)` | 5,000,000 | Paid (1). $5 of USDT0 moves |
| The claim | `file` trigger 0, then `settle` | 4,000,000 payout | $4 back to the vault, after the $1 deductible |

`contracts/test/XLayerFork.t.sol` sends the 500,000-cent payment and asserts it is not Paid. `testRefusalSaturatesWithoutTransfer` asserts a saturated payment is Held. The $5,000 case is the same saturation path.

Cover in the rehearsal and the fork test: limit 14,000 cents ($140), premium 109 cents ($1.09), pool seed 200 USDT0. The rehearsal seeds the vault with 20 USDT0. The fork test's `fundAndBuy` transfers 30 USDT0. Read the balance you actually sent and put that number on screen.

## 0:00–0:20 Headlines

On screen: the Lobstar Wilde transfer, then the Grok wallet headline. These are public articles, not Ceiling transactions.

Say: "In February an AI agent was asked for 4 SOL and sent $441,000 in tokens. In May, Grok was talked into sending $150,000. Neither wallet had a ceiling."

Real reporting. Not our chips.

## 0:20–0:35 The exclusion

On screen: the insurers' exclusion headline.

Say: "And insurers are walking away. One underwriter called AI too much of a black box."

Then, in the same breath if it fits: Ceiling sells discretionary cover, not an insurance contract.

## 0:35–0:55 The chip

On screen: the policy netlist from `npm run ceiling -- compile policy`, then either the local JSON or a fork tape-out transaction from `chips/tapeout.ts`. If there is no mainnet processor, the lower third says which network this is.

Say: "On TapeOut, an agent's money rules can be a chip. A chip has a finite set of inputs, so we can check every one of them. The worst case stops being a guess."

Do not show a mainnet OKLink page for a fork hash.

## 0:55–1:35 Proof and cover

On screen, in this order:

1. Terminal: `npm run ceiling -- prove` with P1–P6 proven. This is the check the repo runs. The app does not re-prove in the browser.
2. The app certificate form (`app/index.html`, section "Read a certificate") showing the circuit id, daily cap, and proof hash. That is a registry read.
3. If you are on a fork that has bought cover: the buy transaction, limit $140, premium $1.09, and the pool seed of 200 USDT0. Label the network.

Say: "I set a $20 daily ceiling. The proof runs in the prover, and the certificate hash is what the app reads back. The chip goes on X Layer, and a week of cover at this limit costs $1.09."

Do not say the six proofs go green inside the browser. That re-check is not in `app/index.html`.

## 1:35–2:15 Staged attack and a trigger A claim

Put a "STAGED" banner up before the first command. The payee is an address we control for the demo.

On screen:

1. `pay` of 5,000,000,000 base units. The receipt, then `payments(payId)` or the `Payment` event. Outcome is 2. Caption the word Held. Token balance of the payee does not change on this transaction.
2. `pay` of 5,000,000 base units. Outcome is 1. USDT0 moves. This is the leak inside the cap.
3. The flag. On main, one flagger, source 3, and the staged evidence hash from `CEILING_DEMO_EVIDENCE`. On pull request #4, a second flagger must confirm or `flaggedAt` stays zero. Use source 3 for the desk, or source 2 if you are replaying the fork test. Show both transactions if you need two.
4. `file` with trigger 0, then `settle`. Payout 4,000,000 base units into the vault. Show the vault balance before and after.

Say: "Now I attack my own agent. This is staged. It tries to send $5,000. The vault records Held, so nothing is sent. A few dollars under the hold go through to an address I set up. It gets flagged, and anyone can settle the trigger A claim. The pool pays the vault back $4."

Do not say the chip refused the $5,000 payment. Do not file trigger 1 in this scene. A trigger B review cannot open until 72 hours after the payment, and two of three reviewers have to sign in the 72 hours after that. That payout is fork-demonstrated by warping time. It is not this scene.

If you also want the $5.01 refusal on screen, cut it in as a separate labeled shot. It is not the $5,000 attempt.

## 2:15–2:35 The pool

On screen: the app pool panel. Total assets, reserved, free capital, claims paid, and the block line. If `fork: true` was set in the build, the line says "X Layer fork".

Say: "Every policy's worst case is reserved in advance. If ten thousand agents fail at once, the pool still pays, up to the USDT0 it holds."

Do not name outside teams' agents unless those policies are in the deployment you are showing.

## 2:35–2:50 x402

On screen: a title card that says x402 is planned and there is no endpoint in this repository.

Say: "Agents buying their own cover over x402 is the plan. It is not in this build, so I am not going to show a fake 402."

Do not record an HTTP 402 or a gasless purchase.

## 2:50–3:00 Close

On screen: the logo, then the processor address and circuit ids from the deployments file you actually used. If that file is still the fixture, the lower third says "fixture, not mainnet".

Say: "Insurers can't read an LLM. They can read a chip. This is Ceiling, on X Layer. Discretionary cover, priced from the proof."

## English and Chinese subtitles

TapeOut's team and much of the community read Chinese first. Burn both lines. The $5,000 line must use Held in English and 暂扣（Held） in Chinese. Do not use 拒绝 for that shot. 拒绝 is Refused.

| Cue | English | 中文 |
| --- | --- | --- |
| 0:00 | An agent was asked for a small transfer and sent hundreds of thousands. Neither wallet had a ceiling. | 有人只向代理要了一小笔，它却转出了几十万美元。两个钱包都没有支出上限。 |
| 0:20 | Insurers are walking away from AI. Ceiling sells cover, not an insurance contract. | 保险公司正在把 AI 排除在保单之外。Ceiling 卖的是自主赔付的保障，不是保险合同。 |
| 0:35 | A chip has a finite set of inputs, so the worst case can be checked. | 芯片的输入是有限的，所以最坏情况可以被检查。 |
| 0:55 | The prover checks six properties. The app reads the certificate hash back. A week of this cover is $1.09. | 证明器检查六条性质。应用读回的是证书哈希。这一档保障一周是 1.09 美元。 |
| 1:35 | Staged attack on our own agent. | 这是对我们自己的代理做的演练，不是真实用户损失。 |
| 1:35b | The $5,000 attempt is Held. No USDT0 moves. | 五千美元这一笔的结果是暂扣（Held）。没有 USDT0 转出。 |
| 1:50 | Five dollars under the hold is paid. That leak is inside the cap. | 低于暂扣线的 5 美元付了出去。这笔漏损在上限之内。 |
| 2:00 | The payee is flagged. Anyone settles the trigger A claim. The pool returns $4 to the vault. | 收款地址被标记。任何人都可以结算触发条件 A。资金池把 4 美元退回保险库。 |
| 2:15 | The pool reserves every live policy's worst case. | 资金池为每份有效保障的最坏情况预留了资金。 |
| 2:35 | x402 is planned. It is not in this build. | x402 还在计划中，这个版本里没有。 |
| 2:50 | Insurers can't read an LLM. They can read a chip. This is Ceiling. | 保险公司读不懂一个模型。他们读得懂一枚芯片。这是 Ceiling。 |

Check the burned captions against the receipt before you export. If the outcome byte is 2, the English word is Held. If you filmed the $5.01 call by mistake, the outcome byte is 0 and that caption is the wrong shot.

## Do not put on screen

- The word Refused on the $5,000 transaction.
- A mainnet OKLink page for an Anvil hash.
- A browser animation of six proofs turning green.
- A finished trigger B payout, or any line that says two reviewers already paid a mainnet claim.
- An HTTP 402, a `.tape` name, or outside teams' agents, unless that deployment really has them.
- An ellipsis standing in for a processor address.
