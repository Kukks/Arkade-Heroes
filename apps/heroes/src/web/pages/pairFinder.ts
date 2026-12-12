import { Mode } from "@arkade/packet-state";
import type { Hero } from "../../world/ledger.ts";
import type { World } from "../../world/world.ts";
import { nextAction } from "../modules.ts";
import { bodyOdds } from "./bodyOdds.ts";
import { breedRefusal, lineageOf, type Pair } from "./breed.ts";

export type PairPick = { pair: Pair; odds: number[]; fresh: number; chance: number; kin: boolean };
export type PairSearch = { count: number; picks: PairPick[] };

export function eligibleParents(world: World, heroes: readonly Hero[], now: number): Hero[] {
  return heroes.filter(h => h.state.mode === Mode.IDLE && (h.state.breedsLeft as bigint) > 0n && nextAction(world, h, now).tone === "ok");
}

const rank = (a: PairPick, b: PairPick) => b.chance - a.chance || Number(a.kin) - Number(b.kin) || b.fresh - a.fresh;

export function* pairSearch(world: World, parents: readonly Hero[], owned: ReadonlySet<number>, fee: bigint, now: number,
  target: number | undefined): Generator<undefined, PairSearch> {
  const picks: PairPick[] = [];
  let count = 0, tested = 0;
  const heroes = [...new Map(parents.map(h => [h.serial, h])).values()].sort((a, b) => Number(a.serial - b.serial));
  for (const [i, a] of heroes.entries()) {
    for (let j = i + 1; j < heroes.length; j++) {
      if (tested && tested % 64 === 0) yield;
      tested++;
      const b = heroes[j]!;
      // Body odds are symmetric. Only the dam pays, so try the larger purse once.
      const pair = a.coin.value >= b.coin.value ? { dam: a, sire: b } : { dam: b, sire: a };
      if (breedRefusal(world, pair, fee, now, String)) continue;
      count++;
      const { generation, kin } = lineageOf(pair.dam, pair.sire);
      const odds = bodyOdds(pair.sire.sheet.genome as Uint8Array, pair.dam.sheet.genome as Uint8Array, generation, kin);
      const fresh = odds.reduce((sum, p, frame) => owned.has(frame) ? sum : sum + p, 0);
      const chance = target === undefined ? fresh : odds[target];
      if (!chance) continue;
      picks.push({ pair, odds, fresh, chance, kin });
      picks.sort(rank);
      if (picks.length > 3) picks.pop();
    }
  }
  return { count, picks };
}
