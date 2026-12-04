import { sha256 } from "@noble/hashes/sha2.js";
import { concatBytes, utf8ToBytes } from "@noble/hashes/utils.js";
import { ARTS, K, PATTERNS, block, fight, monster, type FighterBlock } from "../src/engine/fight.ts";
import { COMMON, ELEMENTS, Locus, expressed, gen0Genome, variantOf } from "../src/engine/genome.ts";

const pairings = Number(process.argv[2] ?? 4000);
const roundsPerFight = Number(process.argv[3] ?? 6);
const seedTag = utf8ToBytes("sim");
const counter = new Uint8Array(4);
const counterView = new DataView(counter.buffer);
let next = 0;
const rnd = () => {
  counterView.setUint32(0, next++, true);
  return sha256(concatBytes(seedTag, counter));
};
const genome = () => gen0Genome(rnd());
const pct = (x: number, n: number) => ((100 * x) / n).toFixed(1).padStart(5);

function duel(match: () => [FighterBlock, FighterBlock]) {
  let win = 0, ko = 0, rounds = 0;
  for (let i = 0; i < pairings; i++) {
    const [x, y] = match();
    const seed = rnd();
    const first = fight(seed, x, y, roundsPerFight);
    const second = fight(seed, y, x, roundsPerFight);
    win += Number(first.winner === 0) + Number(second.winner === 1);
    ko += Number(first.over) + Number(second.over);
    rounds += first.rounds + second.rounds;
  }
  return { win: pct(win, 2 * pairings), ko: pct(ko, 2 * pairings), rounds: (rounds / (2 * pairings)).toFixed(2) };
}

function withAllele(g: Uint8Array, locus: number, allele: number) {
  const result = g.slice();
  result[2 * locus] = allele;
  return result;
}

function show(label: string, result: ReturnType<typeof duel>) {
  console.log(label.padEnd(44), `first-named wins ${result.win}%  KO ${result.ko}%  rounds ${result.rounds}`);
}

console.log(`\n${pairings} pairings x 2 sides, ${roundsPerFight} rounds a fight\n`);
for (const level of [0, 10, 40, K.LEVEL_CAP]) {
  show(`random commons, both level ${level}`, duel(() => [block(genome(), level), block(genome(), level)]));
}
let aWins = 0;
for (let i = 0; i < pairings; i++) {
  const x = block(genome(), 10);
  aWins += Number(fight(rnd(), x, x, roundsPerFight).winner === 0);
}
console.log("identical twins, side A wins".padEnd(44), `${pct(aWins, pairings)}%`);

const aptitudes = ["MIGHT", "VIGOR", "GRACE", "WIT", "FORTUNE"] as const;
console.log("\naptitude: +12 variant points (+3 score) on one aptitude, level 10 twins");
for (const name of aptitudes) {
  show(`  ${name}`, duel(() => {
    const locus = Locus[name];
    const g = withAllele(genome(), locus, 20);
    return [block(withAllele(g, locus, 32), 10), block(g, 10)];
  }));
}
console.log("\ntier: one aptitude uncommon against the same hero with it common, level 10 and 40");
for (const level of [10, 40]) {
  for (const name of aptitudes) {
    show(`  ${name} L${level}`, duel(() => {
      const locus = Locus[name];
      const g = genome();
      const allele = COMMON + variantOf(expressed(g, locus));
      return [block(withAllele(g, locus, allele), level), block(g, level)];
    }));
  }
}

console.log("\nlevel: the same hero some levels ahead");
for (const [low, high] of [[0, 3], [0, 6], [10, 13], [10, 16], [10, 20], [40, 46], [40, 50]] as const) {
  show(`  level ${high} against ${low}`, duel(() => {
    const g = genome();
    return [block(g, high), block(g, low)];
  }));
}
console.log("\nelement ring: twins, one strong against the other");
for (const tier of [0, 2, 4]) {
  show(`  ring, element tier ${tier}`, duel(() => {
    const g = genome();
    return [block(withAllele(g, Locus.ELEMENT, tier * COMMON), 10), block(withAllele(g, Locus.ELEMENT, 1), 10)];
  }));
}
console.log("\ntemper: pattern against pattern 0, same hero otherwise");
for (let p = 1; p < PATTERNS.length; p++) {
  show(`  pattern ${p} ${PATTERNS[p]!.join("")}`, duel(() => {
    const g = genome();
    return [block(withAllele(g, Locus.TEMPER, p), 10), block(withAllele(g, Locus.TEMPER, 0), 10)];
  }));
}
console.log("\narts: art I swapped against Cleave (physical) or Bolt (magic), same hero otherwise");
for (const [i, [name]] of ARTS.entries()) {
  show(`  ${name}`, duel(() => {
    const g = genome();
    return [block(withAllele(g, Locus.ART_1, i), 10), block(withAllele(g, Locus.ART_1, i < 8 ? 0 : 8), 10)];
  }));
}

console.log("\nwilds: a random common hero's win rate by its level (rows) and depth (columns), neutral element");
const depths = [0, 1, 2, 3, 4, 6, 8, 12, 16];
console.log("  level".padEnd(10), depths.map((d) => `d${d}`.padStart(6)).join(""));
for (const level of [0, 3, 6, 12, 20, 35, 60, K.LEVEL_CAP]) {
  const row = depths.map((depth) => {
    let wins = 0;
    for (let i = 0; i < pairings; i++) {
      const hero = block(genome(), level);
      const seed = rnd();
      const wild = monster(seed, (hero.elem + ELEMENTS.length / 2) % ELEMENTS.length, depth);
      wins += Number(fight(seed, hero, wild, roundsPerFight).winner === 0);
    }
    return pct(wins, pairings).padStart(6);
  });
  console.log(`  ${String(level).padEnd(8)}`, row.join(""));
}
