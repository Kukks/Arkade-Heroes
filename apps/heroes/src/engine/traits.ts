import { COMMON, GENOME_BYTES, LOCI, Locus, elementOf, expressed, tierOf, variantOf } from "./genome.ts";

export interface Graded {
  tier: number; // 0 common .. 4 legendary
  form: number;
}

// What a creature looks like. Read from expressed alleles only: a hidden allele is carried, not shown.
export interface Traits {
  seed: number; // uint32, speckle noise
  element: number;
  might: number;
  vigor: number;
  grace: number;
  wit: number;
  fortune: number;
  headShape: number; // 0 round, 1 wide, 2 tall
  ears: number;
  muzzle: number;
  stance: number;
  hueTwist: number; // -2..2
  affinity: Graded; // form: a second element
  aura: number;
  pattern: Graded; // 0 spots, 1 stripes, 2 circuits
  eyes: Graded; // 0 round, 1 slit, 2 visor
  crest: Graded; // 0 horns, 1 fins, 2 crown
  sigil: Graded;
  temper: number;
}

// The variant sets a build within 0..0.75 and each tier adds 1/16, so first-generation heroes already differ.
const build = (allele: number): number => 0.75 * (variantOf(allele) / (COMMON - 1)) + tierOf(allele) / 16;

const TIER_WEIGHT = [1, 3, 8, 20, 50] as const;

export function traits(genome: Uint8Array): Traits {
  if (genome.length !== GENOME_BYTES) throw new RangeError(`genome must be ${GENOME_BYTES} bytes`);
  const e = (locus: number) => expressed(genome, locus);
  const graded = (locus: number, forms: number): Graded => ({ tier: tierOf(e(locus)), form: variantOf(e(locus)) % forms });

  let seed = 0x811c9dc5;
  for (let i = 0; i < LOCI; i++) seed = Math.imul(seed ^ e(i), 0x01000193) >>> 0;

  const body = variantOf(e(Locus.BODY));
  const palette = variantOf(e(Locus.PALETTE));
  return {
    seed,
    element: elementOf(genome),
    might: build(e(Locus.MIGHT)),
    vigor: build(e(Locus.VIGOR)),
    grace: build(e(Locus.GRACE)),
    wit: build(e(Locus.WIT)),
    fortune: build(e(Locus.FORTUNE)),
    headShape: body % 3,
    ears: Math.floor(body / 3) % 4,
    muzzle: Math.floor(body / 12) % 4,
    stance: tierOf(e(Locus.BODY)),
    hueTwist: (palette % 5) - 2,
    affinity: { tier: tierOf(e(Locus.PALETTE)), form: Math.floor(palette / 5) % 8 },
    aura: tierOf(e(Locus.AURA)),
    pattern: graded(Locus.PATTERN, 3),
    eyes: graded(Locus.EYES, 3),
    crest: graded(Locus.CREST, 3),
    sigil: graded(Locus.ART_1, 3),
    temper: tierOf(e(Locus.TEMPER)),
  };
}

// A card's tier is the highest expressed tier; its score weighs every expressed allele.
export function rarity(genome: Uint8Array): { tier: number; score: number } {
  let tier = 0;
  let score = 0;
  for (let i = 0; i < LOCI; i++) {
    const t = tierOf(expressed(genome, i));
    tier = Math.max(tier, t);
    score += TIER_WEIGHT[t]!;
  }
  return { tier, score };
}
