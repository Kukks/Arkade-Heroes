import { sha256 } from "@noble/hashes/sha2.js";
import { concatBytes } from "@noble/hashes/utils.js";
import { EVMNET, type ChainInfo } from "@arkade/beacon";
import { block, critOf, dodgeOf, fight, levelOf, ringPct, type FighterBlock, type Side } from "./fight.ts";

export const DUEL_LEAD = 42;
export const FIRST_DUEL_ROUND_CAP = 20;
export { MAX_REPLAY_ROUNDS } from "./fight.ts";

export const rating = (b: FighterBlock): number => b.hp + b.atk + b.mag + b.def + b.init + b.grace + b.fortune;

/** The first beacon round due at or after `start + DUEL_LEAD`. */
export const duelRound = (start: number | bigint, chain: ChainInfo = EVMNET): number =>
  Math.floor((Number(start) + DUEL_LEAD - chain.genesis + chain.period - 1) / chain.period) + 1;

export const duelSeed = (sig: Uint8Array, sessionId: Uint8Array): Uint8Array => sha256(concatBytes(sig, sessionId));

/** `Fight.matchup`: each side's crit, its target's dodge and its ring percentage. */
export const matchup = (a: FighterBlock, b: FighterBlock): Uint8Array =>
  Uint8Array.of(critOf(a, b), dodgeOf(b, a), ringPct(a, b), critOf(b, a), dodgeOf(a, b), ringPct(b, a));

export interface Band {
  readonly low: number;
  readonly high: number;
}

/** The challenger's terms read as a rating band: low(4) high(4), little-endian, its item(1) and 23 zero bytes; this refuses a declared item, which the world layer's `bandOfTerms` clears first. */
export function bandOf(terms: Uint8Array): Band {
  if (terms.length !== 32) throw new RangeError("terms must be 32 bytes");
  const view = new DataView(terms.buffer, terms.byteOffset, 8);
  const band = { low: view.getUint32(0, true), high: view.getUint32(4, true) };
  if (band.low > band.high || terms.subarray(8).some((b) => b !== 0)) throw new RangeError("band well-formed");
  return band;
}

export interface Duelist {
  readonly genome: Uint8Array;
  readonly xp: number | bigint;
}

/** What the Duel decides for this pair and beacon signature; side 0 is the challenger. */
export function resolveDuel(challenger: Duelist & { terms: Uint8Array; sessionId: Uint8Array }, acceptor: Duelist, sig: Uint8Array, roundCap: number) {
  const a = block(challenger.genome, levelOf(challenger.xp));
  const b = block(acceptor.genome, levelOf(acceptor.xp));
  const band = bandOf(challenger.terms);
  const r = rating(b);
  const inBand = band.low <= r && r <= band.high;
  const result = fight(duelSeed(sig, challenger.sessionId), a, b, roundCap);
  const winner: Side = inBand ? result.winner : 0;
  return { a, b, band, rating: r, inBand, fight: result, winner };
}
