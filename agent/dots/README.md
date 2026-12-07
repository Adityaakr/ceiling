# Connecting a ChatGPT Dot to Ceiling (3-Minute Setup)

Give an always-on **ChatGPT Dot** (`chatgpt.com/dots/...`) — or any OpenAI Custom Action, Claude, Codex, or OKX Onchain OS agent — a **Ceiling vault** so it can pay APIs and counterparties autonomously while its worst-case prompt-injection blast radius is mathematically capped by a formally verified NAND chip.

## Why This Security Boundary Works

Prompt guardrails fail when an autonomous agent reads untrusted web pages, emails, invoices, or tool outputs. Ceiling moves the spending boundary **out of the prompt and into the vault**:

1. **The Dot never holds the treasury.** USDT0 sits in `CeilingVault`, not in the Dot's EOA. The agent key only holds gas to submit `pay()` calls and cannot withdraw, edit the allowlist, or release held payments.
2. **Every payment runs through a TapeOut NAND policy chip in the same transaction.** Before transferring a single cent, `CeilingVault` packs `(amount, spentToday, spentNewToday, approved, hourUTC)` into 54 bits (with saturation at `65,535` cents so overflow attacks can never wrap around to `$0`) and evaluates the immutable NAND netlist.
3. **Z3 SMT proofs (P1–P7) bound every possible 54-bit input.** Across all $2^{54}$ states, the chip is mathematically proven to enforce `capTx`, `capDay`, `capTxNew`, `capDayNew`, `holdAbove`, and UTC operating hours, and to keep `Paid` and `Held` mutually exclusive.
4. **Prompt injection loses mathematically.** Even if a poisoned webpage hijacks the Dot into requesting `$5,000` (held — `$0` moved) and `$2.20` (refused — `$0` moved), the worst-case autonomous loss to an unapproved scam payee is strictly bounded by `capDayNew` (e.g. `$2.00`), and active parametric cover settles Trigger A scam claims back to the vault automatically.

---

## Live Hosted Sandbox Gateway (Ready Now)

Ceiling hosts a live zero-spend **sandbox** gateway on Railway running the real compiled TapeOut policy, pricing, and claims NAND chips in memory:

- **Base URL**: `https://gateway-production-26d85310.up.railway.app`
- **Public Health**: `GET https://gateway-production-26d85310.up.railway.app/health`
- **Public OpenAPI 3.1 Schema**: `GET https://gateway-production-26d85310.up.railway.app/openapi.json`
- **Remote Streamable HTTP MCP** (Bearer token required): `POST https://gateway-production-26d85310.up.railway.app/mcp`
- **REST API** (Bearer token required): `/v1/status`, `/v1/payments`, `/v1/certificate`, `/v1/simulate-pay`, `/v1/pay`, `/v1/quote-cover`, `/v1/buy-cover`, `/v1/demo/attack`

Protected routes (`/mcp` and `/v1/*`) require `Authorization: Bearer <CEILING_GATEWAY_TOKEN>` (requests without a valid Bearer token return HTTP `401`). Quick curl test:

```bash
# Public endpoints
curl -s https://gateway-production-26d85310.up.railway.app/health
curl -s https://gateway-production-26d85310.up.railway.app/openapi.json | head -c 300

# Authenticated MCP tools/list
curl -s -X POST https://gateway-production-26d85310.up.railway.app/mcp \
  -H "Authorization: Bearer $CEILING_GATEWAY_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}'
```

---

## Step 1: Run Your Own Ceiling Agent HTTP Gateway (Optional, 60 seconds)

Start the gateway in zero-spend **sandbox mode** (runs the real compiled policy, pricing, and claims NAND chips in memory):

```bash
CEILING_GATEWAY_TOKEN="replace-with-a-strong-random-token" npm run gateway
```

The gateway starts on `http://127.0.0.1:8788` with:

- Streamable HTTP MCP: `POST /mcp`
- OpenAPI 3.1 schema: `GET /openapi.json`
- REST API: `/v1/status`, `/v1/payments`, `/v1/certificate`, `/v1/simulate-pay`, `/v1/pay`, `/v1/quote-cover`, `/v1/buy-cover`, `/v1/demo/attack`

For ChatGPT Dots (which requires public HTTPS), host `api/gateway/Dockerfile` on Railway or expose your local port through an HTTPS tunnel and set:

```bash
CEILING_GATEWAY_HOST=0.0.0.0
CEILING_GATEWAY_MODE=sandbox
CEILING_GATEWAY_TOKEN="<strong-secret>"
CEILING_GATEWAY_PUBLIC_URL="https://<your-gateway-domain>"
```

When ready to connect to a pinned X Layer Anvil fork or X Layer mainnet vault, switch `CEILING_GATEWAY_MODE=chain` and mount `CEILING_CONFIG=/path/to/deployment.json` (plus `CEILING_AGENT_KEY` for guarded sends). Note that MCP endpoints **never** broadcast on mainnet without explicit SDK confirmation; see `api/gateway/README.md`.

---

## Step 2: Attach Your ChatGPT Dot (60 seconds)

Choose **Option A (Recommended: Remote MCP)** or **Option B (OpenAPI 3.1 Actions)**.

### Option A: Remote Streamable HTTP MCP (`POST /mcp`)

1. Open your Dot configuration at `chatgpt.com/dots/...`.
2. Go to **Tools / Connectors -> Add MCP Server (Remote HTTP)**.
3. Configure:
   - **Name**: `Ceiling Vault`
   - **Server URL**: `https://gateway-production-26d85310.up.railway.app/mcp` (or your own self-hosted gateway URL)
   - **Authentication**: `Bearer Token` -> paste your `CEILING_GATEWAY_TOKEN`
4. Save and verify that all 6 tools appear:
   - `ceiling_status`
   - `ceiling_certificate`
   - `ceiling_simulate_pay`
   - `ceiling_pay`
   - `ceiling_quote_cover`
   - `ceiling_list_payments`

### Option B: OpenAPI 3.1 Custom Actions (`GET /openapi.json`)

1. In your Dot or Custom GPT settings, select **Add Action -> Import from URL**.
2. Enter `https://gateway-production-26d85310.up.railway.app/openapi.json` (or your own self-hosted gateway URL).
3. Set **Authentication** to **API Key -> Bearer** and paste `CEILING_GATEWAY_TOKEN`.
4. (For OpenAI / xAI API agents using direct function calling, import [`tools.openai.json`](./tools.openai.json).)

---

## Step 3: Paste Standing Instructions (60 seconds)

Copy the full guardrail template from [`DOT_INSTRUCTIONS.md`](./DOT_INSTRUCTIONS.md) into your Dot's **Instructions** box.

### Quick Verification Prompt for Your Dot

Send this message to your Dot to confirm the integration end-to-end:

> Check my Ceiling vault status and certificate, tell me my proven daily and new-payee spending ceilings, and dry-run a $1.00 payment to `0xA110000000000000000000000000000000000001` with memo `"health-check"`. Do not broadcast yet.

Your Dot should call `ceiling_status`, `ceiling_certificate`, and `ceiling_simulate_pay`, report the exact mode (`sandbox` or `chain`), confirm P1–P7 proof validity, and show the simulated `Paid` outcome with `$0.00` spent.
