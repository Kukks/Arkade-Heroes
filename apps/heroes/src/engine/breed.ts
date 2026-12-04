import { sha256 } from "@noble/hashes/sha2.js";
import { concatBytes } from "@noble/hashes/utils.js";
import { COMMON, GENOME_BYTES, LOCI, Locus, expressed, hidden, tierOf, variantOf } from "./genome.ts";

export const K = {
  COMMON, TOP: 255, LEGENDARY: 208, LEGENDARY_WIDTH: 48,
  MUT_BASE: 1, MUT_PER_GEN: 2, MUT_CAP: 23, KIN_MUL: 2,
  AWAKEN_FROM: 5, PRIMAL_FROM: 11,
  PRIMAL_BELOW: 1, AWAKEN_BELOW: 48, ASCEND_BELOW: 160,
  VITALITY: Locus.VITALITY,
  BREEDS_BASE: 3, BREEDS_HIGH_VARIANT: 26, BREEDS_GEN_DIV: 3, BREEDS_MIN: 1, BREEDS_MAX: 8,
  COOL_UNIT: 3600, COOL_BASE: 6, COOL_PER_GEN: 2, COOL_PER_TIER: 2, COOL_MIN: 2, COOL_MAX: 48,
  MAX_GENERATION: 65535,
} as const;

export type MutationKind = "none" | "primal" | "awakening" | "ascension" | "drift";
export type BreedEvent = {
  sireHidden: boolean;
  damHidden: boolean;
  flip: boolean;
  tie: boolean;
  kind: MutationKind;
};
export type Pedigree = { serial: bigint; sire: bigint; dam: bigint };

const legendaryTier = tierOf(K.LEGENDARY);
const draw = (seed: Uint8Array, stream: number) => sha256(concatBytes(seed, Uint8Array.of(stream)));
const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi);

export function mix(seed: Uint8Array, sire: Uint8Array, dam: Uint8Array, generation: number, kin: number | boolean) {
  const random = concatBytes(draw(seed, 0), draw(seed, 1));
  const genome = new Uint8Array(GENOME_BYTES);
  const events: BreedEvent[] = [];
  const threshold = Math.min(K.MUT_BASE + K.MUT_PER_GEN * generation, K.MUT_CAP) * (kin ? K.KIN_MUL : 1);
  for (let locus = 0; locus < LOCI; locus++) {
    const offset = 4 * locus;
    const b0 = random[offset]!;
    const b1 = random[offset + 1]!;
    const b2 = random[offset + 2]!;
    const b3 = random[offset + 3]!;
    const sireHidden = (b0 & 3) === 0;
    const damHidden = ((b0 >> 2) & 3) === 0;
    const sireAllele = sireHidden ? hidden(sire, locus) : expressed(sire, locus);
    const damAllele = damHidden ? hidden(dam, locus) : expressed(dam, locus);
    const sireTier = tierOf(sireAllele);
    const damTier = tierOf(damAllele);
    const tie = sireTier === damTier;
    let sireFirst = sireTier < damTier || (tie && b0 >> 7 === 0);
    const flip = ((b0 >> 4) & 7) === 0;
    if (flip) sireFirst = !sireFirst;
    let e = sireFirst ? sireAllele : damAllele;
    let h = sireFirst ? damAllele : sireAllele;
    let kind: MutationKind = "none";
    if (b1 < threshold) {
      if (generation >= K.PRIMAL_FROM && b2 < K.PRIMAL_BELOW) {
        e = K.LEGENDARY + (b3 % K.LEGENDARY_WIDTH);
        kind = "primal";
      } else if (generation >= K.AWAKEN_FROM && b2 < K.AWAKEN_BELOW) {
        h = Math.min(h + K.COMMON, K.TOP);
        kind = "awakening";
      } else if (tie && b2 < K.ASCEND_BELOW) {
        e = Math.min(e + K.COMMON, K.TOP);
        kind = "ascension";
      } else {
        e = tierOf(e) * K.COMMON + (b3 % (tierOf(e) === legendaryTier ? K.LEGENDARY_WIDTH : K.COMMON));
        kind = "drift";
      }
    }
    genome[2 * locus] = e;
    genome[2 * locus + 1] = h;
    events.push({ sireHidden, damHidden, flip, tie, kind });
  }
  if (kin) {
    const vitality = expressed(genome, K.VITALITY);
    genome[2 * K.VITALITY] = vitality >= K.COMMON ? vitality - K.COMMON : Math.floor(vitality / 2);
  }
  return { genome, events };
}

export const breedsOf = (vitality: number, generation: number): number =>
  clamp(
    K.BREEDS_BASE + tierOf(vitality) + (variantOf(vitality) >= K.BREEDS_HIGH_VARIANT ? 1 : 0) - Math.floor(generation / K.BREEDS_GEN_DIV),
    K.BREEDS_MIN,
    K.BREEDS_MAX,
  );

export const cooldownOf = (vitality: number, generation: number): number =>
  K.COOL_UNIT * clamp(K.COOL_BASE + K.COOL_PER_GEN * generation - K.COOL_PER_TIER * tierOf(vitality), K.COOL_MIN, K.COOL_MAX);

export const childGeneration = (a: number, b: number): number => Math.min(Math.max(a, b) + 1, K.MAX_GENERATION);

export function kinOf(a: Pedigree, b: Pedigree): 0 | 1 {
  const parents = (hero: Pedigree) => [hero.sire, hero.dam].filter((parent) => parent !== 0n);
  const aParents = parents(a);
  const bParents = parents(b);
  return a.serial === b.serial || bParents.includes(a.serial) || aParents.includes(b.serial) || aParents.some((parent) => bParents.includes(parent)) ? 1 : 0;
}

export function absorb(seed: Uint8Array, survivor: Uint8Array, dead: Uint8Array, chance: number): Uint8Array {
  const random = draw(seed, 2);
  const genome = Uint8Array.from(survivor);
  for (let locus = 0; locus < LOCI; locus++) {
    const allele = expressed(dead, locus);
    if (tierOf(allele) > tierOf(hidden(survivor, locus)) && random[locus]! < chance) {
      genome[2 * locus + 1] = allele;
    }
  }
  return genome;
}

export function absorbBounded(before: Uint8Array, after: Uint8Array, dead: Uint8Array): boolean {
  for (let locus = 0; locus < LOCI; locus++) {
    if (expressed(after, locus) !== expressed(before, locus)) return false;
    const previous = hidden(before, locus);
    const next = hidden(after, locus);
    const allele = expressed(dead, locus);
    if (next !== previous && !(next === allele && tierOf(allele) > tierOf(previous))) return false;
  }
  return true;
}
