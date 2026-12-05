import { concatBytes } from "@noble/hashes/utils.js";
import { K, absorbBounded, breedsOf, cooldownOf, mix } from "../src/engine/breed.ts";
import { ABSORB_CHANCE, resolveDeathMatch } from "../src/engine/death-match.ts";
import { rating } from "../src/engine/duel.ts";
import { block } from "../src/engine/fight.ts";
import { LOCI, Locus, expressed, gen0Genome, hidden, tierOf } from "../src/engine/genome.ts";
import { duelTerms } from "../src/world/duel.ts";
import { sessionId } from "../src/world/kernel.ts";
import { meanInterval, parseMeasurementArgs, rate, seededBytes } from "./measurement.ts";

const loci = Array.from({ length: LOCI }, (_, i) => i);
const expressedScore = [1, 3, 8, 20, 50];
const hiddenScore = [0, 1, 3, 8, 20];
const score = (genome: Uint8Array) => loci.reduce((sum, i) =>
  sum + expressedScore[tierOf(expressed(genome, i))]! + hiddenScore[tierOf(hidden(genome, i))]!, 0);
const kinds = ["drift", "ascension", "awakening", "primal"] as const;

function drawIndex(draws: DataView, offset: number, size: number): number {
  return Math.floor(draws.getUint32(offset, true) * size / 0x1_0000_0000);
}

function lineage(initial: Uint8Array[], generations: number, selective: boolean, random: () => Uint8Array): Uint8Array[] {
  const size = initial.length;
  let population = initial;
  const share = (count: number) => rate(count, size);
  for (let generation = 1; generation <= generations; generation++) {
    const pool = selective
      ? [...population].sort((a, b) => score(b) - score(a)).slice(0, Math.max(2, Math.floor(size / 4)))
      : population;
    const mutations = { drift: 0, ascension: 0, awakening: 0, primal: 0 };
    const childrenWithMutation = { ...mutations };
    population = Array.from({ length: size }, () => {
      const draws = new DataView(random().buffer);
      const sire = pool[drawIndex(draws, 0, pool.length)]!;
      const dam = pool[drawIndex(draws, 4, pool.length)]!;
      const child = mix(random(), sire, dam, generation, 0);
      const observed = new Set<(typeof kinds)[number]>();
      for (const event of child.events) {
        if (event.kind === "none") continue;
        mutations[event.kind]++;
        observed.add(event.kind);
      }
      for (const kind of observed) childrenWithMutation[kind]++;
      return child.genome;
    });
    const shares = [1, 2, 3, 4].map((tier) =>
      share(population.filter((genome) => loci.some((i) => tierOf(expressed(genome, i)) >= tier)).length));
    const rarerHidden = share(population.filter((genome) =>
      loci.some((i) => tierOf(hidden(genome, i)) > tierOf(expressed(genome, i)))).length);
    const breeds = population.map((genome) => breedsOf(expressed(genome, Locus.VITALITY), generation));
    const breedMean = meanInterval(breeds.reduce((sum, n) => sum + n, 0), breeds.reduce((sum, n) => sum + n * n, 0), size);
    const hours = cooldownOf(0, generation) / K.COOL_UNIT;
    const mutationRates = kinds.map((kind) => `${kind} ${mutations[kind]} events; ${share(childrenWithMutation[kind])} of children`);
    console.log([generation, ...shares, rarerHidden, breedMean, `${hours}h`, mutationRates.join(", ")].join(" | "));
  }
  return population;
}

