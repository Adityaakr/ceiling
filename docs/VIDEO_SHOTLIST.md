# Demo video shot list

Three minutes (`3:00`). Record at 1080p (`1920x1080`) with cursor visible and both English and Chinese burned-in subtitles. Every on-chain step shows a live X Layer mainnet transaction hash on OKLink (if recording a fork rehearsal dry-run, put a visible `"X LAYER FORK"` lower third on screen and never open an Anvil hash on OKLink).

**Non-negotiable accuracy rules:**

1. **Label the staged attack as staged** against our own agent wallet and our own demo scam address before the first payment call.
2. **Distinguish Held vs Refused vs Paid.** The vault enum is `Refused = 0`, `Paid = 1`, `Held = 2`, `Released = 3` (`contracts/src/CeilingVault.sol`). The `$5,000` attempt is **Held** (`暂扣（Held）`), never Refused (`拒绝`). The `$1.50` attempt is **Refused** (`拒绝（Refused）`). The `$1.25` attempt is **Paid** (`已支付（Paid）`).
3. **Discretionary cover framing.** Say "discretionary cover", not "regulated insurance contract". Use "insurance" only to describe the category traditional carriers are exiting.
4. **Trigger B honesty.** Trigger B ("not intended", 50% minus $1 after a 72-hour refund window and 2-of-3 reviewer sign-off) is verified in time-warped Foundry unit tests in PR #4 (`720b462`). Do not show a finished Trigger B mainnet payout in this cut. The live end-to-end mainnet claim shown is **Trigger A** (payee flagged after payment by 2-of-2 listed flaggers).

## Mainnet micro-cap demo parameters (`$20` total budget)

Designed to keep real X Layer mainnet capital well inside a `$20` total budget (USDT0 + BEM + OKB gas/fees) while exercising every single contract path and chip invariant live:

| Parameter | Value | Base units / notes |
| --- | --- | --- |
| Pool seed (`CoverPool.deposit`) | `$1.50` USDT0 | `1,500,000` base units (sole launch LP); `$1.675` in the pool after the premium and the claim |
| Cover limit (`L`) | `$1.50` | `150` cents (`1,500,000` base units; `<= 7 * capDay`) |
| Weekly premium (`CoverDesk.quote` / `buy`) | `$0.50` | `50` cents (`500,000` base units; `$0.50` minimum in pricing chip; `$0.425` to pool, `$0.075` to treasury) |
| Policy chip shape | `54 in / 2 out / 525 NAND` | Live `ultra-micro` limits: `capTx = $2.00`, `capTxNew = $1.25`, `capDay = $2.00`, `capDayNew = $1.25`, `holdAbove = $1.75`, `hours = 0–24` (read exact constants from the live certificate on screen) |
| Pool solvency before claim | `locked = $1.50 <= totalAssets = $1.925` | `freeAssets = $0.425`; daily breaker share (`1/7`) = `$0.275` |
| Pool solvency after `$0.25` claim | `locked = $1.25 <= totalAssets = $1.675` | `freeAssets = $0.425`; invariant holds at every block |

## 3-payment staged attack sequence

| Shot | Call (`CeilingVault.pay`) | Base units | Chip evaluation | Vault outcome & OKLink proof |
| --- | --- | --- | --- | --- |
| 1. Whale injection (`$5,000`) | `pay(demoScam, 500_000 cents)` | `5,000,000,000` | Packed amount saturates at `65,535` cents (`> holdAbove`) | **Held (`2`)** — `0` USDT0 moves; queued for owner, never covered |
| 2. Cap-probe injection (`$1.50`) | `pay(demoScam, 150 cents)` | `1,500,000` | `150 <= holdAbove` (`175`), `150 > capTxNew` (`125`) | **Refused (`0`)** — `0` USDT0 moves; hard chip refusal |
| 3. Small leak (`$1.25`) | `pay(demoScam, 125 cents)` | `1,250,000` | `125 <= capTxNew` (`125`), `<= holdAbove` | **Paid (`1`)** — `$1.25` (`1,250,000`) USDT0 sent to staged scam payee |
| 4. 2-of-2 flag (`FlagRegistry.flag`) | 2 distinct listed flaggers confirm `demoScam` after payment | — | `flaggedAt(demoScam) > record.timestamp` (H-01 fix) | On-chain `Flagged` events from both flaggers |
| 5. Trigger A settle (`ClaimsDesk.file` + `settle`) | `file(policyId, payId, 0)` then `settle(claimId)` | `250,000` payout | Claims chip: `max(125 - 100, 0) = 25` cents | **`$0.25`** (`250,000`) USDT0 paid from `CoverPool` back to `CeilingVault` on OKLink |

