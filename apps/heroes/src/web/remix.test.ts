import assert from "node:assert/strict";
import { test } from "node:test";
import { hex } from "@scure/base";
import vectors from "../engine/fight-vectors.json" with { type: "json" };
import { GEAR, block, equip } from "../engine/fight.ts";
import { fightPath, parseFightLink } from "./fight-link.ts";
import { replay } from "./fight-replay.ts";
import { KITS, isDuel, readRemix, remixBout, remixHref, type Duel } from "./remix.ts";

const v = vectors[0]!;
const duel: Duel = {
  seed: hex.decode(v.seed), rounds: 6,
  a: { genome: hex.decode(v.a.genome), level: v.a.level, item: 1 },
  b: { genome: hex.decode(v.b.genome!), level: v.b.level, item: 3 },
};

test("a rematch resets training and equipment, preserves the original and keeps both seats and rolls", () => {
  const before = fightPath(duel);
  const original = replay(duel);
  assert.equal(KITS.length, GEAR.length);
  for (const side of [0, 1] as const) {
    for (let kind = 1; kind <= GEAR.length; kind++) {
      const { bout, score } = remixBout(duel, side, kind);
      assert.deepEqual(bout.corners[0].block, equip(block(duel.a.genome, 10), side === 0 ? kind : 0));
      assert.deepEqual(bout.corners[1].block, equip(block(duel.b.genome, 10), side === 1 ? kind : 0));
      assert.deepEqual(bout.rounds[0]!.rolls, original.rounds[0]!.rolls);
      assert.ok(bout.rounds.length <= 4);
      assert.equal(score > 0, bout.winner === side);
    }
  }
  assert.equal(fightPath(duel), before);
  assert.deepEqual(replay(duel), original);
});

test("an underdog wins with the charm and the shared pick reproduces its exact score", () => {
  const lost = remixBout(duel, 0, 1);
  const turned = remixBout(duel, 0, 4);
  assert.equal(lost.score, 0);
  assert.equal(turned.score, 104);
  const url = remixHref(duel, turned);
  assert.equal(url, `#${fightPath(duel)}&remix=a4`);
  assert.deepEqual(parseFightLink(url), duel);
  assert.deepEqual(readRemix(duel, new URLSearchParams(url.split("?")[1] + "&score=9999"))?.rival, turned);
  assert.equal(remixBout(duel, 1, 1).score, 115);
});

test("a loss, bad pick or repeated parameter cannot create a challenge", () => {
  for (const code of ["", "a1", "a5", "b0", "b09", "4", "z4", "a4&remix=b1"]) {
    assert.equal(readRemix(duel, new URLSearchParams("remix=" + code)), undefined);
  }
  assert.equal(readRemix(duel, new URLSearchParams("remix=play"))?.rival, null);
  assert.equal(isDuel({ ...duel, b: { element: 2, depth: 4 } }), false);
});
