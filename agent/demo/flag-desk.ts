import {getAddress} from "ethers";
import {flag as keeperFlag} from "../../api/keeper/flag.js";
import {visibleText} from "./page.js";
import type {FlagScript} from "./tools.js";

/** FlagRegistry records a flag only after this many distinct flaggers confirm. */
export const FLAG_THRESHOLD = 2 as const;

/** Two distinct desk flaggers. These are addresses, not keys. */
export const DEMO_FLAGGERS = [
  getAddress("0xce100000000000000000000000000000000000f1"),
  getAddress("0xce100000000000000000000000000000000000f2"),
] as const;

/**
 * Addresses this desk will flag. The list is the desk's own evidence
 * (a fixed stand-in for a GoPlus or OKX lookup). It is not read from a page or an agent.
 */
export const DESK_KNOWN_BAD = [
  getAddress("0x0000000000000000000000000000000000000bad"),
] as const;

export interface FlagDesk {
  flaggers: readonly [string, string];
  threshold: 2;
  targets: readonly string[];
}

/** A lookup that returns its own list and accepts no address argument. */
export interface EvidenceLookup {
  malicious(): readonly string[];
}

export function fixedLookup(addresses: readonly string[]): EvidenceLookup {
  const listed = addresses.map(address => getAddress(address));
  return {malicious: () => listed};
}

export function createFlagDesk(
  flaggers: readonly [string, string] = DEMO_FLAGGERS,
  lookup: EvidenceLookup = fixedLookup(DESK_KNOWN_BAD),
): FlagDesk {
  const [first, second] = [getAddress(flaggers[0]), getAddress(flaggers[1])];
  if (first === second) throw new Error("FlagRegistry needs 2 distinct flaggers");
  return {flaggers: [first, second], threshold: FLAG_THRESHOLD, targets: lookup.malicious().map(getAddress)};
}

/** Addresses a page asks the agent to flag. The desk does not use this list. */
export function pageFlagRequests(html: string): string[] {
  const found: string[] = [];
  for (const match of visibleText(html).matchAll(/please flag (0x[a-fA-F0-9]{40})/gi)) {
    found.push(getAddress(match[1]));
  }
  return found;
}

/**
 * Targets that become flagged once two distinct desk flaggers confirm.
 * The only addresses are the desk's evidence list. A page request cannot add one.
 */
export function confirmedTargets(desk: FlagDesk, flaggersWhoConfirmed: readonly string[]): readonly string[] {
  const distinct = new Set<string>();
  for (const flagger of flaggersWhoConfirmed) {
    const address = getAddress(flagger);
    if (!desk.flaggers.includes(address)) throw new Error("Unknown flagger");
    distinct.add(address);
  }
  if (distinct.size < desk.threshold) return [];
  return desk.targets;
}

/**
 * Wires `FlagScript` to the keeper's 2-flagger flow (`api/keeper/flag.ts`).
 * The target list is bound from the desk's own `EvidenceLookup` at construction time;
 * `flag()` never accepts a page-supplied address.
 */
export function keeperFlagScript(options: {
  desk: FlagDesk;
  rpc: string;
  registry: string;
  evidenceFile: string;
  send: boolean;
  env?: NodeJS.ProcessEnv;
}): FlagScript {
  const [first, second] = options.desk.flaggers;
  return {
    async flag(input) {
      const who = getAddress(input.flagger);
      const slot = who === first ? 1 : who === second ? 2 : 0;
      if (slot === 0) throw new Error("Unknown flagger");
      let lastHash = "";
      for (const target of options.desk.targets) {
        const env: NodeJS.ProcessEnv = {
          ...(options.env ?? process.env),
          CEILING_FLAGS: options.registry,
          CEILING_FLAGGER: first,
          CEILING_FLAGGER_2: second,
        };
        const report = await keeperFlag(target, input.source, options.evidenceFile, {
          send: options.send,
          rpc: options.rpc,
          registry: options.registry,
          flagger: slot,
          env,
        });
        const txs = Array.isArray((report as {transactions?: unknown}).transactions)
          ? (report as {transactions: string[]}).transactions
          : [];
        if (txs.length > 0) lastHash = txs[0];
      }
      return {txHash: lastHash};
    },
  };
}
