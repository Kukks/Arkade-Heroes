import { sha256 } from "@noble/hashes/sha2.js";

export const practiceSeed = (i: number) => sha256(Uint8Array.of(i, i >> 8, i >> 16, i >> 24));

/** The share of `n` local fights `once` wins, over fixed seeds, so the same matchup always shows the same chance. */
export function winChance(once: (seed: Uint8Array) => boolean, n = 256): number {
  let won = 0;
  for (let i = 0; i < n; i++) if (once(practiceSeed(i))) won++;
  return won / n;
}
