import assert from "node:assert/strict";
import { test } from "node:test";
import { K } from "../engine/fight.ts";
import { ELEMENTS } from "../engine/genome.ts";
import type { Outing } from "../world/graves.ts";
import { extendHistory, masteryHunt, masteryOf, rivalFloor } from "./mastery.ts";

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

test("the next hunt targets an unearned milestone near the hero's level, preferring its elemental edge", () => {
  assert.deepEqual(masteryHunt(score(), 7), { element: 0, depth: 1, gain: 1 });
  const veteran = masteryOf(27_225n, { outings: [hunt(5, 1)], older: false }, true);
  assert.deepEqual(masteryHunt(veteran, 4), { element: 6, depth: 8, gain: 2 });
  assert.equal(masteryHunt(score(...ELEMENTS.map((_, element) => hunt(element, 1))), 3), undefined);
  assert.equal(rivalFloor(211), 190);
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
