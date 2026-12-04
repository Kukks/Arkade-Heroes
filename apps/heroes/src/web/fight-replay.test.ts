import { test } from "node:test";
import assert from "node:assert/strict";
import { hex } from "@scure/base";
import { K, levelOf } from "../engine/fight.ts";
import vectors from "../engine/fight-vectors.json" with { type: "json" };
import { fightPath, parseFightLink, practicePath, type FightLink } from "./fight-link.ts";
import { replay, verdict } from "./fight-replay.ts";

const SEED = "fcaf9c836c88fcf20e6bf083a8a0fed475832d086ca319ff2ecda5a1a640b6cd";
const GENOME = "8de8cd75798aab2cec56bcc45f463021a916a8accad171eecdf06718ef09eefb";
const OTHER = "4a7022839972eeb8ba57bafa0249f68411fee4f3f34de6566804c333b0239348";
const good = { seed: SEED, a: `${GENOME}.54`, b: `${OTHER}.76`, rounds: "4" };
const query = (q: Record<string, string>) => `/fight?${new URLSearchParams(q)}`;

test("a fight link round-trips through its canonical text", () => {
  const links: FightLink[] = [
    { seed: hex.decode(SEED), a: { genome: hex.decode(GENOME), level: 54 }, b: { genome: hex.decode(OTHER), level: 76 }, rounds: 4 },
    { seed: hex.decode(OTHER), a: { genome: hex.decode(GENOME), level: 0 }, b: { element: 7, depth: 40 }, rounds: 12 },
    { seed: hex.decode(SEED), a: { genome: hex.decode(OTHER), level: K.LEVEL_CAP }, b: { element: 0, depth: 0 }, rounds: 1 },
  ];
  for (const link of links) {
    const text = fightPath(link);
    assert.deepEqual(parseFightLink(text), link);
    assert.equal(fightPath(parseFightLink(text) as FightLink), text);
  }
});

test("a malformed fight link names the field that is wrong", () => {
  const cases: [string, string][] = [
    ["/fight", "seed"],
    [query({ ...good, seed: SEED.toUpperCase() }), "seed"],
    [query({ ...good, seed: SEED.slice(2) }), "seed"],
    [`${query(good)}&seed=${SEED}`, "seed"],
    [query({ ...good, a: "wild.1.2" }), "a"],
    [query({ ...good, a: `${GENOME}.99` }), "a"],
    [query({ ...good, a: `${GENOME}.05` }), "a"],
    [query({ ...good, a: GENOME }), "a"],
    [query({ ...good, b: "wild.8.1" }), "b"],
    [query({ ...good, b: "wild.1.41" }), "b"],
    [query({ ...good, b: "wild.1" }), "b"],
    [query({ ...good, rounds: "0" }), "rounds"],
    [query({ ...good, rounds: "13" }), "rounds"],
    [query({ ...good, rounds: "4.5" }), "rounds"],
    [query({ ...good, rounds: " 4" }), "rounds"],
    [query({ ...good, rounds: "1e1" }), "rounds"],
  ];
  for (const [route, field] of cases) {
    const parsed = parseFightLink(route);
    assert.ok("error" in parsed, route);
    assert.equal(parsed.field, field, route);
    assert.match(parsed.error, new RegExp(`"${field}"`), route);
  }
});

test("the practice link is the hero at its level against a wild creature over four rounds", () => {
  const seed = hex.decode(SEED), genome = hex.decode(GENOME);
  const parsed = parseFightLink(practicePath(genome, 10_000n, 3, 7, seed));
  assert.deepEqual(parsed, { seed, a: { genome, level: levelOf(10_000n) }, b: { element: 3, depth: 7 }, rounds: 4 });
});

test("the replay's hit points walk to the recorded state of all forty fights", () => {
  for (const [i, v] of vectors.entries()) {
    const wild = "element" in v.b ? { element: v.b.element!, depth: v.b.depth! } : null;
    for (const [rounds, recorded] of [[6, v.after6], [10, v.after10]] as const) {
      const r = replay({
        seed: hex.decode(v.seed), a: { genome: hex.decode(v.a.genome), level: v.a.level },
        b: wild ?? { genome: hex.decode(v.b.genome), level: v.b.level }, rounds,
      });
      const [a, b] = r.corners.map((c) => c.block);
      let shown: readonly number[] = [a!.hp, b!.hp];
      for (const round of r.rounds) {
        for (const line of round.lines) {
          line.hp.forEach((hp, s) => assert.ok(hp >= 0 && hp <= [a!.hp, b!.hp][s]!, `fight ${i}: ${line.text}`));
          shown = line.hp;
        }
        assert.deepEqual(shown, round.state.map((s) => s.hp), `fight ${i} round ${round.round}`);
        const first = a!.init + (round.rolls[0]! % K.INIT_SPREAD) >= b!.init + (round.rolls[1]! % K.INIT_SPREAD) ? 0 : 1;
        assert.equal(round.first, first, `fight ${i} round ${round.round}: bytes 0 and 1 pick the first actor`);
      }
      assert.equal(r.rounds.length, recorded.rounds, `fight ${i} rounds`);
      assert.deepEqual(r.rounds.at(-1)!.state, recorded.state, `fight ${i} after ${rounds}`);
      if (wild) {
        const { roll } = r.corners[1].wild!;
        assert.equal(Math.min(K.LEVEL_CAP, Math.max(0, K.DEPTH_LEVELS * wild.depth - K.DEPTH_OFFSET + roll)), v.b.level, `fight ${i} depth roll`);
      }
    }
  }
});

test("the verdict names the knockout, or the larger share at the bell, and gives a tie to side A", () => {
  const names = ["Hero A", "Hero B"] as const;
  const s = (hp: number) => ({ hp, burn: 0, shield: 0, stun: 0 });
  assert.equal(verdict(names, [300, 150], { over: true, winner: 1, rounds: 3, state: [s(0), s(20)] }),
    "Hero A is knocked out in round 3. Hero B wins.");
  assert.equal(verdict(names, [300, 150], { over: false, winner: 0, rounds: 4, state: [s(100), s(50)] }),
    "At the bell after 4 rounds, Hero A keeps 100 of 300 hit points (33.3%) and Hero B keeps 50 of 150 hit points (33.3%). "
    + "The shares are equal, and a tie goes to side A: Hero A wins.");
  assert.equal(verdict(names, [300, 150], { over: false, winner: 1, rounds: 1, state: [s(10), s(120)] }),
    "At the bell after 1 round, Hero A keeps 10 of 300 hit points (3.3%) and Hero B keeps 120 of 150 hit points (80.0%). "
    + "Hero B has the larger share and wins.");
});
