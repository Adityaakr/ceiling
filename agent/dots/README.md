# Connecting a compatible agent client to Ceiling

Use this guide to configure a client that supports remote Streamable HTTP MCP with Bearer authentication, or OpenAPI 3.1 Actions. The repository provides a Dots setup template and server-side integration tests. A completed native ChatGPT Dots connection and multi-person usage remain unverified.

## Why This Security Boundary Works

Prompt guardrails fail when an autonomous agent reads untrusted web pages, emails, invoices, or tool outputs. Ceiling moves the spending boundary **out of the prompt and into the vault**:

1. **The vault holds the treasury.** The designated agent key can submit `pay()` calls. The vault owner controls withdrawals, the allowlist, and release of held payments.
2. **Every agent payment runs through a TapeOut NAND policy chip in the same transaction.** Before transferring USDT0, `CeilingVault` packs `(amount, spentToday, spentNewToday, approved, hourUTC)` into 54 bits and evaluates the configured NAND netlist.
3. **Z3 SMT proofs (P1–P7) bound every possible 54-bit input.** Across all $2^{54}$ states, the chip is mathematically proven to enforce `capTx`, `capDay`, `capTxNew`, `capDayNew`, `holdAbove`, and UTC operating hours, and to keep `Paid` and `Held` mutually exclusive.
4. **The policy limits delegated spend even when the agent requests an unsafe payment.** The [staged mainnet demo](../../README.md#staged-mainnet-demonstration) records all three outcomes and a Trigger A claim settled to the vault.

---

## Hosted X Layer gateway

The Railway gateway runs in `chain` mode on X Layer (chain ID 196). Use the local `sandbox` option below for the in-memory demo.

- **Base URL**: `https://gateway-production-26d85310.up.railway.app`
- **Public Health**: `GET https://gateway-production-26d85310.up.railway.app/health`
- **Public OpenAPI 3.1 Schema**: `GET https://gateway-production-26d85310.up.railway.app/openapi.json`
- **Public Self-Service Key Minting**: `POST https://gateway-production-26d85310.up.railway.app/v1/keys` (or 1-click at `https://ceiling-cover.vercel.app/#/app/connect`) — issues a personal stateless HMAC Bearer key (`scope: read-simulate`) that reads live X Layer mainnet and simulates TapeOut Chip #3 without broadcasting or spending operator funds.
- **Stateless OAuth 2.1 + PKCE + DCR**: `/.well-known/oauth-protected-resource`, `/.well-known/oauth-authorization-server`, `/oauth/register`, `/oauth/authorize`, `/oauth/token` (exact signed `redirect_uri` binding; same-origin browser consent handoff).
- **Remote Streamable HTTP MCP**: `POST https://gateway-production-26d85310.up.railway.app/mcp` (supports `Authorization: Bearer <token>`, OAuth 2.1, or `?token=<ceil_v1_...>` for self-service keys only).
- **REST API** (Bearer token required): `/v1/status`, `/v1/payments`, `/v1/certificate`, `/v1/simulate-pay`, `/v1/pay`, `/v1/quote-cover`, `/v1/buy-cover`, `/v1/keys/me`, `/v1/keys/revoke`. The `/v1/demo/attack` route runs only in sandbox mode.

Protected routes (`/mcp` and `/v1/*`) accept either a self-service `ceil_v1_...` key (`read-simulate`) or the operator's `CEILING_GATEWAY_TOKEN` (`master`). Requests without a valid token return HTTP `401`. Quick curl test:

```bash
# Mint a personal zero-spend-safe API key (no operator secret needed)
CEILING_MCP_TOKEN=$(curl -s -X POST https://gateway-production-26d85310.up.railway.app/v1/keys \
  -H "Content-Type: application/json" \
  -d '{"label":"My Agent"}' | node -e 'const d = JSON.parse(require("fs").readFileSync(0,"utf8")); console.log(d.key);')

# Authenticated MCP tools/list
curl -s -X POST https://gateway-production-26d85310.up.railway.app/mcp \
  -H "Authorization: Bearer $CEILING_MCP_TOKEN" \
  -H "Accept: application/json, text/event-stream" \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}'
```

---

## Step 1: Run Your Own Ceiling Agent HTTP Gateway (Optional, 60 seconds)

Start the gateway in zero-spend **sandbox mode** (runs the real compiled policy, pricing, and claims NAND chips in memory):

```bash
CEILING_GATEWAY_MODE=sandbox CEILING_GATEWAY_TOKEN="replace-with-a-strong-random-token" npm run gateway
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

For a pinned X Layer Anvil fork or mainnet vault, set `CEILING_GATEWAY_MODE=chain` and mount `CEILING_CONFIG=/path/to/deployment.json`. Use the separate SDK/CLI for any explicitly confirmed mainnet broadcast. [Gateway guide](../../api/gateway/README.md)

---

## Step 2. Configure a compatible client

Choose **Option A (Recommended: Remote MCP)** or **Option B (OpenAPI 3.1 Actions)**.

### Option A: Remote Streamable HTTP MCP (`POST /mcp`)

1. Open the remote MCP configuration in your client, if available.
2. Add a Streamable HTTP server.
3. Configure:
   - **Name**: `Ceiling Vault`
   - **Server URL**: `https://gateway-production-26d85310.up.railway.app/mcp` (or your own self-hosted gateway URL)
   - **Authentication**: Choose **OAuth** (automatic OAuth 2.1 + PKCE + DCR), **No Authentication** with your self-service URL (`https://gateway-production-26d85310.up.railway.app/mcp?token=<ceil_v1_...>`), or **Bearer Token** with a personal key minted at `https://ceiling-cover.vercel.app/#/app/connect` (or your own self-hosted `CEILING_GATEWAY_TOKEN`).
4. Save and verify that all 6 tools appear:
   - `ceiling_status`
   - `ceiling_certificate`
   - `ceiling_simulate_pay`
   - `ceiling_pay`
   - `ceiling_quote_cover`
   - `ceiling_list_payments`

### Option B: OpenAPI 3.1 Custom Actions (`GET /openapi.json`)

1. In a client with OpenAPI Actions, import the schema from a URL.
2. Enter `https://gateway-production-26d85310.up.railway.app/openapi.json` (or your own self-hosted gateway URL).
3. Set **Authentication** to **API Key -> Bearer** and paste `CEILING_GATEWAY_TOKEN`.
4. (For OpenAI / xAI API agents using direct function calling, import [`tools.openai.json`](./tools.openai.json).)

---

## Step 3: Paste Standing Instructions (60 seconds)

Copy the full guardrail template from [`DOT_INSTRUCTIONS.md`](./DOT_INSTRUCTIONS.md) into your Dot's **Instructions** box.

### Quick Verification Prompt for Your Dot

Send this message to your Dot to confirm the integration end-to-end:

> Check my Ceiling vault status and certificate, tell me my proven daily and new-payee spending ceilings, and dry-run a $1.00 payment to `0xA110000000000000000000000000000000000001` with memo `"health-check"`. Do not broadcast yet.

The client should call `ceiling_status`, `ceiling_certificate`, and `ceiling_simulate_pay`, report the mode (`sandbox` or `chain`) and proof result, and report the outcome the gateway returns. A dry run moves zero USDT0.
