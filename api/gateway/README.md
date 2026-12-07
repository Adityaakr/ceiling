# Ceiling Agent HTTP Gateway

Unified **Streamable HTTP MCP** (`POST /mcp`) + **OpenAPI 3.1 REST** (`/v1/*`, `/openapi.json`) gateway for connecting always-on AI agents — including **ChatGPT Dots**, OpenAI Custom Actions, Claude, Codex, and OKX Onchain OS agents — directly to a Ceiling vault.

## Operating Modes

Set `CEILING_GATEWAY_MODE` to choose between two modes. Every JSON response includes `"mode": "sandbox" | "chain"` so sandbox output is never confused with mainnet state.

### 1. `sandbox` mode (default, zero spend)

Starts out of the box with no RPC or private key required. Runs the **real compiled TapeOut NAND chips** in memory (`compilePolicy`, `compilePricing`, `compileClaims` from `chips/index.ts`, plus Z3 SMT P1–P7 proof verification from `prover/proof.ts`) against a stateful micro-demo vault:

- Daily cap (`capDay` / `capTx`): **$3.00** (`300` cents)
- New unapproved payee cap (`capDayNew` / `capTxNew`): **$2.00** (`200` cents)
- Hold threshold (`holdAbove`): **$2.50** (`250` cents)
- Vault balance: **$5.00** | CoverPool: **$7.00** total (**$6.00** active cover, **$1.00** free)
- Realistic allowlist + stateful payment history + 2-of-2 flag simulation + Trigger A **$1.00** claim settlement

### 2. `chain` mode (X Layer mainnet or pinned Anvil fork)

Set `CEILING_GATEWAY_MODE=chain` and `CEILING_CONFIG=/path/to/deployment.json` (plus `CEILING_AGENT_KEY` for guarded sends). Wraps `Ceiling` from `agent/client.ts` using the frozen contract ABIs (including 4-arg `CoverDesk.buy(vault, certId, limit, maxPremium)`), preserving every dry-run, `CEILING_FORK_SEND=1`, `CEILING_MAINNET_SEND=1`, and `localLimitCents` guard. Private keys and gateway tokens are never logged or returned.

## Quick Start

```bash
# Start in sandbox mode on http://127.0.0.1:8788
npm run gateway

# Or with Bearer token auth enabled
CEILING_GATEWAY_TOKEN=replace-with-secret npm run gateway
```

Smoke test:

```bash
curl -s http://127.0.0.1:8788/health
curl -s http://127.0.0.1:8788/v1/status
curl -s http://127.0.0.1:8788/v1/certificate
curl -s -X POST http://127.0.0.1:8788/v1/demo/attack
```

## Endpoints

| Method | Path | Auth | Description |
| --- | --- | --- | --- |
| `GET` | `/health` | Public | Status, operating mode (`sandbox` \| `chain`), chainId, and vault address. |
| `GET` | `/openapi.json` | Public | OpenAPI 3.1.0 schema with `operationId`s tailored for ChatGPT Dots & OpenAI Actions. |
| `GET` | `/llms.txt` | Public | AI-native `llms.txt` discovery index with live gateway mode, MCP/OpenAPI routes, and X Layer mainnet addresses. |
| `GET` | `/.well-known/agent-card.json` | Public | A2A Agent Card advertising capabilities, skills, auth schemes, and mainnet verification proof coordinates. |
| `GET` | `/.well-known/mcp.json` | Public | Streamable HTTP MCP discovery manifest with protocol versions and full JSON schemas for all 6 tools. |
| `GET` | `/v1/status` | Bearer* | Vault balance, today's spend vs `capDay`/`capDayNew`, active cover, pool solvency, and pending holds. |
| `GET` | `/v1/payments` | Bearer* | Recent payment history (`Paid`, `Held`, `Refused`, `Flagged`, `Settled`). Optional `?limit=N`. |
| `GET` | `/v1/certificate` | Bearer* | Policy limits, NAND gate count, netlist hash, and P1–P7 proof verification summary. |
| `POST` | `/v1/simulate-pay` | Bearer* | Dry-run policy chip evaluation for `{ payee, amountCents, memo }`. Never moves funds. |
| `POST` | `/v1/pay` | Bearer* | Chip-gated payment. Enforces optional `localLimitCents`; models cannot override chip limits. |
| `POST` | `/v1/quote-cover` | Bearer* | Weekly USDT0 cover premium from the 370-NAND pricing chip for `{ limitCents }`. |
| `POST` | `/v1/buy-cover` | Bearer* | Simulate or buy weekly cover via 4-arg `buy(vault, certId, limit, maxPremium)`. |
| `POST` | `/v1/demo/attack` | Bearer* | Sandbox-only staged prompt-injection sequence (`$5,000` Held -> `$2.20` Refused -> `$2.00` Paid -> 2-of-2 Flag -> `$1.00` Settled). |
| `POST` | `/mcp` | Bearer* | Streamable HTTP MCP (JSON-RPC 2.0: `initialize`, `notifications/initialized`, `tools/list`, `tools/call`). |

\*Bearer auth (`Authorization: Bearer <token>`) is enforced when `CEILING_GATEWAY_TOKEN` is set.

## MCP Tools (`POST /mcp`)

- `ceiling_status`
- `ceiling_certificate`
- `ceiling_simulate_pay`
- `ceiling_pay` (no `confirm` or cap-override parameters; cannot broadcast on mainnet)
- `ceiling_quote_cover`
- `ceiling_list_payments`

## Environment Variables

- `CEILING_GATEWAY_MODE`: `sandbox` (default when `CEILING_CONFIG` is unset) or `chain`.
- `CEILING_GATEWAY_HOST`: Bind address (default `127.0.0.1`, set `0.0.0.0` in containers).
- `PORT` / `CEILING_GATEWAY_PORT`: Listening port (default `8788`).
- `CEILING_GATEWAY_PUBLIC_URL`: Public HTTPS origin advertised in `/openapi.json`.
- `CEILING_GATEWAY_TOKEN`: Optional Bearer token protecting `/v1/*` and `/mcp`.
- `CEILING_GATEWAY_LOCAL_LIMIT_CENTS`: Optional per-call local cap in cents; cannot be overridden by requests.
- `CEILING_CONFIG`: Deployment JSON path (required in `chain` mode).
- `CEILING_AGENT_KEY`: Agent wallet private key (chain mode sends only; never exposed).
- `CEILING_FORK_SEND` / `CEILING_MAINNET_SEND`: Broadcast safety switches from `agent/client.ts`.

## Container / Railway Hosting

Build and run with Docker:

```bash
docker build -f api/gateway/Dockerfile -t ceiling-gateway .
docker run --rm -p 8788:8788 -e CEILING_GATEWAY_TOKEN=change-me ceiling-gateway
```

For ChatGPT Dots (which requires HTTPS), deploy `api/gateway/Dockerfile` to Railway (or any HTTPS container host), set `CEILING_GATEWAY_PUBLIC_URL=https://<your-domain>` and `CEILING_GATEWAY_TOKEN`, then connect your Dot to `https://<your-domain>/mcp`. See `agent/dots/README.md` for the 3-minute setup walkthrough.