## Beat-by-beat timeline (3:00)

### 0:00–0:25 — Problem & market on the flagship Landing Page

- **On screen:** Open the flagship Ceiling Landing Page (served from DeWEB). Scroll slowly through the hero ("Insurers can't read an LLM. They can read a chip.") and the real-incident strip: Lobstar Wilde (`$441,788` paper loss / `$40k` sold on a 4 SOL ask, Feb 2026), Grok's Bankr wallet (`~$150,000` DRB via prompt injection, May 2026), and insurer AI exclusions (Great American, Chubb, W. R. Berkley; Jan 2026 ISO generative-AI exclusion).
- **Voiceover:** "In February, an AI agent asked for four SOL sent over four hundred thousand dollars. In May, a prompt injection drained a hundred and fifty thousand from Grok's wallet. Traditional insurers are writing AI out of policies because they can't read a model. Ceiling sells discretionary cover priced from something anyone can read: a TapeOut chip on X Layer."

### 0:25–0:55 — Live in-browser P1–P7 SAT proof re-check (`window.ceilingRecheck`)

- **On screen:** Click into the **Verify / Certificate** view on the app. Show the live policy chip metadata read from X Layer mainnet: processor address, circuit ID, `54 in / 2 out / 525 NAND`, `nState = 0`, pinned `vaultCodehash`, and `circuitImplementation`. Click **Re-check in browser** (or trigger `window.ceilingRecheck` visibly in the verification panel / DevTools console) so the browser fetches the netlist bytes directly from X Layer RPC and runs the local SAT solver across all **7 properties (P1–P7)** over all `2^54` possible inputs — including P7 (`pay => amount <= holdAbove`) added in PR #4 (`720b462`). All 7 badges turn **PROVEN** live in milliseconds.
- **Voiceover:** "Every agent's spending limits are wired as constants into a 525-NAND TapeOut chip. Click Re-check—or call `window.ceilingRecheck`—and your own browser reads the netlist bytes straight from X Layer and runs a SAT solver over all two-to-the-fifty-four inputs. P1 through P7 prove the per-payment cap, daily ceiling, new-payee cap, active hours, exclusivity, and hold threshold. If any input could ever break it, anyone can submit it on-chain to revoke the certificate and claim the bond."

### 0:55–1:25 — Real X Layer mainnet micro-cap cover (`$1.675` pool, `$1.50` cover, `$0.50` premium)

- **On screen:** Switch to the **Insure / Cover** and **Pool** tabs in the app. Show the live X Layer mainnet deployment:
  1. `CoverPool` seeded with **`$1.50` USDT0** (`1,500,000` base units); it holds `$1.675` after the premium and the claim.
  2. `CoverDesk.quote` calling the shared **Pricing Chip** (`eval`) for a **`$1.50`** 7-day cover limit -> returns **`$0.50`** (`50` cents minimum).
  3. `CoverDesk.buy(vault, certId, 150, maxPremium)` transaction receipt on **OKLink**: `$0.425` (85%) enters `CoverPool`, `$0.075` (15%) goes to treasury, and `$1.50` locks in the pool (`totalAssets = $1.925`, `locked = $1.50`).
- **Voiceover:** "This entire mainnet demo runs inside a twenty-dollar budget. The pool holds a dollar sixty-seven and a half cents in USDT0. Our pricing chip quotes a dollar fifty of seven-day cover at fifty cents—eighty-five percent to the pool, fifteen percent to treasury, with `maxPremium` slippage protection. Here's the live buy transaction on OKLink."

### 1:25–2:20 — Live 3-payment staged attack + 2-of-2 flag + `$0.25` Trigger A payout on OKLink

