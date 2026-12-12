import { rating } from "../engine/duel.ts";
import { GEAR, K, block, equip, levelOf } from "../engine/fight.ts";
import { ELEMENTS } from "../engine/genome.ts";
import type { Fighter, History } from "../world/graves.ts";
import { MAX_DEPTH } from "../world/wilds.ts";

const MAX_RIVALS = 4;
const RANKS = [
  { at: 0, name: "Rookie" }, { at: 12, name: "Scout" }, { at: 30, name: "Ranger" },
  { at: 55, name: "Vanguard" }, { at: 80, name: "Champion" }, { at: 100, name: "Mythic" },
] as const;
const power = (f: Fighter) => rating(equip(block(f.genome, f.level), f.item ?? 0));
export const rivalFloor = (rating: number) => Math.ceil(rating * 9 / 10);
const trainingFor = (level: number) => level ? 1 + Math.floor(19 * (level - 1) / (K.LEVEL_CAP - 1)) : 0;
const zonePoints = (depths: number[], depth: number) => depths.filter(d => d <= depth).length;

function rankFor(score: number) {
  const tier = RANKS.findLastIndex(r => score >= r.at);
  return { rank: RANKS[tier]!.name, tier, next: RANKS[tier + 1] };
}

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
    if (assigned.size === MAX_RIVALS) break;
  }
  return assigned.size;
}

export const huntDepths = (gear: boolean) => gear ? [1, 8, 18, MAX_DEPTH] : [1, 4, 8, 18, MAX_DEPTH];

function duelPoints(rivals: number, items: number, gear: boolean) {
  return { arena: rivals * (gear ? 7 : 10), equipment: Math.min(items, rivals) * 5 };
}

export function masteryOf(xp: bigint, history: History, gear: boolean) {
  const level = levelOf(xp);
  const training = trainingFor(level);
  const nextLevel = 1 + Math.ceil(training * (K.LEVEL_CAP - 1) / 19);
  const depths = huntDepths(gear);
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
    element, depth, points: zonePoints(depths, depth), next: depths.find((d) => depth < d),
  }));
  const wilds = zones.reduce((sum, zone) => sum + zone.points, 0);
  const rivals = rivalCount(opponents);
  const { arena, equipment } = duelPoints(rivals, items.size, gear);
  const score = training + wilds + arena + equipment;
  return {
    score, ...rankFor(score),
    level, training, nextLevel: nextLevel <= K.LEVEL_CAP ? nextLevel : undefined, depths, zones, wilds, rivals, arena, equipment, items,
    opponents, outings: history.outings.length, older: history.older,
  };
}

export type MasteryScore = ReturnType<typeof masteryOf>;

function duelWin(m: MasteryScore, item: number, gear: boolean, rivals: number) {
  const items = m.items.size + (gear && GEAR[item - 1] && !m.items.has(item) ? 1 : 0);
  const win = duelPoints(rivals, items, gear);
  const rivalGain = win.arena - m.arena;
  const gearGain = win.equipment - m.equipment;
  const scoreOnWin = m.score + rivalGain + gearGain;
  const { rank: rankOnWin, next: nextRank } = rankFor(scoreOnWin);
  return { rivalGain, gearGain, scoreOnWin, rankOnWin, nextRank, items };
}

export function duelProgress(m: MasteryScore, item: number, gear: boolean) {
  const { items, ...win } = duelWin(m, item, gear, Math.min(MAX_RIVALS, m.rivals + 1));
  return { ...win, repeatGain: duelPoints(m.rivals, items, gear).equipment - m.equipment };
}

export function masteryDuel(m: MasteryScore, genome: Uint8Array, held?: number[]) {
  if (m.older) return;
  const base = block(genome, m.level);
  const item = held?.find(kind => {
    const stat = GEAR[kind - 1]?.stat;
    return stat && !m.items.has(kind) && equip(base, kind)[stat] > base[stat];
  }) ?? 0;
  const win = duelProgress(m, item, !!held);
  if (win.scoreOnWin > m.score) return { ...win, item, floor: rivalFloor(rating(equip(base, item))) };
}

export function matchProgress(m: MasteryScore, item: number, gear: boolean,
  rival: { serial: bigint; key: string; rating: number }, mine: number) {
  if (m.older || !rival.key || rival.rating < rivalFloor(mine)) return;
  const opponents = new Map(m.opponents);
  opponents.set(rival.key, new Set(opponents.get(rival.key)).add(rival.serial));
  const { rivalGain, gearGain, scoreOnWin, rankOnWin, items } = duelWin(m, item, gear, rivalCount(opponents));
  return { rivalGain, gearGain, scoreOnWin, rankOnWin, saved: items > m.items.size && gearGain === 0 };
}

export function huntProgress(m: MasteryScore, element: number, depth: number, levelAfterEntry: number) {
  const zone = m.zones[element];
  const zoneGain = zone && depth <= MAX_DEPTH ? Math.max(0, zonePoints(m.depths, depth) - zone.points) : 0;
  const trainingGain = Math.max(0, trainingFor(Math.min(levelAfterEntry, K.LEVEL_CAP)) - m.training);
  const scoreOnEntry = m.score + trainingGain;
  const scoreOnWin = scoreOnEntry + zoneGain;
  const { rank: rankOnWin, next: nextRank } = rankFor(scoreOnWin);
  return { zoneGain, trainingGain, scoreOnEntry, scoreOnWin, rankOnWin, nextRank };
}

export function masteryHunt(m: MasteryScore, element: number) {
  const depth = m.depths.findLast((d) => d <= Math.max(1, Math.ceil(m.level / K.DEPTH_LEVELS)))!;
  const order = Array.from({ length: ELEMENTS.length }, (_, i) => m.zones[(element + 1 + i) % ELEMENTS.length]!);
  const target = order.filter((z) => z.depth < depth).sort((a, b) => a.points - b.points)[0];
  if (target) return { element: target.element, depth, gain: zonePoints(m.depths, depth) - target.points };
}

export function extendHistory(latest: History, earlier: History): History {
  const seen = new Set(latest.outings.map((o) => o.txid));
  return { ...earlier, outings: [...latest.outings, ...earlier.outings.filter((o) => !seen.has(o.txid))] };
}
