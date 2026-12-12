import assert from "node:assert/strict";
import { test } from "node:test";
import { rating } from "../engine/duel.ts";
import { K, block, equip } from "../engine/fight.ts";
import { ELEMENTS } from "../engine/genome.ts";
import type { Outing } from "../world/graves.ts";
import { duelProgress, extendHistory, huntProgress, masteryDuel, masteryHunt, masteryOf, matchProgress, rivalFloor } from "./mastery.ts";

const fighter = { genome: new Uint8Array(32).fill(28), level: 20 };
const fight = { seed: new Uint8Array(32), a: fighter, rounds: 20 };
const hunt = (element: number, depth: number, won = true): Outing => ({
  kind: "hunt", txid: `hunt-${element}-${depth}`, at: undefined, won, trophy: won ? BigInt(3 + depth) : 0n,
  fight: { ...fight, b: { element, depth } },
});
const duel = (rival: number, item: number, challenger = true) => ({
  kind: "duel" as const, txid: `duel-${rival}-${item}`, at: undefined, won: true, stake: 0n, against: BigInt(rival),
  rivalKey: `key-${rival}`, how: "fight" as const, challenger,
  fight: { ...fight, a: { ...fighter, item: challenger ? item : 0 }, b: { ...fighter, item: challenger ? 0 : item } },
});
const max = BigInt(K.LEVEL_CAP ** 2 * K.LEVEL_DIV);
const score = (...outings: Outing[]) => masteryOf(0n, { outings, older: false }, true);

test("training is worth at most 20 points and every next milestone actually increases it", () => {
  for (let level = 0; level <= K.LEVEL_CAP; level++) {
    const at = (n: number) => masteryOf(BigInt(n * n * K.LEVEL_DIV), { outings: [], older: false }, true);
    const result = at(level);
    if (level === K.LEVEL_CAP) {
      assert.equal(result.score, 20);
      assert.equal(result.nextLevel, undefined);
    } else {
      assert.ok(result.nextLevel && result.nextLevel > level);
      assert.equal(at(result.nextLevel).score, result.score + 1);
      assert.equal(at(result.nextLevel - 1).score, result.score);
    }
  }
  assert.equal(masteryOf(max * 10n, { outings: [], older: false }, true).score, 20);
});

test("only each element's deepest win earns its milestones", () => {
  assert.equal(score(hunt(0, 0), hunt(1, 32, false), hunt(2, 33), hunt(8, 8)).score, 0);
  assert.equal(score(hunt(0, 1), hunt(0, 7), hunt(0, 1)).score, 1);
  const result = score(hunt(0, 8), hunt(0, 18), hunt(1, 32));
  assert.equal(result.wilds, 7);
  assert.equal(result.zones[0]?.next, 32);
  assert.equal(result.zones[1]?.next, undefined);
});

test("hunt entry earns training independently of a win, which can cross a rank threshold", () => {
  const m = score(hunt(0, 32), hunt(1, 32), hunt(2, 8));
  assert.deepEqual(huntProgress(m, 2, 18, 2), {
    zoneGain: 1, trainingGain: 1, scoreOnEntry: 11, scoreOnWin: 12,
    rankOnWin: "Scout", nextRank: { name: "Ranger", at: 30 },
  });
  assert.deepEqual(huntProgress(m, 2, 8, 2), {
    zoneGain: 0, trainingGain: 1, scoreOnEntry: 11, scoreOnWin: 11,
    rankOnWin: "Rookie", nextRank: { name: "Scout", at: 12 },
  });
});

test("every depth preview matches the recorded result, including legacy milestones and partial histories", () => {
  const outings = [hunt(0, 1), hunt(1, 8), hunt(1, 32, false)];
  for (const gear of [true, false]) {
    const m = masteryOf(27_225n, { outings, older: true }, gear);
    for (const element of [0, 1, 2]) {
      for (let depth = 0; depth <= 32; depth++) {
        const win = masteryOf(27_325n, { outings: [...outings, hunt(element, depth)], older: true }, gear);
        assert.deepEqual(huntProgress(m, element, depth, win.level), {
          trainingGain: 0, zoneGain: win.wilds - m.wilds, scoreOnEntry: m.score,
          scoreOnWin: win.score, rankOnWin: win.rank, nextRank: win.next,
        });
      }
    }
  }
});