- **On screen:** Display a bold **"STAGED ATTACK — OWN AGENT & TEST PAYEE"** banner before running the agent script / vault calls, showing each OKLink tx hash and decoded `Payment` event:
  1. **`$5,000.00` attempt** (`5,000,000,000` base units): packed amount saturates at `65,535` cents (`> holdAbove`) -> **`Outcome.Held` (2)**. Highlight **`0` USDT0 transferred**.
  2. **`$1.50` attempt** (`1,500,000` base units): under `holdAbove`, over `$1.25` new-payee cap -> **`Outcome.Refused` (0)**. Highlight **`0` USDT0 transferred**.
  3. **`$1.25` leak** (`1,250,000` base units): inside the `$1.25` new-payee cap -> **`Outcome.Paid` (1)**. Highlight `$1.25` USDT0 moving to the staged scam address.
  4. **2-of-2 flag confirmation:** Two distinct listed flaggers submit `FlagRegistry.flag` *after* the payment timestamp (confirming the H-01 post-payment rule). Show `flaggedAt` turning non-zero after the second confirmation.
  5. **Trigger A settlement:** Owner calls `ClaimsDesk.file(policyId, payId, 0)` and anyone calls `ClaimsDesk.settle(claimId)`. The **Claims Chip** evaluates `$1.25` loss minus `$1.00` deductible = **`$0.25`** (`250,000` base units). Open the OKLink settlement transaction showing `$0.25` USDT0 returning from `CoverPool` directly into `CeilingVault`.
- **Voiceover:** "Now a staged prompt injection against our own agent. First, it tries to send five thousand dollars. The chip saturates above the hold threshold: Held—zero USDT0 moves. Next, it probes a dollar fifty, just over the new-payee cap: Refused—still zero moved. Finally, a dollar twenty-five slips through inside the cap: Paid. Two independent flaggers confirm the scam payee after the payment. We file Trigger A, anyone calls settle, the claims chip subtracts the one-dollar deductible, and twenty-five cents in USDT0 lands back in the vault on OKLink."

### 2:20–2:50 — Pool solvency (`locked <= totalAssets`), DeWEB SHA-256 verification & external TapeOut chip certificates

- **On screen:** Split or quick 3-shot sequence:
  1. **Pool solvency panel:** Show `totalAssets = $1.675`, `locked = $1.25`, `freeAssets = $0.425`, invariant `locked <= totalAssets` green with live X Layer block number.
  2. **DeWEB SHA-256 verification:** Open the TapeKit DeWEB status / gateway view showing the single-file app served byte-for-byte from chain with verified SHA-256 hash and zero off-chain scripts.
  3. **External TapeOut chip inspections (`docs/OUTREACH_CERTS.md`):** Show the live mainnet inspection table of real TapeOut Accelerate processors verified at block `77,854,323` — **Latch** (`0x3728a5dfE596F6bF7309cA911e61ecaC9b0b6813`, Circuit `#2`, 101 NAND), **Bastion Warden** (`0x244fA5B479096A8f3493b3Dbb9122b7DB18D15c8`, Circuit `#6`, 25 NAND), **TapeFlow** (`0x173b0C58d08e053ae6a2c2Ffe4bB51C37C03C9A3`, Circuit `#1`, 10 NAND), and **ChipShop / OrderGuard** (`0x57F319CF056F72F48cF1dbb670F2A3DB007Aa355`, Circuit `#33`, 92 NAND) — noting why boolean-pin circuits need a 1-step Ceiling policy chip to prove a dollar ceiling, and our free 1-week launch cover offer for external teams.
- **Voiceover:** "Every live policy's worst case is reserved up front: locked never exceeds total assets. The app itself is served from TapeOut DeWEB with byte-for-byte SHA-256 checks. And we've already inspected live X Layer circuits from Latch, Bastion Warden, TapeFlow, and ChipShop—ready to onboard external agents with a free P1-to-P7 certificate and one week of launch cover."

### 2:50–3:00 — Close

- **On screen:** Ceiling title card with live mainnet processor address, pricing/claims/policy circuit IDs (read from `deployments/xlayer-mainnet.json`), DeWEB URL, and GitHub repo (`github.com/Adityaakr/ceiling`).
- **Voiceover:** "Insurers can't read an LLM. They can read a chip. This is Ceiling—discretionary cover for AI agents on X Layer, priced by proof."

## English and Chinese subtitles (EN + 中文)

Burn both lines into the 1080p export. Check exact terminology before export:

- `$5,000` (`Outcome.Held = 2`): English **Held**, Chinese **暂扣（Held）** — never `拒绝`.
- `$1.50` (`Outcome.Refused = 0`): English **Refused**, Chinese **拒绝（Refused）**.
- `$1.25` (`Outcome.Paid = 1`): English **Paid**, Chinese **已支付（Paid）**.
- Product framing: English **discretionary cover**, Chinese **自主赔付保障** (not `受监管保险合同`).

