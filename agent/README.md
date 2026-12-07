# Ceiling agent SDK

A small client for one vault. CE-10's demo agent should import it and not grow a second set of contract calls.

```ts
import { Ceiling, loadConfig } from "./client.js";

const ceiling = await Ceiling.connect(loadConfig(process.env.CEILING_CONFIG ?? ""));
const status = await ceiling.status();
const quote = await ceiling.quoteCover(14_000);
const preview = await ceiling.vault.pay(payee, 100, "api");
```

`pay` and `buyCover` simulate and return. They broadcast only when called with `{ send: true }`.

## Config

The caller passes a JSON file. The client does not fill in an RPC, a chain id, or any address.

```json
{
  "rpc": "http://127.0.0.1:18547",
  "chainId": 196,
  "token": "0x…",
  "processor": "0x…",
  "pricingChip": "1",
  "claimsChip": "2",
  "factory": "0x…",
  "registry": "0x…",
  "cover": "0x…",
  "pool": "0x…",
  "vault": "0x…",
  "certId": "0x…",
  "localLimitCents": 200
}
```

A chain 196 RPC must be `https`, except `http://127.0.0.1` for a local Anvil fork. `localLimitCents` is read by the MCP server. This client does not apply it.

`buyCover(limitCents, { maxPremiumCents })` refuses a quote above that many cents. The value is not sent to `CoverDesk.buy` until PR #4's ABI (`buy(address,bytes32,uint32,uint256)`) is the deployed one. Until then the check is local only.

## Calls

| Call | What it does |
| --- | --- |
| `ceiling.vault.pay(payee, amountCents, memo)` | Simulates `Vault.pay`. Returns `Paid`, `Held`, or `Refused`, plus the packed chip inputs. |
| `ceiling.status()` | Balance, today's counters, pool, and policies on this vault. |
| `ceiling.quoteCover(limitCents)` | Weekly premium in cents from the pricing chip. |
| `ceiling.buyCover(limitCents, options?)` | Simulates a cover purchase paid by the agent key. `maxPremiumCents` is held locally and is not a contract argument yet. A send also approves USDT0 when the allowance is short. |
| `ceiling.readCertificate()` | On-chain certificate for `certId`. |
| `ceiling.listPayments()` | Every vault payment, oldest first. |

Chip amounts are whole USDT cents. Contract token amounts are 6-decimal base units. `CENT_BASE` is `10_000n`: one cent is 10,000 base units. `toJson` turns bigints into decimal strings.

`memo` is a UTF-8 string of at most 31 bytes, or a 32-byte hex string.

## Sends

Dry-run is the default. A broadcast also has to pass one of these:

- Pinned loopback Anvil fork (`http://127.0.0.1:…` and `anvil_nodeInfo` reports a fork block): `send: true` and `CEILING_FORK_SEND=1`.
- X Layer mainnet (chain 196 on any other RPC): `send: true`, `CEILING_MAINNET_SEND=1`, and `confirm` equal to the `dryRunHash` just returned for that same action.

Any other chain is refused. The agent key is `CEILING_AGENT_KEY`, read at broadcast time only. `agentAddress()` returns the address and never the key. The key must be the vault's agent. Do not write it into the config file, a log, or a prompt.

## Saturation

`packPolicyInputs` saturates amount, spent, and spentNew at 65,535 cents. The vault pays only when the chip returns pay and the real cent amount is below 65,535. A larger amount is `Held` or `Refused`, never `Paid`. A truncated 65,536 would look like zero; the client does not truncate.

## MCP server

`agent/mcp.ts` speaks MCP over stdio. It exposes `ceiling_status`, `ceiling_certificate`, `ceiling_pay`, and `ceiling_buy_cover`. Each tool returns JSON. `ceiling_buy_cover` only quotes. The owner buys cover in the app or with `buyCover`.

`ceiling_pay` simulates first. `send: true` broadcasts on a loopback fork when the amount is within `localLimitCents`. A larger amount returns `pendingId` and sends nothing. There is no confirm argument. A person approves that id with `npx tsx agent/cli.ts approve <pending-id>`. The server cannot broadcast on mainnet; a mainnet agent payment uses the SDK. The agent wallet holds gas only. USDT stays in the vault.

```sh
CEILING_CONFIG=deployment.json npx tsx agent/mcp.ts
```

The Onchain OS skill is [skill/SKILL.md](skill/SKILL.md). The chip, not the prompt, bounds what you can spend.

## Fork tests

`npm test` skips the fork. To run it:

```sh
export PATH="$HOME/.foundry/bin:$PATH"
forge build --root contracts
npm run test:fork --prefix agent
```

The fixture starts Anvil on X Layer block 77763195, tapes out the demo chips, and deploys with `contracts/script/local-fork.sh deploy` (the CE-04 rehearsal entrypoint). It then registers a certificate and funds a vault itself. `local-fork.sh rehearse` also files the staged claim, so these tests do not call it. When CE-04 emits a machine-readable deployment, this fixture should read that instead of the Foundry journal.
