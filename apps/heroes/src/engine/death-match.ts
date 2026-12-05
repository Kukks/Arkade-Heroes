import { absorb } from "./breed.ts";
import { duelSeed, resolveDuel, type Duelist } from "./duel.ts";
import type { Side } from "./fight.ts";

export const DEATH_MATCH_ROUND_CAP = 20;

/** Out of 256, per locus where the loser's expressed tier is above the winner's hidden one. */
export const ABSORB_CHANCE = 64;

/** The Duel's band and fight; inside the band the fight's loser dies and the winner absorbs from it. */
export function resolveDeathMatch(challenger: Duelist & { terms: Uint8Array; sessionId: Uint8Array }, acceptor: Duelist, sig: Uint8Array) {
  const duel = resolveDuel(challenger, acceptor, sig, DEATH_MATCH_ROUND_CAP);
  if (!duel.inBand) return { ...duel, dies: undefined, absorbed: undefined };
  const [winner, loser] = duel.winner === 0 ? [challenger, acceptor] : [acceptor, challenger];
  return { ...duel, dies: (1 - duel.winner) as Side, absorbed: absorb(duelSeed(sig, challenger.sessionId), winner.genome, loser.genome, ABSORB_CHANCE) };
}