function deathMatches(label: string, pool: Uint8Array[], random: () => Uint8Array): void {
  const size = pool.length;
  const terms = duelTerms(0, 0xffff_ffff);
  let eligibleMatches = 0;
  let absorbedMatches = 0;
  let eligibleLoci = 0;
  let copiedLoci = 0;
  let copiedLociSquared = 0;
  let tierGain = 0;
  let tierGainSquared = 0;
  let ratingChanges = 0;
  for (let i = 0; i < size; i++) {
    const draws = new DataView(random().buffer);
    const first = drawIndex(draws, 0, size);
    const offset = size > 1 ? 1 + drawIndex(draws, 4, size - 1) : 0;
    const second = (first + offset) % size;
    const contenders = [pool[first]!, pool[second]!] as const;
    const result = resolveDeathMatch(
      { genome: contenders[0], xp: 0, terms, sessionId: sessionId(BigInt(first + 1), BigInt(i + 1)) },
      { genome: contenders[1], xp: 0 },
      concatBytes(random(), random()),
    );
    const after = result.absorbed;
    const before = contenders[result.winner];
    const dead = contenders[1 - result.winner]!;
    if (!after || !absorbBounded(before, after, dead)) throw new Error(`${label}: invalid absorb at match ${i + 1}`);

    let eligible = 0;
    let copied = 0;
    for (const locus of loci) {
      const previousTier = tierOf(hidden(before, locus));
      if (tierOf(expressed(dead, locus)) > previousTier) eligible++;
      if (hidden(after, locus) === hidden(before, locus)) continue;
      copied++;
      const gain = tierOf(hidden(after, locus)) - previousTier;
      tierGain += gain;
      tierGainSquared += gain * gain;
    }
    eligibleMatches += Number(eligible > 0);
    absorbedMatches += Number(copied > 0);
    eligibleLoci += eligible;
    copiedLoci += copied;
    copiedLociSquared += copied * copied;
    const originalBlock = result.winner === 0 ? result.a : result.b;
    ratingChanges += Number(rating(originalBlock) !== rating(block(after, 0)));
  }
  console.log([label,
    `${eligibleMatches}/${size} ${rate(eligibleMatches, size)}`,
    `${absorbedMatches}/${size} ${rate(absorbedMatches, size)}`,
    `${copiedLoci}/${eligibleLoci} ${rate(copiedLoci, eligibleLoci)}`,
    meanInterval(copiedLoci, copiedLociSquared, size),
    copiedLoci > 0 ? meanInterval(tierGain, tierGainSquared, copiedLoci) : "n/a",
    `${ratingChanges}/${size} ${rate(ratingChanges, size)}`,
    `${size}/${size} ${rate(size, size)}`,
  ].join(" | "));
}

const { size, second: generations, seed } = parseMeasurementArgs(process.argv.slice(2), [4_000, 16], 0);
const initialRandom = seededBytes(`${seed}:initial`);
const initial = Array.from({ length: size }, () => gen0Genome(initialRandom()));
const cohorts = [{ label: "gen-0", population: initial }];
console.log(`Lineage | seed ${JSON.stringify(seed)} | 95% Wilson intervals for rates; approximate 95% intervals for means`);
for (const selective of [false, true]) {
  const mode = selective ? "selective mating" : "random mating";
  console.log(`\n${mode}${selective ? " (top quarter by rarity breeds)" : ""}: n=${size} children per generation`);
  console.log("gen | share with an expressed allele of tier >=1 | >=2 | >=3 | >=4 | carries a rarer hidden | mean breeds | tier-0 cooldown | mutations");
  const population = lineage(initial, generations, selective, seededBytes(`${seed}:${mode}`));
  if (generations > 0) cohorts.push({ label: `${mode}, gen-${generations}`, population });
}

console.log(`\nDeath match absorb | n=${size} fights per cohort | level 0, no gear, all pairs in band`);
console.log(`Draws use each simulated population. Each eligible locus has a fixed ${ABSORB_CHANCE}/256 chance to copy into the hidden allele.`);
console.log("cohort | fights with eligible loci | fights with copies | eligible loci copied | mean copies per fight | mean tier gain per copy | rating changed | absorbBounded");
for (const { label, population } of cohorts) deathMatches(label, population, seededBytes(`${seed}:death:${label}`));
