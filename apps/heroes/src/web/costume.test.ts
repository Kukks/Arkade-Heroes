import assert from "node:assert/strict";
import test from "node:test";
import { block } from "../engine/fight.ts";
import { Locus } from "../engine/genome.ts";
import { costumeSkin, lookCode, readLook, trialLook, wearHref } from "./costume.ts";
import {
  BODY_PAINTS, CRESTS, CREST_FINISHES, FRAMES, MANTLE_PAINTS, MANTLES, lookForGenome,
} from "./render/foundry/appearance.ts";
import { CHAMPIONS, GATES, gateFor, points, readRun, trialBattle, trialSkin, trialUrl } from "./trials.ts";

const sizes = [FRAMES, BODY_PAINTS, MANTLES, MANTLE_PAINTS, CRESTS, CREST_FINISHES].map(options => options.length);
const code = "22-12-14-0-1-1";
const look = { frame: 22, bodyPaint: 12, mantle: 14, mantlePaint: 0, crest: 1, crestFinish: 1 };

test("gallery codes retain shape and finish order and reject malformed or ambiguous trial looks", () => {
  assert.equal(lookCode(look), code);
  assert.deepEqual(readLook("22-12-14-00-01-01"), look);
  assert.deepEqual(trialLook(new URLSearchParams(`look=${code}`)), look);
  assert.equal(trialLook(new URLSearchParams(`look=${code}&look=${code}`)), undefined);
  for (const bad of [null, undefined, "", "-1-2-3-4-5-6", "0-0-0-0-0", "0-0-0-0-0-0-0", "000-0-0-0-0-0", code + "\n", code + "&hero=2"]) {
    assert.equal(readLook(bad), undefined);
  }
  for (const [index, limit] of sizes.entries()) {
    assert.equal(readLook(sizes.map((_, i) => i === index ? limit : 0).join("-")), undefined);
  }
});

test("every gallery piece and finish round-trips without changing hidden genes or the champion", () => {
  const base = trialSkin("0123", 0);
  const saved = base.slice();
  for (let i = 0; i < Math.max(...sizes); i++) {
    const raw = sizes.map(n => Math.min(n - 1, i)).join("-");
    const style = readLook(raw)!;
    const skin = costumeSkin(base, style);
    assert.equal(lookCode(lookForGenome(skin)), raw);
    assert.deepEqual(skin.filter((_, n) => n % 2 === 1), base.filter((_, n) => n % 2 === 1));
    assert.deepEqual(skin.slice(2 * Locus.MIGHT), base.slice(2 * Locus.MIGHT));
    assert.deepEqual(base, saved);
  }
  assert.deepEqual(trialSkin("0123", 0), saved);
});

test("all five gates keep their stats, moves and scores for every costumed build", () => {
  for (const index of GATES.keys()) {
    const gate = gateFor("2026-03-15", index);
    const builds = gate.builds.map(build => {
      const genome = costumeSkin(build.genome, look);
      assert.deepEqual(block(genome, build.level), block(build.genome, build.level));
      return { ...build, genome };
    });
    const dressed = { ...gate, builds };
    for (const pick of builds.keys()) {
      assert.deepEqual(trialBattle(dressed, pick).rounds, trialBattle(gate, pick).rounds);
      assert.equal(points(dressed, pick), points(gate, pick));
    }
  }
});

test("links share a champion and appearance alongside the original checked score", () => {
  assert.equal(wearHref("#/trials", look, 0), `#/trials?hero=0&look=${code}`);
  const stale = `#/trials?hero=4294967303&serial=4294967303&genome=${"ab".repeat(32)}&look=0-0-0-0-0-0`;
  assert.equal(wearHref(stale, look, 1), `#/trials?hero=1&look=${code}`);
  const day = "2026-03-15";
  const url = wearHref(trialUrl(day, [0, 9, 11, 0, 2]), look, 2);
  assert.equal(url, `#/trials?day=${day}&rival=09b02&hero=2&look=${code}`);
  const query = new URLSearchParams(url.split("?")[1]);
  assert.deepEqual(trialLook(query), look);
  assert.equal(readRun(day, query.get("rival")!)?.score, 727);
  for (const hero of [-1, 0.1, CHAMPIONS.length, 4294967303]) {
    assert.throws(() => wearHref("#/trials", look, hero), RangeError);
  }
});
