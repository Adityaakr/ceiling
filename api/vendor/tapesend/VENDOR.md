# Vendored TapeSend

Unmodified copies of MIT code from [TapeOutProtocol/TapeKit](https://github.com/TapeOutProtocol/TapeKit) commit `ebf861bced437b99f20b71deb1445340ea018206`.

- `TapeKit/send/module/` is `@tapekit/send` (`send/module` on that commit): keys, payloads, content, and chain reads.
- `TapeKit/kernel/src/` is the subset `send/module/src/chain.js` imports. The relative imports are the originals, so those files are not edited.
- `LICENSE` is the TapeKit MIT license. Crypto in `keys.js`, `payload.js`, `content.js`, and `bytes.js` is not rewritten.

Dependencies, pinned by the module: `@noble/ciphers`, `@noble/curves`, and `@noble/hashes` 2.4.0.
