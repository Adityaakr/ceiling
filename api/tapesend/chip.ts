import {keccak256} from "ethers";
import {simulator, type Chip} from "../../chips/index.js";

/**
 * Optional notices chip: a 2-input XOR made of four NAND records.
 * Tape-out and the 0.08 OKB open are not done here. The default sender is the site container.
 */
export function noticesChip(): Chip {
  const record = (a: number, b: number) => [0, a >>> 16, a >>> 8, a, b >>> 16, b >>> 8, b];
  return {
    nIn: 2,
    nOut: 1,
    netlist: Uint8Array.from([
      ...record(2, 3),
      ...record(2, 4),
      ...record(3, 4),
      ...record(5, 6),
    ]),
  };
}

export function noticesChipHash() {
  return keccak256(noticesChip().netlist);
}

export function noticesXor(left: number, right: number) {
  const chip = noticesChip();
  const input = Uint8Array.of((left & 1) | ((right & 1) << 1));
  return simulator(chip)(input)[0] & 1;
}
