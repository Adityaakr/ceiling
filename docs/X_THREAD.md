# X thread draft

Draft for launch announcement on X. **Do not post until `deployments/xlayer-mainnet.json` is recorded with live mainnet addresses**, and never paste fixture addresses from `deployments/xlayer-fork.example.json`.

Tag [@XLayerOfficial](https://x.com/XLayerOfficial) and [@TapeOutWorld](https://x.com/TapeOutWorld) (confirm handle verification before posting). Keep **Held** on the `$5,000` shot, **Refused** on `$2.20`, and **Paid** on `$2.00`. Ceiling sells discretionary cover, not a regulated insurance contract.

## Posts

1. AI agents with wallets keep getting talked into draining funds—Lobstar Wilde ($441K on paper), Grok ($150K). Insurers are adding AI exclusions because you can't underwrite a black-box LLM. Ceiling prices discretionary cover on X Layer from something you *can* read: a TapeOut chip. @XLayerOfficial @TapeOutWorld

2. An agent's spending limits are wired as constants into a 471-NAND TapeOut policy chip (`54 in / 2 out`, `nState = 0`). Click Re-check in our DeWEB app (`window.ceilingRecheck`) and your browser fetches the netlist bytes from X Layer and runs a SAT solver across all `2^54` inputs for properties P1–P7—including P7 (`pay => amount <= holdAbove`).

3. Every dollar path calls `eval()` on-chain:
   - Policy chip gates `CeilingVault.pay`
   - Shared Pricing chip quotes 7-day cover in `CoverDesk` (`maxPremium` slippage guard)
   - Shared Claims chip computes payouts in `ClaimsDesk`

4. Live staged attack on our own agent (micro-cap mainnet demo: `$7` USDT0 pool, `$6` cover, `$0.50` premium):
   - `$5,000` → **Held** (outcome 2, saturates above `holdAbove`, `$0` moved)
   - `$2.20` → **Refused** (outcome 0, over `$2.00` new-payee cap, `$0` moved)
   - `$2.00` → **Paid** (outcome 1, bounded leak inside cap)

5. After the `$2.00` leak, 2-of-2 listed flaggers confirm the staged scam payee *after* payment (H-01 fix prevents pre-flagged farming). Owner files Trigger A, anyone calls `settle`, and the claims chip pays **`$1.00`** (`$2` loss minus `$1` deductible) straight back into the vault.

6. Full reserving means `locked <= totalAssets` at every block (`$5.00 <= $6.425` after settlement)—every live policy's worst case is funded up front. The app itself is served from TapeOut DeWEB with byte-for-byte SHA-256 verification and zero off-chain scripts.

7. We also inspected live TapeOut mainnet circuits on X Layer at block `77,854,323`—Latch (#2, 101 NAND), Bastion Warden (#6, 25 NAND), TapeFlow (#1, 10 NAND), and ChipShop (#33, 92 NAND). All pass boolean flags from Solidity; pairing a 1-step Ceiling chip proves the exact USDT0 ceiling. Free 1-week launch cover + P1–P7 cert for TapeOut teams (`docs/OUTREACH_CERTS.md`).

8. What we disclose up front (`docs/AUDIT-REPORT.md`, synced to PR #4 `720b462`):
   - Discretionary cover, not regulated insurance; owner key sits outside cover.
   - Trigger B (not intended, 72h refund window + 2-of-3 review) is Foundry time-warped tested; Trigger A is live mainnet.
   - Guardian halt expires after 7 days (`PAUSE_DURATION`); daily payout breaker resets at UTC midnight; TapeOut factory `isSealed()` is currently `false`.

9. 3-minute demo (EN + 中文 subtitles, staged attack clearly labeled): `<DEMO_VIDEO_URL>`
   Repo: [github.com/Adityaakr/ceiling](https://github.com/Adityaakr/ceiling)
   DeWEB app: `<DEWEB_URL>`
   Mainnet processor, circuit IDs, and OKLink links go in the reply directly from `docs/SUBMISSION.md` after mainnet deploy.

## Chinese summary (中文版速览)

Separate post for the TapeOut / X Layer Chinese community. Review before posting and replace `<DEWEB_URL>` / `<DEMO_VIDEO_URL>` after mainnet deploy.

保险公司读不懂大模型，但他们读得懂芯片。Ceiling 是部署在 X Layer 上的 AI 代理自主赔付保障协议（非受监管保险合同）：把代理的每笔上限、每日上限、新收款人上限与暂扣线固化进 471 门 NAND TapeOut 芯片，任何人都能在浏览器里直接运行 `window.ceilingRecheck` 对全部 2^54 种输入重验 P1–P7 SAT 证明。

主网微型实盘演练（7 美元 USDT0 资金池 / 6 美元七天保障 / 0.50 美元保费）：代理尝试转出 5,000 美元 → **暂扣（Held）**，零资金转出；尝试 2.20 美元 → **拒绝（Refused）**，零资金转出；上限内的 2.00 美元 → **已支付（Paid）**。两名标记员在支付后确认诈骗地址，触发条件 A 由理赔芯片扣除 1 美元免赔额，自动将 **1.00 美元**退回保险库，资金池全程满足 `locked <= totalAssets`。

我们已完成 Latch、Bastion Warden、TapeFlow、ChipShop 主网电路查验，主网上线后即为外部 TapeOut 团队提供免费 P1–P7 证明证书与首周保障。触发条件 B（72 小时退款窗口）仅在 Foundry 时间快进测试中验证，未在主网截止前走完。处理器地址与主网链接见下方回复。

## Pre-flight checklist before posting

- Verify every live address and OKLink tx hash comes from recorded `deployments/xlayer-mainnet.json` and regenerated `docs/SUBMISSION.md`.
- Confirm `$5,000` says **Held** (`暂扣（Held）`), `$2.20` says **Refused** (`拒绝（Refused）`), and `$2.00` says **Paid** (`已支付（Paid）`).
- Never include `0x...` ellipsis placeholders, fixture addresses, private keys, or mnemonics.
