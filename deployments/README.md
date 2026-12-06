# Deployments

This directory holds Ceiling deployment records. No record is committed yet. These files do not deploy contracts, broadcast transactions, or tape out chips.

A record is a JSON document that validates against [deployment.schema.json](deployment.schema.json). The schema is a placeholder for the fields a record needs: X Layer chain ID 196, the token and processor, the contract addresses, and the optional circuit IDs and role addresses filled in after a fork or testnet rehearsal. Do not store private keys, mnemonics, or signed transactions here.

`node app/build.mjs <record> <output.html>` reads `chainId`, `token`, `processor`, `factory`, `registry`, `cover`, `claims`, and `pool`. Set `fork` to `true` on an Anvil rehearsal record. `readRpc`, when present, must be a public HTTPS URL or a loopback HTTP URL.

The plan names the mainnet file `xlayer-mainnet.json`. Add that file only after a deployment exists. When it is added, `notices` is `{circuitId, container, endpoint}` for the TapeSend sender. Leave all three null until the site container is reused, which is the default, or until Aditya opens the optional 4-NAND notices chip. Do not invent those values. The dedicated open is an optional 0.08 OKB and is not spent by this repository.
