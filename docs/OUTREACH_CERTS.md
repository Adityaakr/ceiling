# External TapeOut agent-chip inspection and launch outreach

Read-only mainnet inspection of real TapeOut Accelerate processors and circuits on X Layer (`chainId = 196`), plus ready-to-send outreach drafts to onboard at least 3 external agents immediately after Ceiling's mainnet deploy.

**Safety and provenance note:** Every address, circuit ID, gate count, I/O shape, and netlist hash below was read directly from X Layer mainnet via `https://rpc.xlayer.tech` (read-only `eth_call` and `eth_getStorageAt`) and cross-checked against each team's public GitHub repository. Nothing in this file was posted publicly, and no mainnet transactions were sent.

Ceiling sells discretionary cover, not a regulated insurance contract. Free 1-week launch cover is offered from Ceiling's own fully reserved launch pool once `deployments/xlayer-mainnet.json` is recorded.

## Mainnet snapshot

| Field | Verified on-chain value |
| --- | --- |
| Network / RPC | X Layer mainnet (`chainId = 196`), `https://rpc.xlayer.tech` |
| Blocks inspected | `77,854,323` (Latch, Bastion Warden, TapeFlow, ChipShop/OrderGuard) and `77,854,359` (TapeTip/Cerebr) |
| TapeOut processor factory | `0x1f09DAeFA827f02CBb40967cc91b259763760761` (`cpuCount() = 495`, `isSealed() = false`) |
| Circuit beacon | `0xf70d1ed4f62CF3780157B0b421b7E2F45bD0991C` |
| Beacon implementation | `0x977f217887E085D298Cb3819cDAD5A0ee35F29B2` |

Every processor below returned `factory.isCPU(processor) == true` and resolved to the same beacon implementation (`0x977f217887E085D298Cb3819cDAD5A0ee35F29B2`) at the inspected block. Because `factory.isSealed()` is currently `false`, Ceiling certificates pin `circuitImplementation` and `block` per TAP-02 section 7.

## Core underwriting finding across live TapeOut circuits

All five inspected projects use real on-chain `eval()` gates on X Layer mainnet, and **none of their existing policy circuits wires numeric USDT0 spending limits into the netlist**:

- **Latch #2**, **Bastion Warden #6**, **TapeFlow #1**, and **TapeTip (Cerebr) #1** compute spending checks in Solidity and pass 1-bit boolean summary pins (`withinTxCap`, `withinDailyCap`, `single_limit_ok`, `daily_limit_ok`, `trade cap`) into the circuit.
- A SAT solver inspecting only those netlists can prove **boolean gating** (for example, `ALLOW` and `ESCALATE` are mutually exclusive, or `allow == 0` whenever `daily_limit_ok == 0`), but **cannot extract a provable dollar ceiling (`capDay`, `capDayNew`, `holdAbove`) from the circuit bytes alone**.
- **ChipShop #33** is a seller-side licensing/pricing chip (`8 in -> 8 out`), while its AI-agent buyers pay in USD₮0 via MCP or x402 without a buyer-side spending circuit.

This confirms the exact market gap Ceiling fills: pairing any of these existing TapeOut agent stacks with a 1-step **Ceiling v1 policy chip** (`54 in -> 2 out`, `471 NAND`, `nState = 0`, constants wired in USDT cents) upgrades boolean gating into a **P1–P7 formally proven daily spending ceiling** that can be underwritten and backed by a fully reserved USDT0 pool.

## Verified external processors and circuits

