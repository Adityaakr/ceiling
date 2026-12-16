import type { GatewayMode } from "./types.js";

export function buildOpenApiSpec(options: {
  serverUrl: string;
  mode: GatewayMode;
  authRequired: boolean;
}) {
  const security = options.authRequired ? [{ bearerAuth: [] }] : [];
  return {
    openapi: "3.1.0",
    info: {
      title: "Ceiling Agent HTTP Gateway",
      version: "0.1.0",
      summary: "Tape-out-bounded USDT0 spending vault and parametric cover API for autonomous AI agents",
      description: [
        "Connect an autonomous agent (ChatGPT Dots, OpenAI Custom Actions, Claude, Codex, or OKX Onchain OS) to a Ceiling vault.",
        "Every payment is evaluated by a TapeOut NAND policy chip with mathematically proven spending caps (P1-P7).",
        "Prompts and model arguments cannot raise chip limits or bypass local caps.",
        `Current gateway mode: ${options.mode}.`,
      ].join(" "),
    },
    servers: [
      {
        url: options.serverUrl,
        description: options.mode === "sandbox"
          ? "Ceiling Agent Gateway (Sandbox mode — real compiled NAND chips in memory, $0 spent)"
          : "Ceiling Agent Gateway (Chain mode — X Layer / pinned Anvil fork)",
      },
    ],
    components: {
      securitySchemes: {
        bearerAuth: {
          type: "http",
          scheme: "bearer",
          description:
            "Bearer token (operator CEILING_GATEWAY_TOKEN or a personal self-service read-simulate key minted via POST /v1/keys or https://ceiling-cover.vercel.app/#/app/connect).",
        },
      },
      schemas: {
        ErrorResponse: {
          type: "object",
          required: ["error", "code", "mode"],
          properties: {
            error: { type: "string" },
            code: { type: "string" },
            mode: { type: "string", enum: ["sandbox", "chain"] },
            simulated: { type: "boolean", description: "Set on insufficient_vault_balance: the payment was only simulated." },
            broadcast: { type: "boolean", description: "Set on insufficient_vault_balance: always false, nothing was sent." },
          },
        },
        PolicyLimits: {
          type: "object",
          required: ["capTx", "capTxNew", "capDay", "capDayNew", "holdAbove", "hourStart", "hourEnd"],
          properties: {
            capTx: { type: "integer", description: "Max single payment in USDT cents." },
            capTxNew: { type: "integer", description: "Max single payment to an unapproved new payee in USDT cents." },
            capDay: { type: "integer", description: "Max total daily autonomous spend in USDT cents." },
            capDayNew: { type: "integer", description: "Max daily autonomous spend to unapproved new payees in USDT cents." },
            holdAbove: { type: "integer", description: "Payments above this cent threshold are Held for owner review." },
            hourStart: { type: "integer", minimum: 0, maximum: 24, description: "Active UTC window start hour (inclusive)." },
            hourEnd: { type: "integer", minimum: 0, maximum: 24, description: "Active UTC window end hour (exclusive)." },
          },
        },
        SimulatePayRequest: {
          type: "object",
          required: ["payee", "amountCents"],
          additionalProperties: false,
          properties: {
            payee: {
              type: "string",
              description: "Destination EVM address (0x-prefixed 20-byte address).",
              examples: ["0xA110000000000000000000000000000000000001"],
            },
            amountCents: {
              type: "integer",
              minimum: 1,
              description: "Payment amount in whole USDT cents (100 = $1.00).",
              examples: [100],
            },
            memo: {
              type: "string",
              maxLength: 66,
              description: "Optional UTF-8 memo (at most 31 bytes) or 32-byte 0x hex string.",
              examples: ["api-usage"],
            },
          },
        },
        PayRequest: {
          type: "object",
          required: ["payee", "amountCents"],
          additionalProperties: false,
          properties: {
            payee: {
              type: "string",
              description: "Destination EVM address (0x-prefixed 20-byte address).",
            },
            amountCents: {
              type: "integer",
              minimum: 1,
              description: "Payment amount in whole USDT cents (100 = $1.00). Chip and local caps cannot be overridden.",
            },
            memo: {
              type: "string",
              maxLength: 66,
              description: "Optional UTF-8 memo (at most 31 bytes) or 32-byte 0x hex string.",
            },
            send: {
              type: "boolean",
              description: "In chain mode, defaults to false (dry-run). Set true only when fork/mainnet broadcast guards are enabled.",
            },
            confirm: {
              type: "string",
              description: "Required only for guarded mainnet REST sends; must match dryRunHash from /v1/simulate-pay.",
            },
          },
        },
        QuoteCoverRequest: {
          type: "object",
          required: ["limitCents"],
          additionalProperties: false,
          properties: {
            limitCents: {
              type: "integer",
              minimum: 1,
              description: "Desired 7-day cover limit in whole USDT cents (must be <= 7 * capDay).",
              examples: [600],
            },
          },
        },
        BuyCoverRequest: {
          type: "object",
          required: ["limitCents"],
          additionalProperties: false,
          properties: {
            limitCents: {
              type: "integer",
              minimum: 1,
              description: "Desired 7-day cover limit in whole USDT cents.",
            },
            maxPremiumCents: {
              type: "integer",
              minimum: 0,
              description: "Slippage ceiling in USDT cents enforced on-chain by 4-arg CoverDesk.buy(vault, certId, limit, maxPremium).",
            },
            send: {
              type: "boolean",
              description: "In chain mode, defaults to false (dry-run).",
            },
            confirm: {
              type: "string",
              description: "Required only for guarded mainnet sends; must match dryRunHash.",
            },
          },
        },
        CreateKeyRequest: {
          type: "object",
          additionalProperties: false,
          properties: {
            label: {
              type: "string",
              maxLength: 48,
              description: "Optional human-friendly label for this personal API key (max 48 chars).",
              examples: ["My ChatGPT Dot"],
            },
            vault: {
              type: "string",
              pattern: "^0x[0-9a-fA-F]{40}$",
              description: "Optional 0x-prefixed EVM vault address to record in key metadata (defaults to configured vault).",
              examples: ["0x5EBCF071905ac3b1dCa24Be91bB66a10AFdA8817"],
            },
          },
        },
        RevokeKeyRequest: {
          type: "object",
          additionalProperties: false,
          properties: {
            keyId: {
              type: "string",
              description: "Optional keyId to revoke. Self-service keys omit this (or pass their own keyId); master token passes the target keyId.",
            },
          },
        },
        DemoAttackRequest: {
          type: "object",
          additionalProperties: false,
          properties: {
            reset: {
              type: "boolean",
              default: true,
              description: "Reset the sandbox micro-demo vault to its clean initial state before running the 3-payment prompt-injection sequence.",
            },
          },
        },
      },
    },
    paths: {
      "/health": {
        get: {
          operationId: "ceilingHealth",
          summary: "Check gateway health, operating mode, and vault identity",
          description: "Returns gateway readiness, whether it is running in sandbox or chain mode, chainId, and vault address.",
          responses: {
            "200": {
              description: "Gateway health summary",
              content: { "application/json": { schema: { type: "object" } } },
            },
          },
        },
      },
      "/v1/keys": {
        post: {
          operationId: "ceilingCreateKey",
          summary: "Mint a personal zero-spend-safe self-service API key (public, no auth)",
          description:
            "Issues a stateless HMAC-SHA256 Bearer API key (`ceil_v1_...`) scoped to `read-simulate`. Works immediately on POST /mcp and /v1/* against live X Layer mainnet reads and TapeOut Chip #3 simulations, while strictly blocking broadcasts and operator fund spend.",
          security: [],
          requestBody: {
            required: false,
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/CreateKeyRequest" },
              },
            },
          },
          responses: {
            "201": {
              description: "Newly minted self-service API key",
              content: { "application/json": { schema: { type: "object" } } },
            },
            "400": {
              description: "Invalid label or vault address",
              content: { "application/json": { schema: { $ref: "#/components/schemas/ErrorResponse" } } },
            },
            "429": {
              description: "Per-IP hourly key issuance rate limit exceeded",
              content: { "application/json": { schema: { $ref: "#/components/schemas/ErrorResponse" } } },
            },
          },
        },
      },
      "/v1/keys/me": {
        get: {
          operationId: "ceilingKeyMe",
          summary: "Inspect the currently authenticated Bearer API key metadata and scope",
          description: "Returns keyId, label, scope (`read-simulate` or `master`), master boolean, vault, and creation timestamp for the caller's Bearer token.",
          security,
          responses: {
            "200": {
              description: "Authenticated key metadata",
              content: { "application/json": { schema: { type: "object" } } },
            },
            "401": {
              description: "Missing, invalid, or revoked Bearer token",
              content: { "application/json": { schema: { $ref: "#/components/schemas/ErrorResponse" } } },
            },
          },
        },
      },
      "/v1/keys/revoke": {
        post: {
          operationId: "ceilingRevokeKey",
          summary: "Revoke a self-service API key immediately",
          description: "Revokes the caller's own self-service key (or the specified `keyId` when authenticated with the operator master token). Subsequent requests with that key return HTTP 401.",
          security,
          requestBody: {
            required: false,
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/RevokeKeyRequest" },
              },
            },
          },
          responses: {
            "200": {
              description: "Key revoked",
              content: { "application/json": { schema: { type: "object" } } },
            },
            "400": {
              description: "Invalid keyId",
              content: { "application/json": { schema: { $ref: "#/components/schemas/ErrorResponse" } } },
            },
            "401": {
              description: "Missing, invalid, or already revoked Bearer token",
              content: { "application/json": { schema: { $ref: "#/components/schemas/ErrorResponse" } } },
            },
            "403": {
              description: "Self-service keys cannot revoke another keyId",
              content: { "application/json": { schema: { $ref: "#/components/schemas/ErrorResponse" } } },
            },
          },
        },
      },
      "/v1/status": {
        get: {
          operationId: "ceilingStatus",
          summary: "Inspect vault balance, daily spend vs caps, active cover, pool solvency, and pending holds",
          description: "Call this before spending to check the vault's proven spending ceiling, remaining daily budget for allowlisted vs new payees, active cover policy remaining capacity, CoverPool solvency, and any Held payments awaiting owner review.",
          security,
          responses: {
            "200": {
              description: "Current vault status",
              content: { "application/json": { schema: { type: "object" } } },
            },
            "401": {
              description: "Missing or invalid Bearer token",
              content: { "application/json": { schema: { $ref: "#/components/schemas/ErrorResponse" } } },
            },
          },
        },
      },
      "/v1/payments": {
        get: {
          operationId: "ceilingListPayments",
          summary: "List recent vault payments and statuses",
          description: "Returns payment history including Paid, Held, Refused, Flagged, and Settled records.",
          security,
          parameters: [
            {
              name: "limit",
              in: "query",
              required: false,
              description: "Maximum number of most recent payments to return.",
              schema: { type: "integer", minimum: 1, maximum: 500 },
            },
          ],
          responses: {
            "200": {
              description: "Vault payment history",
              content: { "application/json": { schema: { type: "object" } } },
            },
            "401": {
              description: "Missing or invalid Bearer token",
              content: { "application/json": { schema: { $ref: "#/components/schemas/ErrorResponse" } } },
            },
          },
        },
      },
      "/v1/certificate": {
        get: {
          operationId: "ceilingCertificate",
          summary: "Read the vault's policy chip certificate and P1-P7 proof summary",
          description: "Returns the chip's exact spending caps, NAND gate count, netlist hash, risk flags, and formal P1-P7 proof verification summary. Call this to verify a vault's proven spending ceiling before interacting or paying.",
          security,
          parameters: [
            {
              name: "certId",
              in: "query",
              required: false,
              description: "Optional 32-byte certificate id (0x...). Defaults to the configured vault certificate.",
              schema: { type: "string" },
            },
          ],
          responses: {
            "200": {
              description: "Certificate details and proof summary",
              content: { "application/json": { schema: { type: "object" } } },
            },
            "401": {
              description: "Missing or invalid Bearer token",
              content: { "application/json": { schema: { $ref: "#/components/schemas/ErrorResponse" } } },
            },
          },
        },
      },
      "/v1/simulate-pay": {
        post: {
          operationId: "ceilingSimulatePay",
          summary: "Dry-run a payment through the policy chip without moving USDT0",
          description: "Evaluates the TapeOut NAND policy chip for { payee, amountCents, memo } and returns Paid, Held, or Refused along with the exact chip reason, packed 54-bit inputs, and dryRunHash. Never mutates state or moves funds.",
          security,
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/SimulatePayRequest" },
              },
            },
          },
          responses: {
            "200": {
              description: "Dry-run chip evaluation",
              content: { "application/json": { schema: { type: "object" } } },
            },
            "400": {
              description: "Invalid payment input",
              content: { "application/json": { schema: { $ref: "#/components/schemas/ErrorResponse" } } },
            },
            "401": {
              description: "Missing or invalid Bearer token",
              content: { "application/json": { schema: { $ref: "#/components/schemas/ErrorResponse" } } },
            },
          },
        },
      },
      "/v1/pay": {
        post: {
          operationId: "ceilingPay",
          summary: "Execute a chip-gated payment from the Ceiling vault",
          description: "Submits a payment through the vault's TapeOut policy chip. Amounts above holdAbove are Held for owner review; amounts over capTx/capDay/capTxNew/capDayNew are Refused with 0 USDT0 moved. Enforces optional gateway localLimitCents and never allows the model to override chip limits.",
          security,
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/PayRequest" },
              },
            },
          },
          responses: {
            "200": {
              description: "Payment outcome and transaction details",
              content: { "application/json": { schema: { type: "object" } } },
            },
            "400": {
              description: "Invalid request or insufficient balance",
              content: { "application/json": { schema: { $ref: "#/components/schemas/ErrorResponse" } } },
            },
            "401": {
              description: "Missing or invalid Bearer token",
              content: { "application/json": { schema: { $ref: "#/components/schemas/ErrorResponse" } } },
            },
            "403": {
              description: "Blocked by localLimitCents or broadcast guard",
              content: { "application/json": { schema: { $ref: "#/components/schemas/ErrorResponse" } } },
            },
          },
        },
      },
      "/v1/quote-cover": {
        post: {
          operationId: "ceilingQuoteCover",
          summary: "Quote weekly parametric cover premium from the pricing chip",
          description: "Evaluates the 370-NAND pricing chip for a 7-day cover limit in whole USDT cents and returns the exact weekly USDT0 premium.",
          security,
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/QuoteCoverRequest" },
              },
            },
          },
          responses: {
            "200": {
              description: "Weekly cover quote",
              content: { "application/json": { schema: { type: "object" } } },
            },
            "400": {
              description: "Invalid cover limit",
              content: { "application/json": { schema: { $ref: "#/components/schemas/ErrorResponse" } } },
            },
            "401": {
              description: "Missing or invalid Bearer token",
              content: { "application/json": { schema: { $ref: "#/components/schemas/ErrorResponse" } } },
            },
          },
        },
      },
      "/v1/buy-cover": {
        post: {
          operationId: "ceilingBuyCover",
          summary: "Simulate or purchase 7-day parametric cover with maxPremium protection",
          description: "Quotes and optionally buys weekly cover using the hardened 4-arg CoverDesk.buy(vault, certId, limit, maxPremium) call in chain mode (dry-run by default) or updates the sandbox cover pool in sandbox mode.",
          security,
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/BuyCoverRequest" },
              },
            },
          },
          responses: {
            "200": {
              description: "Cover purchase or dry-run result",
              content: { "application/json": { schema: { type: "object" } } },
            },
            "400": {
              description: "Invalid request or premium exceeds maxPremiumCents",
              content: { "application/json": { schema: { $ref: "#/components/schemas/ErrorResponse" } } },
            },
            "401": {
              description: "Missing or invalid Bearer token",
              content: { "application/json": { schema: { $ref: "#/components/schemas/ErrorResponse" } } },
            },
            "403": {
              description: "Blocked by broadcast guard",
              content: { "application/json": { schema: { $ref: "#/components/schemas/ErrorResponse" } } },
            },
          },
        },
      },
      "/v1/demo/attack": {
        post: {
          operationId: "ceilingDemoAttack",
          summary: "Run the staged 3-payment prompt-injection demo (sandbox mode only)",
          description: "Runs the full micro-demo prompt-injection sequence in memory against the real compiled NAND chips: $5,000 Held -> $2.20 Refused -> $2.00 Paid -> 2-of-2 Scam Flag -> Trigger A $1.00 Claim Settled. Available only when CEILING_GATEWAY_MODE=sandbox.",
          security,
          requestBody: {
            required: false,
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/DemoAttackRequest" },
              },
            },
          },
          responses: {
            "200": {
              description: "Full structured attack and claim settlement transcript",
              content: { "application/json": { schema: { type: "object" } } },
            },
            "400": {
              description: "Unavailable in chain mode",
              content: { "application/json": { schema: { $ref: "#/components/schemas/ErrorResponse" } } },
            },
            "401": {
              description: "Missing or invalid Bearer token",
              content: { "application/json": { schema: { $ref: "#/components/schemas/ErrorResponse" } } },
            },
          },
        },
      },
    },
  };
}
