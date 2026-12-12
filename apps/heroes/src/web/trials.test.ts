import assert from "node:assert/strict";
import test from "node:test";
import { block } from "../engine/fight.ts";
import { mergeTrialMarks, trialSave } from "./trial-save.ts";
import { relicChanges } from "./scout.ts";
import { CHAMPIONS, GATES, RELICS, chasePlan, choice, encodeRun, gateFor, itemOf, mantleSkin, marksFor, points, readLosses, readRun, retryAdvice, scoreBreakdown, today, trialBattle, trialDay, trialSkin, trialUrl, winMark } from "./trials.ts";

const day = "2026-03-15";

test("the pace planner accounts for ties, whole HP, a safe lead and an unreachable split", () => {
  const target = readRun(day, "09b02")!;
  const first = chasePlan(0, target.splits[0]!, 68);
  assert.equal(first.needed, 157);
  assert.deepEqual(first.examples.map(r => [r.hp, r.total]), [[12, 157], [19, 157], [26, 158], [32, 157], [39, 157]]);
  assert.equal(chasePlan(203, target.splits[1]!, 84).needed, 137);
  assert.ok(chasePlan(250, target.splits[1]!, 84).anyWin);
  assert.deepEqual(chasePlan(99, 339, 84).examples.map(r => r.margin), [0, -10, -20, -30, -40]);
});

test("each planned finish uses the least surviving HP to lead or shows the full-health ceiling", () => {
  for (const max of [58, 68, 84, 99, 100, 101, 155]) {
    for (let gap = -2; gap <= 242; gap++) {
      for (const example of chasePlan(250, 250 + gap, max).examples) {
        const score = (hp: number) => 100 + (5 - example.rounds) * 10 + Math.floor(100 * hp / max);
        assert.equal(example.total, score(example.hp));
        assert.equal(example.margin, example.total - gap);
        assert.ok(example.hp >= 1 && example.hp <= max);
        if (example.margin <= 0) assert.equal(example.hp, max);
        else assert.ok(example.hp === 1 || score(example.hp - 1) <= gap);
      }
    }
  }
});

test("thresholds agree with actual outcomes at every gate and never award a loss", () => {
  for (let i = 0; i < GATES.length; i++) {
    const gate = gateFor(day, i);
    for (const [pick, build] of gate.builds.entries()) {
      const actual = scoreBreakdown(gate, pick);
      const plan = chasePlan(0, 156, build.block.hp).examples[actual.rounds - 1]!;
      assert.equal(actual.total > 156, actual.base > 0 && plan.margin > 0 && actual.hp >= plan.hp);
      if (!actual.base) assert.equal(actual.total, 0);
    }
  }
});

test("the return menu resumes the last hero and next relic, shares the visible score and keeps a separate record", () => {
  const key = "heroes.trials.v1." + day;
  const values = new Map([[key, "09"], [key + ".best", "09b02"], ["heroes.trials.v1.marks", "09b"]]);
  const read = (k: string) => values.get(k) ?? "";
  const saved = trialSave(day, read);
  assert.equal(saved.action, "Resume gate 3");
  assert.equal(saved.hero, 2);
  assert.equal(saved.item, 2);
  assert.equal(saved.current?.score, 339);
  assert.equal(saved.best?.score, 727);
  assert.equal(saved.challenge, "#/trials?day=2026-03-15&rival=09");
  values.set(key, "a9b02");
  const improved = trialSave(day, read);
  assert.equal(improved.action, "View victory");
  assert.equal(improved.best?.score, 774);
  values.set(key, "");
  const reset = trialSave(day, read);
  assert.equal(reset.action, undefined);
  assert.equal(reset.challenge, "#/trials?day=2026-03-15&rival=09b02");
  const tomorrow = trialSave("2026-03-16", read);
  assert.equal(tomorrow.marks, "09b");
  assert.equal(tomorrow.best, null);
  assert.equal(tomorrow.current, null);
  assert.equal(tomorrow.action, undefined);
});

test("broken or losing saves never become invitations, and the longer verified run ranks first", () => {
  const load = (current: string, best: string) => trialSave(day, key =>
    key.endsWith(".best") ? best : key.endsWith(".marks") ? "oops" : current);
  const corrupt = load("00", "1");
  assert.equal(corrupt.challenge, "#/trials?day=2026-03-15");
  assert.equal(corrupt.current, null);
  assert.equal(corrupt.best, null);
  assert.equal(corrupt.marks, "");
  assert.equal(load("09", "0").best?.score, 339);
  assert.equal(load("0", "a").best?.score, 203);
  assert.equal(load("0", "a").current?.score, 156);
});

test("each of 31 daily courses stays winnable even with any one relic resting", () => {
  for (let d = 1; d <= 31; d++) {
    const date = `2026-03-${String(d).padStart(2, "0")}`;
    for (let index = 0; index < GATES.length; index++) {
      const gate = gateFor(date, index);
      const scores = gate.builds.map((_, pick) => points(gate, pick));
      const wins = scores.flatMap((v, i) => v > 0 ? [i] : []);
      assert.ok(new Set(wins.map(itemOf)).size >= 2, date + " gate " + index);
      assert.ok(wins.length < scores.length, "some builds lose");
      for (const [pick, score] of scores.entries()) {
        const bout = trialBattle(gate, pick);
        assert.equal(score > 0, bout.winner === 0);
        const hp = bout.rounds.at(-1)!.state[0].hp;
        if (score) assert.equal(score, 100 + Math.floor(100 * hp / bout.corners[0].block.hp) + 10 * (5 - bout.rounds.length));
      }
    }
  }
});

