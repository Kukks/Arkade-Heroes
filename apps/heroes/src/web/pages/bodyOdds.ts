import { K } from "../../engine/breed.ts";
import { Locus, expressed, hidden, tierOf } from "../../engine/genome.ts";
import { FRAMES, frameForAllele } from "../render/foundry/appearance.ts";

const BYTE = 256;
const legendary = tierOf(K.LEGENDARY);

// Each draw of the last byte is equally likely, including repeats after modulo and frame wrapping.
const rerolls = Array.from({ length: legendary + 1 }, (_, tier) => {
  const counts = FRAMES.map(() => 0);
  const width = tier === legendary ? K.LEGENDARY_WIDTH : K.COMMON;
  for (let b3 = 0; b3 < BYTE; b3++) counts[frameForAllele(tier * K.COMMON + b3 % width)]!++;
  return counts;
});

export function bodyOdds(sire: Uint8Array, dam: Uint8Array, generation: number, kin: boolean): number[] {
  const mutation = Math.min(K.MUT_BASE + K.MUT_PER_GEN * generation, K.MUT_CAP) * (kin ? K.KIN_MUL : 1);
  const primal = generation >= K.PRIMAL_FROM ? K.PRIMAL_BELOW : 0;
  const awaken = generation >= K.AWAKEN_FROM ? K.AWAKEN_BELOW : 0;
  // Awakening changes only the hidden gene. Count the (b1, b2) pairs that keep the visible allele.
  const unchanged = (BYTE - mutation) * BYTE + mutation * (awaken - primal);
  const counts = FRAMES.map(() => 0);
  const redraw = rerolls.map(() => 0);
  redraw[legendary] = BYTE * mutation * primal;
  for (let b0 = 0; b0 < BYTE; b0++) {
    const a = (b0 & 3) === 0 ? hidden(sire, Locus.BODY) : expressed(sire, Locus.BODY);
    const b = ((b0 >> 2) & 3) === 0 ? hidden(dam, Locus.BODY) : expressed(dam, Locus.BODY);
    const tie = tierOf(a) === tierOf(b);
    const first = tie ? b0 < 128 : tierOf(a) < tierOf(b);
    const flip = ((b0 >> 4) & 7) === 0;
    const allele = first !== flip ? a : b;
    const ascend = tie ? K.ASCEND_BELOW - awaken : 0;
    counts[frameForAllele(allele)]! += unchanged * BYTE;
    counts[frameForAllele(Math.min(K.TOP, allele + K.COMMON))]! += mutation * ascend * BYTE;
    redraw[tierOf(allele)]! += mutation * (BYTE - awaken - ascend);
  }
  for (const [tier, weight] of redraw.entries()) {
    if (weight) rerolls[tier]!.forEach((n, frame) => { counts[frame]! += n * weight; });
  }
  return counts.map(count => count / BYTE ** 4);
}

export function oddsLabel(probability: number): string {
  if (probability > 0 && probability < 0.001) return "<0.1%";
  if (probability < 1 && probability > 0.999) return ">99.9%";
  return `${Number((100 * probability).toFixed(1))}%`;
}