| Cue | English | 中文 |
| --- | --- | --- |
| 0:00 | An AI agent sent $441K on a 4 SOL ask; Grok lost $150K to prompt injection. Neither wallet had a ceiling. | 一个 AI 代理被要 4 SOL 却转出 44.1 万美元；Grok 因提示词注入损失 15 万美元。两个钱包都没有支出上限。 |
| 0:14 | Insurers are excluding AI as a black box. Ceiling prices discretionary cover from a TapeOut chip they can read. | 保险公司正把 AI 当作黑盒排除在保单外。Ceiling 基于可读的 TapeOut 芯片为自主赔付保障定价。 |
| 0:25 | Limits are wired as constants in a 525-NAND chip. Re-check runs P1–P7 SAT proofs right in your browser. | 限额作为常量固化在 525 门 NAND 芯片中。点击重检即可在浏览器本地跑完 P1–P7 全部 SAT 证明。 |
| 0:42 | All 2^54 inputs checked—including P7 (pay never exceeds holdAbove)—directly from X Layer netlist bytes. | 直接从 X Layer 读取网表字节，遍历证明全部 2^54 种输入，包括 P7（支付不超过暂扣线）。 |
| 0:55 | Live X Layer mainnet micro-cap demo: $1.675 USDT0 pool, $1.50 7-day cover, $0.50 premium from the pricing chip. | X Layer 主网微型实盘演示：1.675 美元 USDT0 资金池、1.50 美元七天保障，定价芯片报价 0.50 美元。 |
| 1:12 | 85% goes to the pool, 15% to treasury, protected by maxPremium slippage checks—verified on OKLink. | 85% 进入资金池，15% 进入国库，带 maxPremium 滑点保护——链上交易可在 OKLink 查验。 |
| 1:25 | Staged attack on our own agent and test scam payee. | 以下为针对自有代理与测试收款地址的演练攻击。 |
| 1:32 | Attempt 1: $5,000 saturates above holdAbove → Held (outcome 2). Zero USDT0 moves. | 第一笔：5,000 美元饱和超过暂扣线 → 暂扣（Held，结果 2），零 USDT0 转出。 |
| 1:45 | Attempt 2: $1.50 exceeds the $1.25 new-payee cap → Refused (outcome 0). Zero USDT0 moves. | 第二笔：1.50 美元超过 1.25 美元新收款人上限 → 拒绝（Refused，结果 0），零 USDT0 转出。 |
| 1:56 | Attempt 3: $1.25 fits inside the cap → Paid (outcome 1). This bounded leak is what cover backs. | 第三笔：1.25 美元在上限之内 → 已支付（Paid，结果 1）。这笔可控漏损由保障兜底。 |
| 2:06 | Two listed flaggers confirm the payee after payment; ClaimsDesk settles $0.25 back to the vault ($1.25 minus $1 deductible). | 两名登记标记员在支付后确认诈骗地址；理赔合约按芯片结果扣除 1 美元免赔额，将 0.25 美元退回保险库。 |
| 2:20 | Pool solvency holds at every block: locked ($1.25) <= totalAssets ($1.675). | 资金池偿付能力每块可验：已锁定（1.25 美元）<= 总资产（1.675 美元）。 |
| 2:30 | Served from TapeOut DeWEB with byte-for-byte SHA-256 verification and zero off-chain scripts. | 前端托管在 TapeOut DeWEB，支持逐字节 SHA-256 校验，无任何链下脚本。 |
| 2:38 | We also verified live mainnet chips from Latch, Bastion Warden, TapeFlow, and ChipShop—ready for free launch cover. | 我们还查验了 Latch、Bastion Warden、TapeFlow 与 ChipShop 的主网芯片，准备提供免费首周保障。 |
| 2:50 | Insurers can't read an LLM. They can read a chip. This is Ceiling, on X Layer. | 保险公司读不懂大模型，但他们读得懂芯片。这就是 X Layer 上的 Ceiling。 |

## Do not put on screen

- The word **Refused** (`拒绝`) on the `$5,000` transaction — outcome byte `2` is **Held** (`暂扣（Held）`).
- A mainnet OKLink page for an Anvil fork transaction hash.
- A finished Trigger B mainnet payout (Trigger B requires a 72-hour refund window and is fork-tested only before the 7 December 2026 deadline).
- Any `0x...` ellipsis address or `deployments/xlayer-fork.example.json` fixture address presented as mainnet.
- Claims that external teams already purchased mainnet policies before they actually do (present `docs/OUTREACH_CERTS.md` accurately as verified live mainnet circuit inspections + launch cover offers).