test("the last zone completes Mythic and repeated hunts cannot exceed the cap", () => {
  const outings = [...ELEMENTS.slice(1).map((_, i) => hunt(i + 1, 32)), ...[1, 2, 3, 4].map(i => duel(i, i))];
  for (const gear of [true, false]) {
    const m = masteryOf(max, { outings, older: false }, gear);
    const finish = huntProgress(m, 0, 32, K.LEVEL_CAP);
    assert.deepEqual(finish, {
      trainingGain: 0, zoneGain: gear ? 4 : 5, scoreOnEntry: m.score,
      scoreOnWin: 100, rankOnWin: "Mythic", nextRank: undefined,
    });
    const complete = masteryOf(max, { outings: [...outings, hunt(0, 32)], older: false }, gear);
    assert.deepEqual(huntProgress(complete, 0, 32, K.LEVEL_CAP), { ...finish, zoneGain: 0, scoreOnEntry: 100 });
  }
});

test("the next hunt targets an unearned milestone near the hero's level, preferring its elemental edge", () => {
  assert.deepEqual(masteryHunt(score(), 7), { element: 0, depth: 1, gain: 1 });
  const veteran = masteryOf(27_225n, { outings: [hunt(5, 1)], older: false }, true);
  assert.deepEqual(masteryHunt(veteran, 4), { element: 6, depth: 8, gain: 2 });
  assert.equal(masteryHunt(score(...ELEMENTS.map((_, element) => hunt(element, 1))), 3), undefined);
  assert.equal(rivalFloor(211), 190);
});

test("the duel route skips zero bonuses and marked gear, and checks the chosen loadout's rating", () => {
  const genome = new Uint8Array(32);
  const m = score(duel(1, 3));
  const route = masteryDuel(m, genome, [1, 3, 4])!;
  assert.equal(route.item, 4);
  assert.equal(route.floor, rivalFloor(rating(equip(block(genome, 0), 4))));
  assert.equal(route.scoreOnWin, score(duel(1, 3), duel(2, 4)).score);
  assert.equal(masteryDuel(m, genome, [1, 3])!.item, 0);
  assert.equal(masteryDuel(m, genome, [])!.rivalGain, 7);
  assert.equal(masteryDuel({ ...m, older: true }, genome, [4]), undefined);
  const legacy = masteryOf(0n, { outings: [], older: false }, false);
  assert.equal(masteryDuel(legacy, genome)!.rivalGain, 10);
});

test("a saved item can unlock a promotion and a full rival roster only suggests missing gear", () => {
  const { genome } = fighter;
  const saved = score(duel(1, 1), duel(1, 2), duel(1, 3), duel(2, 0));
  assert.equal(masteryDuel(saved, genome, [])!.rankOnWin, "Ranger");
  const full = score(...[1, 2, 3, 4].map(i => duel(i, 3)));
  assert.equal(masteryDuel(full, genome, [3]), undefined);
  assert.equal(masteryDuel(full, genome, [4])!.scoreOnWin, full.score + 5);
  assert.equal(masteryDuel(full, genome, [4])!.rivalGain, 0);
});

test("only fought, competitive wins against other owners count, using the winner's equipped side", () => {
  const match = duel(1, 3, false);
  const { rivalKey: _sameOwner, ...sameOwner } = match;
  const empty = score(sameOwner, { ...match, how: "concession" }, { ...match, how: "forfeit" },
    { ...match, kind: "deathMatch" }, { ...match, won: false }, { ...match, won: undefined },
    { ...match, fight: undefined }, { ...match, fight: { ...match.fight, a: { ...fighter, level: 0 } } });
  assert.equal(empty.score, 0);
  const result = score(match, duel(1, 3), duel(2, 4), duel(3, 0));
  assert.deepEqual([...result.items], [3, 4]);
  assert.equal(result.score, 31);
});

test("changing gear, wallet or hero alone cannot farm a full set of rival points", () => {
  const games = [1, 2, 3, 4].map((item) => duel(item, item));
  assert.equal(score(...games.map((g) => ({ ...g, rivalKey: "one" }))).score, 12);
  assert.equal(score(...games.map((g) => ({ ...g, against: 7n }))).score, 12);
  assert.equal(score(...games).score, 48);
  const traded = [...games.map((g) => ({ ...g, against: 7n })), ...games.map((g) => ({ ...g, rivalKey: "key-1" }))];
  assert.equal(score(...traded).rivals, 2);
  assert.equal(score(...traded.reverse()).rivals, 2);
});

test("a new rival can release a saved gear mark even with no item equipped", () => {
  const m = score(duel(1, 1), duel(1, 2));
  assert.deepEqual(duelProgress(m, 0, true), {
    rivalGain: 7, gearGain: 5, scoreOnWin: 24, rankOnWin: "Scout",
    nextRank: { name: "Ranger", at: 30 }, repeatGain: 0,
  });
  assert.equal(duelProgress(m, 3, true).repeatGain, 0);
  assert.deepEqual([...m.items], [1, 2]);
});

