import { rating } from "../engine/duel.ts";
import { GEAR, K, block, equip, levelOf } from "../engine/fight.ts";
import { ELEMENTS } from "../engine/genome.ts";
import type { Fighter, History } from "../world/graves.ts";
import { MAX_DEPTH } from "../world/wilds.ts";

const RANKS = [
  { at: 0, name: "Rookie" }, { at: 12, name: "Scout" }, { at: 30, name: "Ranger" },
  { at: 55, name: "Vanguard" }, { at: 80, name: "Champion" }, { at: 100, name: "Mythic" },
] as const;
const power = (f: Fighter) => rating(equip(block(f.genome, f.level), f.item ?? 0));
export const rivalFloor = (rating: number) => Math.ceil(rating * 9 / 10);

// A trade can put one hero under several keys. Match one defeated hero to each distinct wallet.
function rivalCount(wins: Map<string, Set<bigint>>) {
  const assigned = new Map<bigint, string>();
  function match(owner: string, visited: Set<bigint>): boolean {
    for (const serial of wins.get(owner)!) {
      if (visited.has(serial)) continue;
      visited.add(serial);
      const prior = assigned.get(serial);
      if (!prior || match(prior, visited)) {
        assigned.set(serial, owner);
        return true;
      }
    }
    return false;
  }
  for (const key of wins.keys()) {
    match(key, new Set());
    if (assigned.size === 4) break;
  }
  return assigned.size;
}

export function masteryOf(xp: bigint, history: History, gear: boolean) {
  const level = levelOf(xp);
  const training = level ? 1 + Math.floor(19 * (level - 1) / (K.LEVEL_CAP - 1)) : 0;
  const nextLevel = 1 + Math.ceil(training * (K.LEVEL_CAP - 1) / 19);
  const depths = gear ? [1, 8, 18, MAX_DEPTH] : [1, 4, 8, 18, MAX_DEPTH];
  const best = ELEMENTS.map(() => 0);
  const opponents = new Map<string, Set<bigint>>(), items = new Set<number>();
  for (const o of history.outings) {
    if (o.kind === "hunt" && o.won && "depth" in o.fight.b) {
      const { depth, element } = o.fight.b;
      if (best[element] !== undefined && depth <= MAX_DEPTH && o.trophy === BigInt(3 + depth)) {
        best[element] = Math.max(best[element], depth);
      }
    }
    if (o.kind !== "duel" || !o.won || o.how !== "fight" || !o.rivalKey || !o.fight || !("genome" in o.fight.b)) continue;
    const { a, b } = o.fight;
    const [mine, theirs] = o.challenger ? [a, b] : [b, a];
    if (power(theirs) < rivalFloor(power(mine))) continue;
    const beaten = opponents.get(o.rivalKey) ?? new Set<bigint>();
    opponents.set(o.rivalKey, beaten.add(o.against));
    if (gear && mine.item && GEAR[mine.item - 1]) items.add(mine.item);
  }

  const zones = best.map((depth, element) => ({
    element, depth, points: depths.filter((d) => d <= depth).length, next: depths.find((d) => depth < d),
  }));
  const wilds = zones.reduce((sum, zone) => sum + zone.points, 0);
  const rivals = rivalCount(opponents);
  const arena = rivals * (gear ? 7 : 10);
  const equipment = Math.min(items.size, rivals) * 5;
  const score = training + wilds + arena + equipment;
  const rank = RANKS.findLast((r) => score >= r.at)!;
  return {
    score, rank: rank.name, tier: RANKS.indexOf(rank), next: RANKS.find((r) => score < r.at),
    level, training, nextLevel: nextLevel <= K.LEVEL_CAP ? nextLevel : undefined, depths, zones, wilds, rivals, arena, equipment, items,
    outings: history.outings.length, older: history.older,
  };
}

export type MasteryScore = ReturnType<typeof masteryOf>;

export function masteryHunt(m: MasteryScore, element: number) {
  const depth = m.depths.findLast((d) => d <= Math.max(1, Math.ceil(m.level / K.DEPTH_LEVELS)))!;
  const order = Array.from({ length: ELEMENTS.length }, (_, i) => m.zones[(element + 1 + i) % ELEMENTS.length]!);
  const target = order.filter((z) => z.depth < depth).sort((a, b) => a.points - b.points)[0];
  if (target) return { element: target.element, depth, gain: m.depths.indexOf(depth) + 1 - target.points };
}

export function extendHistory(latest: History, earlier: History): History {
  const seen = new Set(latest.outings.map((o) => o.txid));
  return { ...earlier, outings: [...latest.outings, ...earlier.outings.filter((o) => !seen.has(o.txid))] };
}
