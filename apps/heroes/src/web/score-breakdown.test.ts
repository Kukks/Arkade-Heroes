import assert from "node:assert/strict";
import test from "node:test";
import { GATES, gateFor, points, scoreBreakdown, trialBattle } from "./trials.ts";

const day = "2026-03-15";

test("every build reports the replay's health and rounds, with no points for losses", () => {
  for (const index of GATES.keys()) {
    const gate = gateFor(day, index);
    for (const pick of gate.builds.keys()) {
      const replay = trialBattle(gate, pick);
      const won = replay.winner === 0;
      const hp = replay.rounds.at(-1)!.state[0].hp;
      const maxHp = replay.corners[0].block.hp;
      const rounds = replay.rounds.length;
      const score = scoreBreakdown(gate, pick);
      assert.deepEqual(score, {
        base: won ? 100 : 0,
        health: won ? Math.floor(100 * hp / maxHp) : 0,
        speed: won ? 10 * (5 - rounds) : 0,
        total: points(gate, pick), hp, maxHp, rounds,
      });
      assert.equal(score.total, score.base + score.health + score.speed);
    }
  }
});

test("the 727 point challenge keeps each gate score and the 47 point rematch lead", () => {
  const scores = [0, 9, 11, 0, 2].map((pick, i) => scoreBreakdown(gateFor(day, i), pick).total);
  assert.deepEqual(scores, [156, 183, 121, 139, 128]);
  assert.equal(scoreBreakdown(gateFor(day, 0), 10).total - scores[0]!, 47);
});