test("duel forecasts match recorded new and repeat wins for every item and both world rules", () => {
  for (const gear of [true, false]) {
    for (const outings of [[], [duel(1, 0)], [duel(1, 2), duel(2, 0)], [1, 2, 3, 4].map(i => duel(i, 2))]) {
      const read = (...extra: Outing[]) => masteryOf(27_225n, { outings: [...outings, ...extra], older: false }, gear);
      const m = read();
      for (const item of [0, 1, 2, 3, 4, 5]) {
        const win = read(duel(5, item, false));
        assert.deepEqual(duelProgress(m, item, gear), {
          rivalGain: win.arena - m.arena, gearGain: win.equipment - m.equipment,
          scoreOnWin: win.score, rankOnWin: win.rank, nextRank: win.next,
          repeatGain: outings.length ? read(duel(1, item)).score - m.score : 0,
        });
      }
    }
  }
});

test("a specific match requires complete history, another wallet and the equipped rating floor", () => {
  const rival = { serial: 1n, key: "key-1", rating: 190 };
  assert.equal(matchProgress({ ...score(), older: true }, 1, true, rival, 211), undefined);
  assert.equal(matchProgress(score(), 1, true, { ...rival, key: "" }, 211), undefined);
  assert.equal(matchProgress(score(), 1, true, rival, 212), undefined);
  assert.deepEqual(matchProgress(score(), 1, true, rival, 211), {
    rivalGain: 7, gearGain: 5, scoreOnWin: 12, rankOnWin: "Scout", saved: false,
  });
});

test("a traded hero can increase the matching even when both the wallet and hero have been beaten", () => {
  const outings = [duel(1, 0), { ...duel(2, 0), rivalKey: "key-1" }, { ...duel(3, 0), rivalKey: "key-1" },
    { ...duel(2, 0), against: 1n }, { ...duel(3, 0), against: 1n }];
  const m = score(...outings);
  assert.equal(m.rivals, 2);
  assert.equal(matchProgress(m, 0, true, { serial: 2n, key: "key-2", rating: 500 }, 500)?.rivalGain, 7);
  assert.equal(matchProgress(m, 0, true, { serial: 1n, key: "key-4", rating: 500 }, 500)?.rivalGain, 0);
  assert.deepEqual(m, score(...outings));
});

test("specific match forecasts match recorded wins across repeats, saved gear, caps and legacy worlds", () => {
  for (const gear of [true, false]) {
    for (const outings of [[duel(1, 0)], [duel(1, 1)], [duel(1, 1), duel(1, 2)], [1, 2, 3, 4].map(i => duel(i, i))]) {
      const read = (...extra: Outing[]) => masteryOf(max, { outings: [...outings, ...extra], older: false }, gear);
      const m = read();
      for (const id of [1, 5]) {
        for (const item of [0, 1, 2, 3, 4, 5]) {
          const next = duel(id, item, false);
          const win = read(next);
          assert.deepEqual(matchProgress(m, item, gear, { serial: next.against, key: next.rivalKey, rating: 500 }, 500), {
            rivalGain: win.arena - m.arena, gearGain: win.equipment - m.equipment,
            scoreOnWin: win.score, rankOnWin: win.rank, saved: win.items.size > m.items.size && win.equipment === m.equipment,
          });
        }
      }
      assert.deepEqual(m, read());
    }
  }
});

test("the last item can complete Mythic on a repeat duel and the score stops at 100", () => {
  const outings = [...ELEMENTS.map((_, i) => hunt(i, 32)), ...[1, 2, 3, 4].map(i => duel(i, i % 4))];
  const m = masteryOf(max, { outings, older: false }, true);
  const finish = duelProgress(m, 4, true);
  assert.deepEqual(finish, {
    rivalGain: 0, gearGain: 5, scoreOnWin: 100, rankOnWin: "Mythic", nextRank: undefined, repeatGain: 5,
  });
  const full = masteryOf(max, { outings: [...outings, duel(1, 4)], older: false }, true);
  assert.deepEqual(duelProgress(full, 4, true), { ...finish, gearGain: 0, repeatGain: 0 });
});

test("all achievements work in worlds with or without a Forge and partial pages only score what was seen", () => {
  const hunts = ELEMENTS.map((_, element) => hunt(element, 32));
  const duels = [1, 2, 3, 4].map((item) => duel(item, item));
  const first = { outings: hunts, older: true, cursor: "next" };
  assert.equal(masteryOf(max, first, true).older, true);
  assert.equal(masteryOf(max, first, true).score, 52);
  const all = extendHistory(first, { outings: [hunts[0]!, ...duels], older: false });
  assert.equal(all.outings.length, 12);
  assert.equal(all.cursor, undefined);
  for (const gear of [true, false]) {
    const result = masteryOf(max, all, gear);
    assert.deepEqual([result.score, result.rank, result.next, result.older], [100, "Mythic", undefined, false]);
  }
});
