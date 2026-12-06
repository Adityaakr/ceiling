# Tape-out service

An owner pays a flat USDT0 fee and receives a policy chip taped out on Ceiling's processor, plus a registered certificate. The owner does not hold BEM. There is no `TapeOutDesk` contract.

Chip limits are USDT cents. The fee and every USDT0 transfer are 6-decimal base units. The default fee is `1000000`, which is $1 (100 cents, and one cent is 10,000 base units).

## Operator trust

The operator wallet tapes the chip out from its own NAND and OKB, then `transferFrom`s the circuit NFT to the owner. `tapeout` burns the caller's transistors and mints the NFT to the caller, so the service cannot tape a chip straight into the owner's wallet. NAND mint price on Ceiling's processor is 0. The service reads `TAPEOUT_FEE` from the processor and refuses a processor whose NAND mint price is not 0. It does not mint transistors during a request. The operator wallet must already hold enough NAND.

Payment is collected before that spend:

- A plain USDT0 transfer of the exact fee to the operator. The transaction hash is the idempotency key.
- An x402 `exact` payment (`eip155:196`, asset USDT0). `api/x402` is not on main, so this build keeps a small payment interface and a fork-only mock settler. The mock checks the authorization fields and moves USDT0 by impersonating the payer. It is refused unless the RPC is a pinned loopback Anvil fork. It does not call OKX and it does not check an EIP-712 signature.

If shape checks, tape-out, the NFT transfer, the proof, or registration fails after a payment has been accepted, the operator refunds the USDT0 fee from its own wallet. A refund depends on that wallet still holding the tokens and on the service being allowed to send. That is the trust the owner takes instead of an escrow contract. A tape-out that already landed still costs the operator the on-chain OKB fee; the refund returns the USDT0, and the job records the circuit id when the NFT moved.

The same payment cannot tape out a second chip. A different netlist or owner with that payment is rejected. Per owner, the service accepts a limited number of payments per UTC day (default 5), including ones that refund. OKB spent on `TAPEOUT_FEE` is capped per UTC day (default 0.05 OKB).

## Certify

After the NFT is transferred, the service reads the taped-out netlist back from the processor and runs the existing prover. It signs `certId` with `CEILING_PROVER_KEY`. The digest is the EIP-191 prefix over the raw 32-byte id from `CertificateRegistry.certificateId`, which is what `register` recovers. `ceiling register` lives on PR #2 and is not on main, so this service submits that same signature itself. The operator sends `register`. The prover key never sends a transaction.

The prover key is hot and must hold no OKB, BEM, or USDT0, and it must not be the operator or the owner. Its worst case is a wrong certificate. `challenge` on the registry can revoke that. Set `register` to false on the request to get the signature and the exact certificate JSON back without a registry transaction. The on-chain `jsonHash` is the Keccak-256 of `certificateJson`, so those bytes have to be submitted unchanged.

`nIn == 54`, `nOut == 2`, and `nState == 0` are checked on the request netlist before any payment is accepted and again on the taped-out chip. Only NAND records are accepted.

Templates are `api-buyer` ($20 a day, $5 to a new payee, hold above $10), `social-tipper` ($10 a day to anyone, hold above $5), and `shopper` ($100 a day, $50 to a new store, no hold under the per-payment cap). A request can pass `limits` over a template, or a hex netlist plus the seven limits. Amounts in `limits` are cents.

## Keys and sends

Keys are read from the environment only. They are not written to the journal, the certificate, or logs. A log line that would have contained one is redacted. The journal path has to be absolute and outside the worktree, and the file mode is `0600`.

Fork sends require `CEILING_FORK_SEND=1` and a pinned loopback Anvil RPC (`http://127.0.0.1` with a fork block). Mainnet sends require all three of `CEILING_MAINNET_SEND=1`, `--send`, and `--confirm` of the dry-run hash returned with the quote. A quote does not send.

```sh
npm run tapeout-serve
npm run tapeout-request -- --request request.json
npm run tapeout-request -- --request request.json --send --confirm 0x...
```

`POST /tapeout` without `send: true` returns `402` and the x402 `accepts` entry. `POST /tapeout` with `send: true` and a payment runs the job. `GET /tapeout/:id` returns it. The id is the job id; a `0x` transaction hash is also accepted for a USDT0 payment.

## Fork check

`npm run test:tapeout-fork` runs the service against an Anvil fork of X Layer at block 77763195. OKB on that fork is set with `anvil_setBalance`. BEM and USDT0 are funded by storage writes. The owner and operator transactions use Anvil's published development keys. No mainnet transaction is sent.