test("the coach uses the finished bout and avoids spent or unsuitable relics", () => {
  const gate = gateFor(day, 0);
  const ranger = trialBattle(gate, 1);
  const close = retryAdvice(ranger, 1, -1, [1]);
  assert.equal(close.headline, "Scout survived with 5 HP");
  assert.match(close.detail, /Round 5 · Strike/);
  assert.deepEqual(close.items, [0, 2]);
  assert.deepEqual(retryAdvice(ranger, 1, 0, [1]).items, [2]);
  assert.deepEqual(retryAdvice(ranger, 1, 0, [1, 2]).items, []);
  // The hero has 5 HP and the opponent only 4, yet the hero has the smaller share.
  const bell = retryAdvice(trialBattle(gate, 7), 7, -1, [7]);
  assert.equal(bell.headline, "Lost on HP percentage");
  assert.equal(bell.detail, "You 5/84 (6.0%) · Scout 4/62 (6.5%)");
  assert.equal(bell.items[0], 0);
  assert.equal(retryAdvice(trialBattle(gate, 9), 9, -1, [9]).items[0], 3);
  assert.equal(retryAdvice(trialBattle(gate, 5), 5, -1, [5]).items[0], 2);
  assert.equal(retryAdvice(trialBattle(gateFor(day, 1), 2), 2, -1, [2]).items[0], 1);
});

test("swap previews compare the relic just worn to its replacement, including incoming costs", () => {
  const { builds, opponent } = gateFor(day, 0);
  const worn = builds[1]!.block;
  assert.deepEqual(relicChanges(worn, builds[0]!.block, opponent.block, "Strike"), [
    { label: "Your Ambush", from: "14", to: "21 dmg", better: true },
    { label: "Their Strike", from: "8", to: "11 dmg", better: false },
    { label: "First move odds", from: "30.5%", to: "69.5%", better: true },
  ]);
  const speed = relicChanges(worn, builds[2]!.block, opponent.block);
  assert.ok(speed.some(row => row.label === "Starting HP" && row.from === "68" && row.to === "58" && !row.better));
  assert.deepEqual(relicChanges(worn, worn, opponent.block), []);
});

test("only distinct losing combinations at this gate are restored", () => {
  const gate = gateFor(day, 0);
  assert.deepEqual(readLosses(gate, "0115079"), [1, 5, 7, 9]);
  for (const invalid of ["", "c", "bogus", "1".repeat(13), "abc", "01234!"]) {
    assert.deepEqual(readLosses(gate, invalid), []);
  }
  assert.deepEqual(readLosses(gateFor(day, 1), "01579"), [1]);
});

test("shared loadouts reproduce a complete score and reject losses, extra gates and cooling items", () => {
  const picks = [0, 9, 11, 0, 2];
  const code = encodeRun(picks);
  assert.deepEqual(readRun(day, code), { picks, score: 727, splits: [156, 339, 460, 599, 727] });
  assert.equal(trialUrl(day, picks), "#/trials?day=2026-03-15&rival=09b02");
  for (const invalid of ["", "c", "00", "1", "09b020", "0e1", "11", "-1"]) assert.equal(readRun(day, invalid), null);
  assert.equal(trialDay(day), day);
  for (const invalid of ["2001-02-29", "2099-12-31", null, "nonsense"]) assert.equal(trialDay(invalid), today());
});

test("a stale trial keeps other tabs’ marks without granting the same reward twice", () => {
  const before = mergeTrialMarks("02", () => "1234");
  assert.equal(before, "01234");
  assert.equal(winMark(before, 3), before);
  assert.equal(winMark(before, 6), "012346");
  assert.equal(mergeTrialMarks("02", () => "bad save"), "02");
  assert.equal(mergeTrialMarks("", () => "333"), "3");
});

test("duplicate wins give one mark, and a full set changes only the winning hero’s look", () => {
  let marks = "";
  for (const [i, champ] of CHAMPIONS.entries()) {
    const base = champ.genome.slice();
    const preview = mantleSkin(i);
    assert.deepEqual(champ.genome, base);
    for (let j = 0; j < RELICS.length; j++) {
      assert.deepEqual(trialSkin(marks, i), champ.genome);
      const pick = choice(i, j);
      marks = winMark(marks, pick);
      assert.equal(winMark(marks, pick), marks);
      assert.equal(marksFor(marks, i).filter(Boolean).length, j + 1);
    }
    assert.notDeepEqual(preview, base);
    assert.deepEqual(trialSkin(marks, i), preview);
    assert.deepEqual(block(trialSkin(marks, i), 12), block(champ.genome, 12));
  }
  assert.equal(marks.length, 12);
});