| Project | Repo | Processor (`isCPU = true`) | Circuit ID | Shape (`in / out / state`) | Gates / bytes | Pure NAND (`nState = 0`) | Direct P1–P7 bound? |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Latch | [sollid-web/latch](https://github.com/sollid-web/latch) | `0x3728a5dfE596F6bF7309cA911e61ecaC9b0b6813` (`Latch Policy`, `LATCHP`) | `#1` (retired) | `7 / 1 / 0` | `13` / `91 B` | Yes | No (boolean safety pins) |
| Latch | [sollid-web/latch](https://github.com/sollid-web/latch) | `0x3728a5dfE596F6bF7309cA911e61ecaC9b0b6813` (`Latch Policy`, `LATCHP`) | `#2` (live) | `16 / 3 / 0` | `101` / `707 B` | Yes | No (boolean safety pins; caps in Solidity) |
| Bastion Warden | [zColdWater/bastion-warden-tapeout](https://github.com/zColdWater/bastion-warden-tapeout) | `0x244fA5B479096A8f3493b3Dbb9122b7DB18D15c8` (`ICAT-Flame Chip`, `ICFC`) | `#6` (live policy) | `8 / 2 / 0` | `25` / `175 B` | Yes | No (8 boolean flags; native OKB caps only) |
| Bastion Warden | [zColdWater/bastion-warden-tapeout](https://github.com/zColdWater/bastion-warden-tapeout) | `0x244fA5B479096A8f3493b3Dbb9122b7DB18D15c8` (`ICAT-Flame Chip`, `ICFC`) | `#7` (breaker) | `10 / 2 / 1` | `101` / `224 B` | No (`1 LATCH + REF`) | No (stateful `nState = 1`, rejected by v1 prover) |
| TapeFlow | [bingfasamsung-boop/tapeflow-tapeout-accelerate](https://github.com/bingfasamsung-boop/tapeflow-tapeout-accelerate) | `0x173b0C58d08e053ae6a2c2Ffe4bB51C37C03C9A3` (`TapeFlow X`, `TFX`) | `#1` (live policy) | `5 / 1 / 0` | `10` / `70 B` | Yes | No (5-input AND over boolean flags) |
| ChipShop (OrderGuard) | [vincentofweb3/chipshop](https://github.com/vincentofweb3/chipshop) | `0x57F319CF056F72F48cF1dbb670F2A3DB007Aa355` (`OrderGuard`, `OGD`) | `#33` (T1 license) | `8 / 8 / 0` | `92` / `644 B` | Yes | No (seller-side licensing/pricing chip) |
| TapeTip (Cerebr) | [jozzy001mail/tape-tip](https://github.com/jozzy001mail/tape-tip) | `0xB04EB79D1A5EECaabAAfF7B77d7c27578EE693FF` (`Cerebr`, `CRBR`) | `#1` (public AND) | `2 / 1 / 0` | `2` / `14 B` | Yes | No (2-input AND; testnet settlement) |

## Detailed inspection records

### 1. Latch (`sollid-web/latch`) — Priority #1 onboarding target

- **Processor:** `0x3728a5dfE596F6bF7309cA911e61ecaC9b0b6813` (`Latch Policy`, `LATCHP`, `nextId = 2`)
- **Live circuits verified at block `77,854,323`:**
  - Circuit `#1` (retired): `7 in / 1 out / nState = 0 / 13 NAND` (`91` bytes), `keccak256 = 0xbace3164771b000d4dcbd94e222950ab2375e058abcbdf0171e0162894d4291f`, `sha256 = 0x24a65f7160f877fc15ecbbfa8df5d2e1eb49da7f501d08d9d12a8f23a7263892`
  - Circuit `#2` (live): `16 in / 3 out / nState = 0 / 101 NAND` (`707` bytes), `keccak256 = 0xa2b4374f8df5eb62564f148a8d96796f0f325826c3eae0b27d5db3f00069cfb1`, `sha256 = 0xec23ae556954938a7d83248d43c304c10782bd207e2bab4962baa452ad18d7f9`
- **Live ecosystem footprint:** `LatchFactory2` (`0x6950d27b335c88995F125B9f5Fe6F9e0b11B74d9`), `LatchVault` template (`0xCf6b3C283D452AE4eFE6e01A378a5f7e0E8E10D1`), USDT0 (`0x779Ded0c9e1022225f8E0630b35a9b54bE713736`), DeWEB at [2-2-435.tapekit.org](https://2-2-435.tapekit.org/), web app at [okblatch.xyz](https://okblatch.xyz), OKX Agentic Wallet skill (`latch-plugin`).
- **Pin-layout & ceiling-bound assessment:** Circuit `#2` packs 7 safety booleans (pause state, keeper, recipient, price, trade cap, daily cap/spacing, balance), 3 price-move depth bits, 2 TWAP deviation bits, 2 strategy bits, and 2 reserved bits into 16 pins, outputting allow/deny + a `0x–3x` trade multiplier. Because `LatchVault.sol` evaluates the numeric trade/daily caps in Solidity before passing booleans to the chip, Circuit `#2` cannot independently prove a numeric USDT0 daily ceiling from netlist bytes.
- **1-step Ceiling adapter:** Keep Circuit `#2` for trade sizing, and put an autonomous Latch operator/agent's USDT0 spend rail behind a Ceiling v1 policy chip (`54 in -> 2 out`, `471 NAND`) + `CeilingVault` clone (EIP-1167, same vault pattern Latch uses). One `tapeout` + `CoverDesk.buy` covers autonomous USDT0 outlays with a public P1–P7 certificate.

### 2. Bastion Warden (`zColdWater/bastion-warden-tapeout`) — Priority #2 onboarding target + mutual verification partner

- **Processor:** `0x244fA5B479096A8f3493b3Dbb9122b7DB18D15c8` (`ICAT-Flame Chip`, `ICFC`, `nextId = 8`)
- **Live circuits verified at block `77,854,323`:**
  - Circuit `#6` (live policy): `8 in / 2 out / nState = 0 / 25 NAND` (`175` bytes), `keccak256 = 0x8c15498f597d9b4211a88b4b34238c62d3098ca29e5022f107f554f9dc483d8f`, `sha256 = 0x1ca7effef275a5cef1876d9536e01c8ffb5d7d85f319b12508e999c48b5ef4fb` (exact match to `reports/shipbastion-guard-policy.json`)
  - Circuit `#7` (stateful breaker): `10 in / 2 out / nState = 1 / 101 gates` (`224` bytes), `keccak256 = 0xa8b06e7b8cd2499556753e10dbd99d67ebde790a675a65189a831597a89e3c29`, `sha256 = 0x05fa50a0b4c1b0dd9b11e016011f6449d91041a3e3ea441b7cb81910c6e4dba3` (`1 LATCH + 4 REF` to Circuit `#6`)
- **Live ecosystem footprint:** `BastionRegistry` (`0x7F4f2f31e088F4cDBfA78e57d09baE73c5E8e420`), `BastionGuard` (`0x8646e4eDe13C95D0425B4Eea84D6F4F0f06f6ecd`), web app at [warden.shipbastion.com](https://warden.shipbastion.com), 7 read-only MCP tools.
- **Pin-layout & ceiling-bound assessment:**
  - Circuit `#6` has the closest output shape to Ceiling (`out 0 = ALLOW`, `out 1 = ESCALATE`, mutually exclusive — directly analogous to Ceiling's P6). However, all 8 inputs (`allowlisted`, `withinTxCap`, `withinDailyCap`, `cosigned`, `highValue`, `targetAudited`, `selectorAllowed`, `paused`) are 1-bit booleans computed in `BastionGuard.sol`, and `BastionGuard` explicitly notes that its value caps govern native OKB rather than ERC-20/USDT0 transfer amounts inside calldata.
  - Circuit `#7` uses `nState = 1` (`LATCH` + `REF`), which Ceiling's v1 combinational NAND-only prover rejects.
- **1-step Ceiling adapter + two-way integration:**
  1. Pair `BastionGuard` agents that spend USDT0 with a Ceiling v1 policy chip (`54 in -> 2 out`) + `CeilingVault` so numeric USDT0 caps (`capTx`, `capDay`, `capDayNew`, `holdAbove`) are proved in hardware (P1–P7) and backed by Ceiling's cover pool.
  2. Cross-attest Ceiling's pricing, claims, and policy circuits inside `BastionRegistry` (`0x7F4f2f31e088F4cDBfA78e57d09baE73c5E8e420`), which continuously re-checks `isCPU`, `sha256(netlist)`, and live beacon implementation on-chain.

### 3. TapeFlow (`bingfasamsung-boop/tapeflow-tapeout-accelerate`) — Priority #3 onboarding target

- **Processor:** `0x173b0C58d08e053ae6a2c2Ffe4bB51C37C03C9A3` (`TapeFlow X`, `TFX`, `nextId = 1`)
- **Live circuit verified at block `77,854,323`:**
  - Circuit `#1` (`TapeFlowPolicyGateV1`): `5 in / 1 out / nState = 0 / 10 NAND` (`70` bytes), `keccak256 = 0xaef156f15345c4aa3dd16a870848055da81e247e87e2568ccc5c886086c24152`, `sha256 = 0x48fe23fa20762b1a0e719454b0b6e00cae0bdc8765b9fd5ab679725f43b24a2e`
- **Live ecosystem footprint:** TapeFlow Hub (`0xD0FeCB3371d5DdCde9bfeF436D1E0DFBa8B8e074`), Circuit Budget Policy V2 (`0x73Bebf28704e0D4e56eDD559291484c18C091Ed5`), DeWEB at [1-2-247.tapekit.org](https://1-2-247.tapekit.org/), web app at [tapeflow.world](https://tapeflow.world/), Agent Kit with MCP + custom `tapeflow-hub` x402 v2.
- **Pin-layout & ceiling-bound assessment:** `TapeFlowPolicyGateV1.blif` implements a 5-input AND over `not_frozen`, `single_limit_ok`, `daily_limit_ok`, `allowlist_ok`, and `addresses_ok` with 1 output (`allow`) and no `hold` signal. Numeric single/daily budgets live in Solidity (`Circuit Budget Policy V2`), so Circuit `#1` proves conjunctive gating over 32 boolean states rather than a numeric USDT0 daily cap.
- **1-step Ceiling adapter:** TapeFlow's Agent Kit buyers can route USDT0 checkout funds through a `CeilingVault` bound to a Ceiling v1 policy chip (`54 in -> 2 out`), gaining a P1–P7 daily cap and Trigger A scam-merchant cover while keeping TapeFlow checkout and TapeRelay escrow unchanged.

### 4. ChipShop on OrderGuard (`vincentofweb3/chipshop`) — Priority #4 onboarding target (AI buyer agents)

- **Processor:** `0x57F319CF056F72F48cF1dbb670F2A3DB007Aa355` (`OrderGuard`, `OGD`, `nextId = 47`)
- **Live circuits verified at block `77,854,323`:**
  - Circuit `#33` (T1 Standard License v1): `8 in / 8 out / nState = 0 / 92 NAND` (`644` bytes), `keccak256 = 0x5c83c5a59ff04ba5c80d84e25ea468b1505a139483da25708fdcdf4441036093`, `sha256 = 0xbfb02d41510150b1da811e70561a87807fe4202867c280a806dfb2825a5b48b9`
  - Circuit `#32` (HQ / DeWEB container): `0 in / 1 out / nState = 0 / 1 NAND` (`7` bytes), `keccak256 = 0x2d51179c25b1d9fd60cc27d35200c1294a60450109f60ee74c9eab90cd8e78b9`, live at [32-2-272.tapekit.org](https://32-2-272.tapekit.org/)
  - Circuit `#34` (Example shop): `5 in / 8 out / nState = 0 / 92 gates` (`55` bytes, uses REF to `#33`)
  - Also verified on OrderGuard: Circuit `#22` (`24 in / 1 out / nState = 0 / 37 NAND`, `259` bytes) and Circuit `#28` (`2 in / 1 out / nState = 1 / 6 gates`, `39` bytes)
- **Live ecosystem footprint:** `ChipShopMarket` (`0x988441AE56e5A66cFDAc660dd60d8AB6b1A78DaC`), USD₮0 EIP-3009 payments, MCP server + x402 buyer flow for AI agents.
- **Pin-layout & ceiling-bound assessment:** Circuit `#33` prices and licenses digital files on the seller side (`256` input combinations). It does not constrain a buyer agent's wallet.
- **1-step Ceiling adapter:** Give ChipShop's autonomous MCP/x402 buyer agents a `CeilingVault` + Ceiling v1 policy chip (`capTx`, `capDay`, `capDayNew`, `holdAbove`) so owners can cap daily USD₮0 file purchases and claim Trigger A payouts if a prompt-injected agent buys from a flagged seller.

### 5. TapeTip on Cerebr (`jozzy001mail/tape-tip`) — Priority #5 onboarding target (social tipper template)

- **Processor:** `0xB04EB79D1A5EECaabAAfF7B77d7c27578EE693FF` (`Cerebr`, `CRBR`, `nextId = 39`)
- **Live circuit verified at block `77,854,359`:**
  - Circuit `#1` (public 2-input AND): `2 in / 1 out / nState = 0 / 2 NAND` (`14` bytes), `keccak256 = 0x04669453a8027de5f595aa0edb7ecde0ceeeeb53fa00d00d726ee64082e46be3`, `sha256 = 0xcdb4ae81ecb4181e12738217646182a3bcdad343fe80fd0e3602df6ab2a13ff2`
- **Pin-layout & ceiling-bound assessment:** Pure 2-input NAND-based AND (`bit 0 = within limits`, `bit 1 = tipper confirmed`), with settlement currently on X Layer testnet (`chainId = 1952`). No numeric spending ceiling is encoded in the netlist.
- **1-step Ceiling adapter:** Directly matches Ceiling's "Social tipper" template once settlement moves to X Layer mainnet USDT0—swapping the 2-bit AND gate for a Ceiling v1 policy chip (`54 in -> 2 out`) enables P1–P7 certification and weekly cover.

## Ready-to-send outreach messages (do not send before mainnet deploy)

Replace `<CEILING_DEWEB_URL>` and `<CEILING_PROCESSOR>` from `deployments/xlayer-mainnet.json` before sending. Goal: onboard at least 3 external agent vaults right after mainnet launch with **free 1-week launch cover + free P1–P7 verification certificate**.

### Outreach 1 — Latch (`sollid-web/latch`, event Telegram or GitHub issue)

> Hey Latch team — huge fan of what you shipped on X Layer mainnet. We just inspected `Latch Policy` (`0x3728a5dfE596F6bF7309cA911e61ecaC9b0b6813`) Circuit `#2` (`16 in / 3 out / 101 NAND`, `707` bytes) live at block `77,854,323` and loved how clean your EIP-1167 vault + `2-2-435.tapekit.org` DeWEB flow is.
>
> We built **Ceiling** for TapeOut Accelerate: formal SAT-proven daily spending ceilings (P1–P7 over all `2^54` inputs) + fully reserved USDT0 discretionary cover for AI-agent wallets. Since Latch Circuit `#2` takes boolean safety pins while numeric caps live in `LatchVault.sol`, pairing a Latch agent's USDT0 spend rail with a 1-step Ceiling policy chip (`54 in / 2 out`, `471 NAND`) lets any user or counterparty verify the exact dollar daily cap in their browser and get on-chain cover against flagged scams.
>
> We'd love to gift Latch **a free verification certificate + free 1-week mainnet launch cover** on our live X Layer pool (`<CEILING_DEWEB_URL>`). Takes 2 minutes—want us to spin up a demo policy chip for your `latch-plugin` agent?

### Outreach 2 — Bastion Warden (`zColdWater/bastion-warden-tapeout`, event Telegram or GitHub issue)

> Hey ShipBastion / Bastion Warden team — we just verified your live policy circuit on `ICAT-Flame Chip` (`0x244fA5B479096A8f3493b3Dbb9122b7DB18D15c8`) Circuit `#6` (`8 in / 2 out / 25 NAND`, `175` bytes) and breaker Circuit `#7` (`10 in / 2 out / 1 LATCH`) at block `77,854,323`.
>
> Our projects fit together like puzzle pieces:
>
> 1. `BastionGuard` (`0x8646e4eDe13C95D0425B4Eea84D6F4F0f06f6ecd`) gates native OKB calls via 8 boolean flags; **Ceiling** adds bit-vector SAT-proven numeric USDT0 daily/per-tx/hold ceilings (P1–P7) + fully reserved USDT0 discretionary cover on top of a `CeilingVault`.
> 2. Your `BastionRegistry` (`0x7F4f2f31e088F4cDBfA78e57d09baE73c5E8e420`) live-checks `isCPU` + beacon implementation (`0x977f217887E085D298Cb3819cDAD5A0ee35F29B2`) + netlist hash on-chain.
>
> Would you be open to a quick post-launch collab: we give a `BastionGuard` agent **free P1–P7 certification + free 1-week USDT0 launch cover** on Ceiling (`<CEILING_DEWEB_URL>`), and we register Ceiling's processor (`<CEILING_PROCESSOR>`) circuits in `BastionRegistry`?

### Outreach 3 — TapeFlow (`bingfasamsung-boop/tapeflow-tapeout-accelerate`, Telegram `https://t.me/Naani_Developer` or X `@BitGoldKnight`)

> Hey TapeFlow team — we just inspected `TapeFlow X` (`0x173b0C58d08e053ae6a2c2Ffe4bB51C37C03C9A3`) Circuit `#1` (`5 in / 1 out / 10 NAND`, `70` bytes) live at block `77,854,323` and saw your Agent Kit (MCP + x402 v2) + `1-2-247.tapekit.org` checkout.
>
> Because `TapeFlowPolicyGateV1` checks 5 boolean pins (`single_limit_ok`, `daily_limit_ok`, etc.) computed in `Circuit Budget Policy V2`, an agent's dollar spending cap lives in Solidity rather than in the chip itself. With **Ceiling**, any TapeFlow buyer agent can hold USDT0 in a `CeilingVault` backed by a 471-NAND policy chip whose per-tx, daily, new-payee, and hold caps are formally SAT-proven (P1–P7) — and covered against flagged scam payees from our fully reserved USDT0 pool.
>
> We're offering TapeFlow **free 1-week launch cover + a free P1–P7 verification certificate** (`<CEILING_DEWEB_URL>`) right after mainnet deploy. Happy to wire up a test agent wallet for your Agent Kit!

### Outreach 4 — ChipShop (`vincentofweb3/chipshop`, event Telegram or GitHub issue)

> Hey ChipShop team — we just verified `OrderGuard` (`0x57F319CF056F72F48cF1dbb670F2A3DB007Aa355`) Circuit `#33` (`8 in / 8 out / 92 NAND`, `644` bytes) and your DeWEB copy at `32-2-272.tapekit.org` at block `77,854,323`.
>
> Your seller-side licensing chips + USD₮0 MCP/x402 agent buyer flow are super clean. We built **Ceiling** for the buyer side: a `CeilingVault` + 471-NAND TapeOut policy chip that formally proves an AI buyer agent's daily USD₮0 cap (P1–P7, re-checkable in the browser) and backs it with fully reserved USDT0 discretionary cover if an agent is tricked into paying a flagged seller.
>
> Would love to sponsor **free 1-week launch cover + a free P1–P7 certificate** (`<CEILING_DEWEB_URL>`) for your demo MCP/x402 buyer agent as one of our first external insured agents on X Layer mainnet.
