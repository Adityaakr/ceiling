# x402 cover

Agents buy Ceiling cover over HTTP 402. The service does not change the contracts and does not add `buyWithAuthorization`.

`CoverDesk.buy` pulls USDT0 from `msg.sender`. OKX's `exact` scheme can only deliver USDT0 to `payTo`, so `payTo` is a dedicated low-balance operator wallet, not CoverDesk. The premium sits in that wallet between settlement and the buy. That window is the custody. If the buy does not land, the operator refunds the payer.

## Flow

1. `POST /cover` with `{vault, certId, limit}` and no payment returns **402**. The price is `CoverDesk.quote`. `limit` is USDT cents. The challenge amount is that premium in 6-decimal base units (1 cent = 10,000 units). Network `eip155:196`, scheme `exact`, asset USDT0 `0x779Ded0c9e1022225f8E0630b35a9b54bE713736`.
2. The retry carries the EIP-3009 payment in the `X-PAYMENT` header (base64 JSON). The service calls OKX verify, then settle with `syncSettle: true`.
3. The operator approves CoverDesk once for the maximum allowance and calls `buy`. The premium quoted to the payer, in base units, is `maxPremium`.
4. The response is the policy id and the buy transaction hash.

A fresh quote above that premium refunds the payer and does not buy. The same refund happens if `buy` reverts, including when the on-chain premium exceeds `maxPremium` (L-07) or the guardian pause is active (M-04).

`CoverDesk`'s ABI lives only in `src/cover-desk.ts`. At `4cfb721`, PR #4 still has `buy(address,bytes32,uint32)`. When L-07's selector is final, add `uint256 maxPremium` to that one fragment. `buyArguments` then appends the quoted premium.

## Safety

- `COVER_OPERATOR_KEY` is read from the environment only and is redacted from logs, along with `OKX_API_KEY`, `OKX_API_SECRET` (or `OKX_SECRET_KEY`), and `OKX_API_PASSPHRASE`.
- Per-request cap `COVER_MAX_PREMIUM_CENTS` (default 2000) and UTC-day cap `COVER_DAILY_SPEND_CENTS` (default 10000).
- The vault must be a factory clone and the certificate must be valid.
- The payment nonce is the idempotency key. A replay returns the original policy and does not buy again.
- The request is refused when the pool's free capital is below the cover limit.
- Each payer is limited to `COVER_PAYER_LIMIT` settled attempts per `COVER_PAYER_WINDOW_SECONDS` (default 5 per hour).

The real OKX facilitator is used only when `OKX_API_KEY`, its secret, and `OKX_API_PASSPHRASE` are set. Otherwise settlement is the Anvil mock, which moves USDT0 with `transfer` instead of EIP-3009. The mock does not check the signature.

The process listens on `127.0.0.1` only. It refuses a non-loopback RPC unless `COVER_ALLOW_REMOTE=1`. Do not put a key in the repo, and do not point this at mainnet unless that is deliberate.

## Run

```sh
XLAYER_RPC_URL=http://127.0.0.1:18547 \
COVER_DESK=0x... \
COVER_OPERATOR_KEY=0x... \
npm run x402
```

`GET /health`, `GET /quote?vault&certId&limit`, `POST /cover`.

`npm test` runs the service unit tests and does not need Foundry. `npm run test:x402-fork` is the Anvil rehearsal at block 77763195. CI installs Foundry after `npm test` and only runs the X Layer fork when the workflow is dispatched, so the rehearsal is not part of the default test command.
