import { randomBytes } from "node:crypto";
import { sha256 } from "@noble/hashes/sha2.js";
import { K, breedsOf, cooldownOf, mix } from "../src/engine/breed.ts";
import { GENOME_BYTES, LOCI, Locus, expressed, gen0Genome, hidden, tierOf } from "../src/engine/genome.ts";

const loci = Array.from({ length: LOCI }, (_, i) => i);
const expressedScore = [1, 3, 8, 20, 50];
const hiddenScore = [0, 1, 3, 8, 20];
const score = (genome: Uint8Array) => loci.reduce((sum, i) =>
  sum + expressedScore[tierOf(expressed(genome, i))]! + hiddenScore[tierOf(hidden(genome, i))]!, 0);
const seed = () => sha256(randomBytes(GENOME_BYTES));

function lineage(size: number, generations: number, selective: boolean): void {
  let population = Array.from({ length: size }, () => gen0Genome(seed()));
  const percent = (count: number) => ((100 * count) / size).toFixed(1).padStart(5);
  for (let generation = 1; generation <= generations; generation++) {
    const pool = selective
      ? [...population].sort((a, b) => score(b) - score(a)).slice(0, Math.max(2, size >> 2))
      : population;
    const parent = () => pool[Math.floor(Math.random() * pool.length)]!;
    const kinds = { drift: 0, ascension: 0, awakening: 0, primal: 0 };
    population = Array.from({ length: size }, () => {
      const sire = parent(), dam = parent();
      const child = mix(seed(), sire, dam, generation, 0);
      for (const event of child.events) if (event.kind !== "none") kinds[event.kind]++;
      return child.genome;
    });
    const shares = [1, 2, 3, 4].map((tier) =>
      percent(population.filter((genome) => loci.some((i) => tierOf(expressed(genome, i)) >= tier)).length));
    const rarerHidden = percent(population.filter((genome) =>
      loci.some((i) => tierOf(hidden(genome, i)) > tierOf(expressed(genome, i)))).length);
    const breeds = population.reduce((sum, genome) => sum + breedsOf(expressed(genome, Locus.VITALITY), generation), 0) / size;
    const hours = String(cooldownOf(0, generation) / K.COOL_UNIT).padStart(2);
    console.log(`${String(generation).padStart(3)} | ${shares.join(" ")} | ${rarerHidden} | ${breeds.toFixed(2)} | ${hours}h | ${JSON.stringify(kinds)}`);
  }
}

const size = Number(process.argv[2] ?? 4000);
const generations = Number(process.argv[3] ?? 16);
for (const selective of [false, true]) {
  console.log(`\n${selective ? "selective mating (top quarter by rarity breeds)" : "random mating"}: ${size} children per generation`);
  console.log("gen | share with an expressed allele of tier >=1 >=2 >=3 >=4 | carries a rarer hidden | breeds | cooldown | mutations");
  lineage(size, generations, selective);
}
