# X thread draft

Launch announcement draft on X, stamped with the live X Layer mainnet deployment recorded in `deployments/xlayer-mainnet.json` (chain 196, deploy block `77896421`).

Tag [@XLayerOfficial](https://x.com/XLayerOfficial) and [@TapeOutWorld](https://x.com/TapeOutWorld) (confirm handle verification before posting). Keep **Held** on the `$5,000` shot, **Refused** on `$1.50`, and **Paid** on `$1.25`. Ceiling sells discretionary cover, not a regulated insurance contract.

## Posts

1. AI agents with wallets keep getting talked into draining funds—Lobstar Wilde ($441K on paper), Grok ($150K). Insurers are adding AI exclusions because you can't underwrite a black-box LLM. Ceiling prices discretionary cover on X Layer from something you *can* read: a TapeOut chip. @XLayerOfficial @TapeOutWorld

2. An agent's spending limits are wired as constants into a 525-NAND TapeOut policy chip (`54 in / 2 out`, `nState = 0`). Click Re-check in our DeWEB app (`window.ceilingRecheck`) and your browser fetches the netlist bytes from X Layer and runs a SAT solver across all `2^54` inputs for properties P1–P7—including P7 (`pay => amount <= holdAbove`).

3. Every dollar path calls `eval()` on-chain:
   - Policy chip gates `CeilingVault.pay`
   - Shared Pricing chip quotes 7-day cover in `CoverDesk` (`maxPremium` slippage guard)
   - Shared Claims chip computes payouts in `ClaimsDesk`

4. Live staged attack on our own agent on X Layer mainnet (`ultra-micro`: `$1.50` USDT0 pool seed, `$1.25` vault, `$1.50` 7-day cover, `$0.50` premium):
   - `$5,000` → **Held** (outcome 2, saturates above `$1.75` `holdAbove`, `$0` moved: `https://www.oklink.com/xlayer/tx/0xedeb3961714d9fbae5d6d01eeb1214fec51e4e82d955d35d4c5ff2bd62e33c1f`)
   - `$1.50` → **Refused** (outcome 0, over `$1.25` new-payee cap, `$0` moved: `https://www.oklink.com/xlayer/tx/0xd539f53f95c002e50b9997b4845847b4e1a8b4dfbf8457fb8a6745d0606a9039`)
   - `$1.25` → **Paid** (outcome 1, bounded leak inside cap: `https://www.oklink.com/xlayer/tx/0xbd06ba66b4d3bc6c14c9ae3dec51aba155c572df6151d1ee07be2a8c08559c6d`)

5. After the `$1.25` leak, 2-of-2 listed flaggers confirm the staged scam payee *after* payment (H-01 fix prevents pre-flagged farming). Owner files Trigger A, calls `settle`, and the claims chip pays **`$0.25`** (`$1.25` loss minus `$1` deductible) straight back into the vault (`https://www.oklink.com/xlayer/tx/0x5c4fd45b335b22d5fcb61a3c0687e97cd2077bfab3e2923b72b8cdee48b9d0f8`).

6. Full reserving means `locked <= totalAssets` at every block (`$1.25 <= $1.675` after settlement, `$0.425` free)—every live policy's worst case is funded up front. The app itself is served on-chain from TapeOut DeWEB (`3.2.499.tape`) with byte-for-byte SHA-256 verification and zero off-chain scripts.

7. We also inspected live TapeOut mainnet circuits on X Layer at block `77,854,323`—Latch (#2, 101 NAND), Bastion Warden (#6, 25 NAND), TapeFlow (#1, 10 NAND), and ChipShop (#33, 92 NAND). All pass boolean flags from Solidity; pairing a 1-step Ceiling chip proves the exact USDT0 ceiling. Free 1-week launch cover + P1–P7 cert for TapeOut teams (`docs/OUTREACH_CERTS.md`).

8. What we disclose up front (`docs/AUDIT-REPORT.md`, synced to PR #4 `720b462`):
   - Discretionary cover, not regulated insurance; owner key sits outside cover.
   - Trigger B (not intended, 72h refund window + 2-of-3 review) is Foundry time-warped tested; Trigger A is live mainnet.
   - Guardian halt expires after 7 days (`PAUSE_DURATION`); daily payout breaker resets at UTC midnight; TapeOut factory `isSealed()` is currently `false`.

9. Live X Layer mainnet links:
   - Repo: [github.com/Adityaakr/ceiling](https://github.com/Adityaakr/ceiling)
   - Dashboard: [https://ceiling-cover.vercel.app](https://ceiling-cover.vercel.app)
   - DeWEB app (`3.2.499.tape`): [https://3-2-499.tapekit.org/](https://3-2-499.tapekit.org/)
   - ChatGPT Dots / MCP Gateway: [https://gateway-production-26d85310.up.railway.app](https://gateway-production-26d85310.up.railway.app)
   - Processor (`Ceiling`, chips `#1/#2/#3`): `0x63954A885f8743098F84Ab85eda40592d7545239`
   - Insured Vault (`policyId=1`): `0x5EBCF071905ac3b1dCa24Be91bB66a10AFdA8817`
   - P1–P7 Certificate: `0xfcc5d3a26cad2d0668bf2f1cff3f2329a0aa556d920dd18d313d0612b5207fdd`
   - 3-minute demo video: [https://youtu.be/QX4NrGQmjfM](https://youtu.be/QX4NrGQmjfM)

## Chinese summary (中文版速览)

Separate post for the TapeOut / X Layer Chinese community.

保险公司读不懂大模型，但他们读得懂芯片。Ceiling 是已部署在 X Layer 主网上的 AI 代理自主赔付保障协议（非受监管保险合同）：把代理的每笔上限、每日上限、新收款人上限与暂扣线固化进 TapeOut 芯片（处理器 `0x63954A885f8743098F84Ab85eda40592d7545239`，定价 `#1`、理赔 `#2`、策略 `#3`），任何人都能在浏览器里直接运行 `window.ceilingRecheck` 对全部 2^54 种输入重验 P1–P7 SAT 证明。

X Layer 主网实盘演练（`1.50` 美元 USDT0 资金池 / `1.25` 美元保险库 / `1.50` 美元七天保障 / `0.50` 美元保费）：代理尝试转出 5,000 美元 → **暂扣（Held）**，零资金转出；尝试 1.50 美元 → **拒绝（Refused）**，零资金转出；上限内的 1.25 美元 → **已支付（Paid）**。两名标记员在支付后确认诈骗地址，触发条件 A 由理赔芯片扣除 1 美元免赔额，自动将 **0.25 美元**退回保险库，资金池全程满足 `locked <= totalAssets`（`$1.25 <= $1.675`）。

DeWEB 链上前端：[https://3-2-499.tapekit.org/](https://3-2-499.tapekit.org/)（`3.2.499.tape`） · 仪表盘：[https://ceiling-cover.vercel.app](https://ceiling-cover.vercel.app) · 触发条件 B（72 小时退款窗口）仅在 Foundry 时间快进测试中验证，未在主网截止前走完。

## Pre-flight checklist before posting

- Verify every live address and OKLink tx hash comes from recorded `deployments/xlayer-mainnet.json` and regenerated `docs/SUBMISSION.md`.
- Confirm `$5,000` says **Held** (`暂扣（Held）`), `$1.50` says **Refused** (`拒绝（Refused）`), and `$1.25` says **Paid** (`已支付（Paid）`).
- Never include `0x...` ellipsis placeholders, fixture addresses, private keys, or mnemonics.
