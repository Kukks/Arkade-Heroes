import { FIRST_DUEL_ROUND_CAP as ROUND_CAP, bandOf, rating } from "../src/engine/duel.ts";
import { GEAR, block, equip, fight, type FighterBlock, type Side } from "../src/engine/fight.ts";
import { gen0Genome } from "../src/engine/genome.ts";
import { duelTerms } from "../src/world/duel.ts";
import { CATALOG } from "../src/world/genesis.ts";
import { rate, seededBytes } from "./measurement.ts";

const levelOffsets = [0, 2, 4, 6, 8];

function levelEquivalent(itemWins: number, levels: readonly { offset: number; wins: number }[]): string {
  if (itemWins <= levels[0]!.wins) return "0.0";
  for (let i = 1; i < levels.length; i++) {
    const lower = levels[i - 1]!, upper = levels[i]!;
    if (itemWins <= upper.wins) {
      const share = (itemWins - lower.wins) / (upper.wins - lower.wins);
      return (lower.offset + share * (upper.offset - lower.offset)).toFixed(1);
    }
  }
  return `>${levels[levels.length - 1]!.offset}`;
}

function showGear(pairings: number, seed: string) {
  console.log(`\ngear: gen-0 twins, ${ROUND_CAP} rounds in duels and death matches`);
  console.log("  Equivalent levels interpolate between bare win rates. Common aptitude rises every two levels.");
  for (const level of [0, 10, 40]) {
    const next = seededBytes(`${seed}:gear:${level}`);
    const items = GEAR.map((gear, index) => ({
      kind: index + 1, name: CATALOG[index]?.name ?? `Kind ${index + 1}`, stat: gear.stat, wins: 0, raised: 0,
    }));
    const levels = levelOffsets.map((offset) => ({ offset, wins: 0 }));
    for (let i = 0; i < pairings; i++) {
      const genome = gen0Genome(next());
      const bare = block(genome, level);
      const roll = next();
      const side: Side = (next()[0]! & 1) === 0 ? 0 : 1;
      const won = (candidate: FighterBlock) => Number(side === 0
        ? fight(roll, candidate, bare, ROUND_CAP).winner === side
        : fight(roll, bare, candidate, ROUND_CAP).winner === side);
      for (const item of items) {
        const equipped = equip(bare, item.kind);
        item.wins += won(equipped);
        item.raised += Number(equipped[item.stat] > bare[item.stat]);
      }
      for (const comparison of levels) {
        comparison.wins += won(comparison.offset === 0 ? bare : block(genome, level + comparison.offset));
      }
    }
    for (const item of items) {
      console.log(`  L${level} ${item.name} wins ${rate(item.wins, pairings)}, stat rises ${rate(item.raised, pairings)}, equivalent levels ${levelEquivalent(item.wins, levels)}, n=${pairings}`);
    }
    console.log(`  L${level} bare calibration, n=${pairings} per offset`, levels.map(({ offset, wins }) => `+${offset} ${rate(wins, pairings)}`).join("  "));
  }
}

function showBands(pairings: number, seed: string) {
  const next = seededBytes(`${seed}:matchmaking`);
  const level = 10;
  const halfWidth = 16;
  const rows = [
    "open range, favourite wins",
    "within example band, favourite wins",
    "lower edge, challenger favourite wins",
    "upper edge, acceptor favourite wins",
    "equal rating, challenger wins",
  ].map((label) => ({ label, wins: 0, samples: 0 }));
  for (let attempts = 0; attempts < 1024 * pairings && rows.some((row) => row.samples < pairings); attempts++) {
    const challenger = block(gen0Genome(next()), level);
    const acceptor = block(gen0Genome(next()), level);
    const rc = rating(challenger), ra = rating(acceptor);
    const { low, high } = bandOf(duelTerms(rc - halfWidth, rc + halfWidth));
    const qualifies = [ra !== rc, ra !== rc && low <= ra && ra <= high, ra === low, ra === high, ra === rc];
    let winner: Side | undefined;
    for (const [i, row] of rows.entries()) {
      if (row.samples === pairings || !qualifies[i]) continue;
      winner ??= fight(next(), challenger, acceptor, ROUND_CAP).winner;
      row.wins += Number(winner === (ra > rc ? 1 : 0));
      row.samples++;
    }
  }
  console.log(`\nmatchmaking bands: bare gen-0 heroes at level ${level}, ${ROUND_CAP} rounds`);
  console.log(`  Favourite means higher rating. Example band uses the challenger's rating ±${halfWidth}, edges included.`);
  for (const { label, wins, samples } of rows) console.log(`  ${label} ${rate(wins, samples)}, n=${samples}`);
}

export function showArenaBalance(pairings: number, seed: string) {
  showGear(pairings, seed);
  showBands(pairings, seed);
}
