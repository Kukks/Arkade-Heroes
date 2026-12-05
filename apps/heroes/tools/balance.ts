import { FIRST_DUEL_ROUND_CAP as ROUND_CAP, rating } from "../src/engine/duel.ts";
import { ARTS, K, PATTERNS, block, fight, levelOf, monster, type FighterBlock, type Side } from "../src/engine/fight.ts";
import { COMMON, ELEMENTS, Locus, expressed, gen0Genome, variantOf } from "../src/engine/genome.ts";
import { rarity } from "../src/engine/traits.ts";
import { RUN_ROUNDS } from "../src/world/duel.ts";
import { XP_PER_ENERGY } from "../src/world/kernel.ts";
import { HUNT_ENERGY, HUNT_ROUNDS } from "../src/world/wilds.ts";
import { showArenaBalance } from "./arena-balance.ts";
import { meanInterval, parseMeasurementArgs, rate, seededBytes } from "./measurement.ts";
import { showProgression, showTrophy, type HuntSample } from "./progression.ts";

const args = parseMeasurementArgs(process.argv.slice(2), [4000, ROUND_CAP]);
const { size: pairings, seed } = args;
const arenaRounds = args.second;
const huntRounds = args.hasSecond ? args.second : HUNT_ROUNDS;
const rnd = seededBytes(seed);
const genome = () => gen0Genome(rnd());

const counts = () => ({ n: 0, wins: 0, kos: 0, rounds: 0, capped: 0, capKos: 0, capTies: 0 });
type Counts = ReturnType<typeof counts>;

function tally(c: Counts, salt: Uint8Array, a: FighterBlock, b: FighterBlock, cap: number, focal: Side) {
  const result = fight(salt, a, b, cap);
  c.n++;
  c.wins += Number(result.winner === focal);
  c.kos += Number(result.over);
  c.rounds += result.rounds;
  if (result.rounds === cap) {
    c.capped++;
    const [left, right] = result.state;
    if (result.over) c.capKos++;
    else if (left.hp * b.hp === right.hp * a.hp) c.capTies++;
  }
}

function duel(match: () => [FighterBlock, FighterBlock], rounds = arenaRounds) {
  const c = counts();
  for (let i = 0; i < pairings; i++) {
    const [x, y] = match();
    const salt = rnd();
    tally(c, salt, x, y, rounds, 0);
    tally(c, salt, y, x, rounds, 1);
  }
  return c;
}

function withAllele(g: Uint8Array, locus: number, allele: number) {
  const result = g.slice();
  result[2 * locus] = allele;
  return result;
}

const pairRate = (x: number, n: number) => rate(x / 2, n / 2);

function show(label: string, c: Counts) {
  console.log(label.padEnd(44), `n=${c.n}  first-named wins ${pairRate(c.wins, c.n)}  KO ${pairRate(c.kos, c.n)}  rounds ${(c.rounds / c.n).toFixed(2)}`);
}

function showCap(label: string, c: Counts, paired = false) {
  const format = paired ? pairRate : rate;
  const hp = c.capped - c.capKos - c.capTies;
  console.log(`${label} n=${c.n}: reaches cap ${format(c.capped, c.n)} | of n=${c.capped} at cap: KO ${format(c.capKos, c.capped)}, higher HP fraction ${format(hp, c.capped)}, equal HP fraction ${format(c.capTies, c.capped)}`);
}

console.log(`\nSeed ${JSON.stringify(seed)} | ${pairings} pairings x 2 sides | 95% intervals`);
console.log("Wilson intervals use one effective observation per mirrored pair. Other independent fights use one each.");
console.log(`Duels and death matches: ${ROUND_CAP} rounds in steps of ${RUN_ROUNDS} (src/engine/duel.ts:7,47; src/world/duel.ts:23,153–154; src/world/death-match.ts:95–101).`);
console.log(`Hunts: ${HUNT_ROUNDS} rounds (src/world/wilds.ts:19,55; contracts/modules/wilds.ark:16,59–63).`);
if (args.hasSecond) console.log(`Legacy tables use the requested ${arenaRounds} rounds. Added measurements use the game limits.`);

const arenaLevels = [0, 10, 40, K.LEVEL_CAP];
const commonFights = new Map<number, Counts>();
for (const level of arenaLevels) {
  const match = (): [FighterBlock, FighterBlock] => [block(genome(), level), block(genome(), level)];
  const result = duel(match);
  show(`random commons, both level ${level}`, result);
  commonFights.set(level, arenaRounds === ROUND_CAP ? result : duel(match, ROUND_CAP));
}
let aWins = 0;
for (let i = 0; i < pairings; i++) {
  const x = block(genome(), 10);
  aWins += Number(fight(rnd(), x, x, arenaRounds).winner === 0);
}
console.log("identical twins, side A wins".padEnd(44), `n=${pairings}  ${rate(aWins, pairings)}`);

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

