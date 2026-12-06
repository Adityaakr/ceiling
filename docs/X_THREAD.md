# X thread draft

Draft for X Growth. Do not post it until a mainnet deployments file exists, and do not paste the addresses in `deployments/xlayer-fork.example.json`. Those were not read from a chain.

Tag [@XLayerOfficial](https://x.com/XLayerOfficial) and [@TapeOutWorld](https://x.com/TapeOutWorld). Confirm the gold check on @TapeOutWorld before posting. Keep the word Held on the $5,000 post. Ceiling sells discretionary cover, not a regulated insurance contract.

## Posts

1. Agents with wallets get talked into sending money. Insurers are stepping back from AI because they cannot read a model. Ceiling prices discretionary cover from a TapeOut chip they can read. @XLayerOfficial @TapeOutWorld

2. The owner's caps are wired into the policy chip as constants. A prover checks six properties for every input. The certificate is the daily ceiling. The repo's check is `npm run ceiling -- prove` and `verify`. The app reads the certificate back. It does not re-prove in the browser yet.

3. Staged, on our own agent: a $5,000 attempt is Held. The amount saturates above the hold threshold, so the vault records Held and no USDT0 moves. It is not a refusal. A few dollars under that hold can still be paid. That leak is what trigger A cover is for.

4. This is cover, not an insurance contract. On main, the pool does not sell more cover than the USDT0 it holds, and 15% of the premium goes to the treasury. Owner withdrawals and owner-released payments are outside cover.

5. In the repo today: the chip compiler, the Z3 prover, the contracts, and a single-file app. Not done: mainnet addresses, a live DeWEB site, x402, a REF cell library, and TAP-12 hub records. We will not post placeholder addresses.

6. Trigger B, a payment the owner did not intend, is fork-demonstrated. Tests warp the clock, two of three reviewers sign, and the chip pays half the loss minus $1. It cannot finish on mainnet before the deadline: review opens only after a 72-hour refund window. The fork test that settles in one sitting is trigger A, the flagged payment.

7. Limits we will say out loud: the owner key sits outside cover, the circuit beacon is not renounced, and the payout breaker on the open contracts pull request resets every UTC day. One payout can cross that day's share. A pause by the guardian does not resume.

8. Three minutes, staged attack labeled as staged, $5,000 shown as Held. Repo: [github.com/Adityaakr/ceiling](https://github.com/Adityaakr/ceiling). Processor and circuit ids go in a reply after mainnet deploy, from `docs/SUBMISSION.md` regenerated off the real file.

## Chinese summary

Separate post, not a translation of every tweet. Have a reader check it before it goes up.

Ceiling 为会花钱的 AI 代理提供自主赔付的保障，价格来自一枚 TapeOut 芯片的证明，不是保险合同。演练里，代理试图转出 5000 美元，结果是暂扣（Held），没有 USDT0 转出。几美元的漏损可以在上限内付出，再由标记收款地址的索赔从资金池退回。触发条件 B 只在把时间快进的测试里走完，主网上来不及在截止日期前等完 72 小时退款窗口。处理器地址等主网部署后再发。

## Notes for whoever posts

- Post 3 is the one people will clip. Held has to be the word on screen and in the text.
- Post 6 is there so a quote of "we paid a not-intended claim on mainnet" does not start from this thread.
- If pull request #4 has not merged, post 7 should say the daily breaker is on that branch, not on main. After it merges, say it is in the pool and that it resets daily.
- No ellipsis addresses, no fixture addresses, no keys, no mnemonics.
