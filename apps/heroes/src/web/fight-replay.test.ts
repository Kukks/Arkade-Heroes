import { test } from "node:test";
import assert from "node:assert/strict";
import { hex } from "@scure/base";
import { GEAR, K, block, equip, levelOf } from "../engine/fight.ts";
import vectors from "../engine/fight-vectors.json" with { type: "json" };
import { MAX_ROUNDS, fightPath, momentHref, parseFightLink, practicePath, readMove, type FightLink } from "./fight-link.ts";
import { PACE, outcome, replay, verdict, type Kind } from "./fight-replay.ts";
import { fightReview, moveBadge } from "./fight-review.ts";

const SEED = "fcaf9c836c88fcf20e6bf083a8a0fed475832d086ca319ff2ecda5a1a640b6cd";
const GENOME = "8de8cd75798aab2cec56bcc45f463021a916a8accad171eecdf06718ef09eefb";
const OTHER = "4a7022839972eeb8ba57bafa0249f68411fee4f3f34de6566804c333b0239348";
const good = { seed: SEED, a: `${GENOME}.54`, b: `${OTHER}.76`, rounds: "4" };
const query = (q: Record<string, string>) => `/fight?${new URLSearchParams(q)}`;

test("a fight link round-trips through its canonical text", () => {
  const links: FightLink[] = [
    { seed: hex.decode(SEED), a: { genome: hex.decode(GENOME), level: 54 }, b: { genome: hex.decode(OTHER), level: 76 }, rounds: 4 },
    { seed: hex.decode(OTHER), a: { genome: hex.decode(GENOME), level: 0 }, b: { element: 7, depth: 40 }, rounds: 12 },
    { seed: hex.decode(SEED), a: { genome: hex.decode(GENOME), level: 54 }, b: { genome: hex.decode(OTHER), level: 76 }, rounds: MAX_ROUNDS },
    { seed: hex.decode(SEED), a: { genome: hex.decode(OTHER), level: K.LEVEL_CAP }, b: { element: 0, depth: 0 }, rounds: 1 },
    { seed: hex.decode(SEED), a: { genome: hex.decode(GENOME), level: 54, item: 3 }, b: { genome: hex.decode(OTHER), level: 76, item: GEAR.length }, rounds: MAX_ROUNDS },
  ];
  for (const link of links) {
    const text = fightPath(link);
    assert.deepEqual(parseFightLink(text), link);
    assert.equal(fightPath(parseFightLink(text) as FightLink), text);
  }
});

test("a moment selects an existing event without changing the rolls, gear or result", () => {
  for (const b of [`${OTHER}.76.2`, "wild.3.8"]) {
    const text = query({ ...good, a: `${GENOME}.54.4`, b });
    const link = parseFightLink(text) as FightLink;
    const fight = replay(link);
    const { moves } = fightReview(fight);
    for (let i = 1; i < moves.length; i++) {
      const href = momentHref(link, i);
      assert.equal(href, `#${text}&move=${i}`);
      assert.equal(readMove(new URLSearchParams(href.split("?")[1]), moves.length - 1), i);
      assert.deepEqual(replay(parseFightLink(href) as FightLink), fight);
    }
  }
});