const depths = [0, 1, 2, 3, 4, 6, 8, 12, 16];
const huntLevels = [0, 3, 6, 12, 20, 35, 60, K.LEVEL_CAP];
const huntSamples: HuntSample[] = [];
const huntCaps = new Map<number, Counts>();
function wilds(level: number, depth: number, aggregate?: Counts) {
  const sim = counts();
  const requested = aggregate && huntRounds !== HUNT_ROUNDS ? counts() : undefined;
  for (let i = 0; i < pairings; i++) {
    const hero = block(genome(), level);
    const salt = rnd();
    const wild = monster(salt, (hero.elem + ELEMENTS.length / 2) % ELEMENTS.length, depth);
    tally(sim, salt, hero, wild, HUNT_ROUNDS, 0);
    if (requested) tally(requested, salt, hero, wild, huntRounds, 0);
  }
  huntSamples.push({ level, depth, wins: sim.wins, samples: sim.n });
  if (aggregate) {
    aggregate.n += sim.n;
    aggregate.capped += sim.capped;
    aggregate.capKos += sim.capKos;
    aggregate.capTies += sim.capTies;
  }
  return requested ?? sim;
}

console.log(`\nwilds: random common hero win rate by level and depth, neutral element, ${huntRounds} rounds, n=${pairings} per cell`);
const columnWidth = 24;
console.log("  level".padEnd(10), depths.map((d) => `d${d}`.padStart(columnWidth)).join(""));
for (const level of huntLevels) {
  const aggregate = counts();
  const row = depths.map((depth) => rate(wilds(level, depth, aggregate).wins, pairings).padStart(columnWidth));
  huntCaps.set(level, aggregate);
  console.log(`  ${String(level).padEnd(8)}`, row.join(""));
}

console.log("\ncapped fights: equal-level random commons for duels and death matches, equal depth weights for hunts");
  console.log("The game uses KO first, then the greater share of starting HP, with side A winning an equal share (src/engine/fight.ts:323–326; contracts/lib/fight.ark:241–247).");
for (const [level, c] of commonFights) showCap(`  duel/death match L${level}`, c, true);
for (const [level, c] of huntCaps) showCap(`  hunt L${level}`, c);

showArenaBalance(pairings, seed);

function showRarity() {
  const draw = seededBytes(JSON.stringify([seed, "rarity"]));
  const reference = Array.from({ length: pairings }, () => block(gen0Genome(draw()), 0));
  const orderedRatings = reference.map(rating).sort((a, b) => a - b);
  const median = orderedRatings[Math.floor((orderedRatings.length - 1) / 2)]!;
  const medianFighters = reference.filter((fighter) => rating(fighter) === median);
  const tiers = Array.from({ length: 5 }, () => ({ n: 0, wins: 0, sum: 0, sq: 0 }));
  let minScore = Infinity, maxScore = -Infinity, minRating = Infinity, maxRating = -Infinity;
  for (let i = 0; i < pairings; i++) {
    const g = gen0Genome(draw());
    const f = block(g, 0);
    const r = rating(f);
    const { tier, score } = rarity(g);
    const choice = draw();
    const idx = new DataView(choice.buffer, choice.byteOffset, choice.byteLength).getUint32(0, true) % medianFighters.length;
    const foe = medianFighters[idx]!;
    const side = (choice[4]! & 1) as Side;
    const salt = draw();
    const winner = side === 0 ? fight(salt, f, foe, ROUND_CAP).winner : fight(salt, foe, f, ROUND_CAP).winner;
    const totals = tiers[tier]!;
    totals.n++;
    totals.wins += Number(winner === side);
    totals.sum += r;
    totals.sq += r ** 2;
    minScore = Math.min(minScore, score);
    maxScore = Math.max(maxScore, score);
    minRating = Math.min(minRating, r);
    maxRating = Math.max(maxRating, r);
  }
  console.log(`\nrarity and power: level-0 gen-0, n=${pairings} heroes and an independent n=${pairings} reference pool`);
  console.log(`  Rating range ${minRating}–${maxRating}; rarity score ${minScore}–${maxScore}; median rating ${median} (n=${medianFighters.length} at the median).`);
  console.log("  Correlation with rarity is undefined: gen-0 rarity has zero variance (src/engine/genome.ts:35–38; src/engine/traits.ts:70–79).");
  for (const [i, name] of ["common", "uncommon", "rare", "epic", "legendary"].entries()) {
    const t = tiers[i]!;
    console.log(`  ${name}: share ${rate(t.n, pairings)} | n=${t.n}, rating mean ${meanInterval(t.sum, t.sq, t.n)}, wins vs median ${rate(t.wins, t.n)}`);
  }
}
showRarity();

showProgression();
wilds(levelOf(HUNT_ENERGY * XP_PER_ENERGY), 0);
showTrophy(huntSamples);
