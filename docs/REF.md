# REF cell library

Tape out the adder and the comparators once. Each agent's policy chip is then a short netlist of REF records, with its caps wired to the constant signals 0 and 1. Tape-out burns only the top-level NAND gates. The default policy, pricing, and claims chips stay flat. REF is opt-in.

## Record format

Signals follow TAP-02. Index 0 is constant 0, index 1 is constant 1, indices `2 .. 2+nIn-1` are the inputs, and each element appends the signals it produces. The circuit outputs are the last `nOut` signals. Bit packing is least-significant bit first.

| Opcode | Record | Length | Signals |
| --- | --- | --- | --- |
| `0x00` NAND | `a:u24 b:u24` | 7 bytes | 1, `NOT (a AND b)` |
| `0x01` LATCH | `d:u24` | 4 bytes | rejected by this library |
| `0x02` REF | `cpu:20 id:u64 nIns:u8 nOuts:u8 ins:u24 × nIns` | 31 + 3·nIns bytes | `nOuts`, in order |

Multi-byte integers are big-endian. A REF is well-formed when `cpu` is a processor registered in the factory, circuit `(cpu, id)` exists, its `nIn` equals `nIns` and its `nOut` equals `nOuts`, its `nState` is at most 2^24, and every input index refers to an earlier signal. Ceiling's cells are combinational, so a policy built from them keeps `nState = 0`, which the certificate registry requires.

`decode` still accepts only NAND records, which is what the flat chips and their certificates use. `decodeElements` parses NAND and REF and rejects LATCH with `LATCH records are not supported`. Evaluation refuses a REF depth above 16 and a closure above 100,000 gates before it runs.

## Cells

Built with the same `Builder` as the flat chips:

| Cell | Inputs | Outputs | NAND gates |
| --- | --- | --- | --- |
| `adder16` | 32 (two 16-bit words) | 17 (sum, then carry) | 174 |
| `le16` | 32 (two 16-bit words) | 1 (`<=`) | 130 |
| `le5` | 10 (two 5-bit words) | 1 (`<=`) | 42 |

`compilePolicyRef` wires every cap bit to signal 0 or 1 and calls these cells. The demo policy uses 2 `adder16`, 5 `le16`, and 2 `le5`. The 17-bit daily sum is the adder's low 16 bits compared with `le16`, and the carry: a cap fits in 16 bits, so a carry is above the cap. The hour window uses `le5`. The chip's last two signals are still `pay` and `hold`. The demo REF chip has 28 top-level NAND gates and a closure of 1,110 gates.

## Closure and the certificate

`ceiling prove` on an on-chain REF chip reads every referenced netlist and `circuitInfo` at the certificate's block, bounded by the same depth and size limits. v1 accepts cells only on the certificate's own processor. The certificate's `gates` field is the closure gate count. `refClosure` is an array of `{cpu, id, netlistKeccak, nIn, nOut, nState, gateCount}`. `circuitImplementation` and `beaconOwner` are read from the processor's beacon at that block. On X Layer the beacon is `0xf70d1ed4f62CF3780157B0b421b7E2F45bD0991C`, its owner is the zero address, and the implementation is `0x977f217887E085D298Cb3819cDAD5A0ee35F29B2`. The factory is not sealed, so those two fields are part of the certificate even though existing processors are frozen.

The proof flattens the closure into NAND gates and runs the same Z3 encoding as a flat policy, with a 60 second solver timeout. `verify` reads the closure again and fails if any netlist hash differs.

The in-browser prover from CE-12 is not in this tree. The certificate page lists the closure it can see in the top netlist and says to re-check in the CLI.

## Tape-out

```sh
npm run tapeout:cells
npm run tapeout -- --cells --policy-ref params.json
```

Fork sends still require `CEILING_FORK_SEND=1`, a loopback Anvil URL, and a pinned fork. The registry fork test is `forge test --root contracts --match-contract RefPolicyForkTest --fork-url https://rpc.xlayer.tech --fork-block-number 77763195 --ffi`. The runner is idempotent by netlist hash. It records `cells` (processor, adder16, le16, le5, and `policyRef` when one was taped) in `deployments/xlayer-mainnet.json` after a fork send. Mainnet tape-out is disabled. A mainnet invocation prints the plan, including burned NAND per chip, and refuses to send.

## What it costs

On Ceiling's own processor the NAND mint price is 0 and the only fee is 0.01 BEM per mint call (spec), not per NAND. So REF saves almost no money. It reduces burned transistors per agent (about 540 NAND to a few dozen) and shrinks the stored netlist. It increases `pay()` eval gas: estimate for a REF policy = 2 adder16 + 5 le16 + 2 le5 = 1,082 closure gates + ~30 glue + 9 REF calls = about 47k + 2.4k*1,112 + 9*35k = ~3.0M gas vs ~1.3M for today's flat 539-NAND chip. At 0.02 gwei that is ~0.00006 OKB, still negligible. The value is composability, one-time proofs of the cells, and the TAP-02 story. Default chips stay flat; REF is opt-in per policy chip.

Measured `vault.pay` on an Anvil fork of X Layer at block 77,763,195, demo policy, successful payment of 500 cents, call frame including the USDT0 transfer:

| Chip | `vault.pay` gas |
| --- | --- |
| Flat, 539 NAND | 1,466,300 |
| REF, 28 top-level NAND, closure 1,110 | 3,346,907 |

REF does not reduce `pay()` gas. It stays under 4,000,000 gas, so the opt-in path ships. It is not the default.

## Fork notes already established

These were checked on an Anvil fork of X Layer at block 77,763,195 and are not re-derived here. The processor evaluates and tapes out REF. `circuitInfo.gateCount` includes the REF closure. Tape-out burns only top-level gates. A REF to an unregistered processor reverts with `REF: target not a registered CPU`. REF costs extra gas on `eval`; it does not save any. A flat 5-gate chip was about 57,600 gas and an 8-gate closure through 2 REF calls was about 135,400 gas, roughly 35,000 gas per REF on top of about 2,400 per gate.