test("malformed, ambiguous and past-the-end moves leave the replay at its usual opening", () => {
  for (const query of ["", "move", "move=0", "move=01", "move=1e1", "move=-1", "move=1.5", "move=4&move=4", "move=12", "move=99999999999999999999"]) {
    assert.equal(readMove(new URLSearchParams(query), 11), null);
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
    [query({ ...good, a: `${GENOME}.54.0` }), "a"],
    [query({ ...good, b: `${OTHER}.76.${GEAR.length + 1}` }), "b"],
    [query({ ...good, b: "wild.8.1" }), "b"],
    [query({ ...good, b: "wild.1.41" }), "b"],
    [query({ ...good, b: "wild.1" }), "b"],
    [query({ ...good, rounds: "0" }), "rounds"],
    [query({ ...good, rounds: String(MAX_ROUNDS + 1) }), "rounds"],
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

test("a side's item equips its corner and names the rise; a side without one fights bare", () => {
  const link = parseFightLink(query({ ...good, a: `${GENOME}.54.3` })) as FightLink;
  const [a, b] = replay(link).corners;
  assert.deepEqual([a.block, b.block], [equip(block(hex.decode(GENOME), 54), 3), block(hex.decode(OTHER), 76)]);
  assert.deepEqual([a.title, b.title], ["Hero, level 54, with an item of +2 initiative", "Hero, level 76"]);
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

const fromVector = (i: number, rounds: number): FightLink => {
  const v = vectors[i]!;
  const b = "element" in v.b ? { element: v.b.element!, depth: v.b.depth! } : { genome: hex.decode(v.b.genome), level: v.b.level };
  return { seed: hex.decode(v.seed), a: { genome: hex.decode(v.a.genome), level: v.a.level }, b, rounds };
};

test("review snapshots retain every event and highlight the first zero HP, even before a final burn", () => {
  for (const i of vectors.keys()) {
    const r = replay(fromVector(i, 6));
    const { moves, index, label } = fightReview(r);
    assert.deepEqual(moves[0]!.share, [100, 100]);
    assert.deepEqual(moves.slice(1).map(m => m.line), r.rounds.flatMap(round => round.lines));
    assert.deepEqual(moves.at(-1)!.hp, r.rounds.at(-1)!.state.map(f => f.hp));
    assert.equal(label, "Final blow");
    assert.ok(!moves[index - 1]!.hp.includes(0));
    assert.equal(moves[index]!.hp[1 - r.winner], 0);
    for (const m of moves.slice(1)) {
      assert.equal(m.hp, m.line!.hp);
      assert.ok(r.rounds[m.round - 1]!.lines.includes(m.line!));
    }
  }
  const { moves, index } = fightReview(replay(fromVector(6, 6)));
  assert.equal(index, 6);
  assert.deepEqual(moves[index]!.hp, [0, 200]);
  assert.deepEqual(moves[index + 1]!.hp, [0, 185]);
});

test("review highlights a lasting HP share reversal and handles a tie or no reversal", () => {
  const fight = replay(fromVector(16, 4));
  const { moves, index, label } = fightReview(fight);
  assert.equal(index, 4);
  assert.equal(label, "Lead change");
  assert.ok(moves[index - 1]!.edge > 0);
  assert.ok(moves.slice(index).every(m => m.edge < 0));
  assert.equal(fightReview(replay(fromVector(16, 1))).label, "At the bell");
  const round = fight.rounds[0]!;
  const tied = { ...round.lines[0]!, hp: [85, 113] as const };
  assert.equal(fightReview({ ...fight, rounds: [{ ...round, lines: [tied] }] }).label, "Tied at the bell");
});

test("move badges follow the affected side and distinguish damage dealt from remaining HP lost", () => {
  function badges(vector: number, at: number) {
    const { moves } = fightReview(replay(fromVector(vector, 6)));
    return ([0, 1] as const).map(s => moveBadge(moves[at]!.line!, s, moves[at - 1]!.hp));
  }
  assert.deepEqual(badges(4, 1), ["Shield up", "−34 HP"]);
  assert.deepEqual(badges(4, 2), ["−47 HP", ""]);
  assert.deepEqual(badges(32, 1), ["", "Dodge"]);
  assert.deepEqual(badges(32, 7), ["", "−23 HP · Stun"]);
  assert.deepEqual(badges(32, 8), ["", "Turn lost"]);
  assert.deepEqual(badges(14, 8), ["1 HP left", ""]);
  assert.deepEqual(badges(16, 6), ["", "−13 HP · Burn"]);
  assert.deepEqual(badges(16, 8), ["−10 HP", ""]);
  assert.deepEqual(badges(16, 9), ["", "−14 HP"]);
  assert.deepEqual(badges(19, 7), ["−4 HP", "+13 HP"]);
});

test("the pacing per event: K.O. 1500 ms, decision 1400, critical hit 1000, damage 760, the rest 640 to 720", () => {
  assert.deepEqual([PACE.ko, PACE.decision, PACE.crit, PACE.hit], [1500, 1400, 1000, 760]);
  for (const k of ["burn", "stunned", "dodge"] as const) assert.ok(PACE[k] >= 640 && PACE[k] <= 720, k);
  const seen = new Set<Kind>();
  for (const i of vectors.keys()) {
    const r = replay(fromVector(i, 10));
    let before = r.corners.map((c) => c.block.hp);
    for (const line of r.rounds.flatMap((round) => round.lines)) {
      const at = `fight ${i}: ${line.text}`, foe = line.who === 0 ? 1 : 0;
      seen.add(line.kind);
      if (line.kind === "hit" || line.kind === "crit") {
        assert.equal(before[foe]! - line.hp[foe], Math.min(line.dmg!, before[foe]!), at);
        assert.equal(line.hp[line.who] - before[line.who]!, line.heal ?? 0, at);
        assert.equal(line.text.includes(`uses ${line.art}, a critical hit:`), line.kind === "crit", at);
      } else if (line.kind === "burn") {
        assert.equal(before[line.who]! - line.hp[line.who], line.dmg, at);
      } else {
        assert.deepEqual(line.hp, before, at);
        assert.match(line.text, line.kind === "dodge" ? /dodges\.$/ : /is stunned and loses this turn\.$/, at);
      }
      before = [...line.hp];
    }
  }
  assert.deepEqual([...seen].sort(), ["burn", "crit", "dodge", "hit", "stunned"], "the vectors hold every kind of line");
});

test("the verdict line says You won or You lost to a viewer who owns one side, and names the winner to anyone else", () => {
  const a = replay(fromVector(32, 6)), b = replay(fromVector(16, 4));
  assert.equal(a.winner, 0);
  assert.equal(b.winner, 1);
  for (const r of [a, b]) {
    const won = r.winner === 0 ? [true, false] as const : [false, true] as const;
    const lost = [won[1], won[0]] as const;
    assert.deepEqual(outcome(r, won), { you: "won", headline: "You won", line: `You won. ${r.verdict}` });
    assert.deepEqual(outcome(r, lost), { you: "lost", headline: "You lost", line: `You lost. ${r.verdict}` });
    for (const mine of [[false, false], [true, true]] as const) {
      assert.deepEqual(outcome(r, mine), { you: null, headline: `Hero ${r.winner === 0 ? "A" : "B"} wins`, line: r.verdict });
    }
  }
});
