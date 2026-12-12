import assert from "node:assert/strict";
import { test } from "node:test";
import { K, block } from "../../engine/fight.ts";
import { GENOME_BYTES } from "../../engine/genome.ts";
import { huntGrowth, huntProgression } from "./hunt-growth.ts";

const genome = new Uint8Array(GENOME_BYTES);
const threshold = (level: number) => BigInt(level * level * K.LEVEL_DIV);

test("a new hunter sees the stats of the level actually used in combat", () => {
  const forecast = huntGrowth(genome, 0n, 100n)!;
  assert.equal(forecast.target, 2);
  assert.equal(forecast.gains.length, 7);
  for (const gain of forecast.gains) {
    assert.equal(gain.from, block(genome, 0)[gain.stat]);
    assert.equal(gain.to, block(genome, 2)[gain.stat]);
  }
});

test("growth skips levels where rounded stats stay flat and stops at the level cap", () => {
  assert.deepEqual(block(genome, 32), block(genome, 33));
  assert.equal(huntGrowth(genome, threshold(32) - 100n, 100n)?.target, 32);
  assert.equal(huntGrowth(genome, threshold(32), 100n)?.target, 34);
  assert.equal(huntGrowth(genome, threshold(33) - 50n, 100n)?.target, 34);
  assert.equal(huntGrowth(genome, threshold(K.LEVEL_CAP) - 10n, 100n)?.target, K.LEVEL_CAP);
  assert.equal(huntGrowth(genome, threshold(K.LEVEL_CAP), 100n), undefined);
});

test("the first hunt credits both levels and starts the next bar at zero", () => {
  assert.deepEqual(huntProgression(genome, 100n, 100n), {
    beforeLevel: 0, level: 2, beforePercent: 0, percent: 0, remaining: 125n,
    growth: huntGrowth(genome, 0n, 100n), earned: true,
  });
  const partial = huntProgression(genome, 25n, 100n);
  assert.equal(partial.beforeLevel, 0);
  assert.equal(partial.beforePercent, 0);
  assert.equal(partial.level, 1);
  assert.equal(partial.growth?.target, 2);
  assert.equal(partial.earned, false);
});

test("each bar measures its own level and only actual stat changes count as earned", () => {
  const same = huntProgression(genome, 399n, 100n);
  assert.equal(same.beforeLevel, 3);
  assert.equal(same.level, 3);
  assert.equal(same.beforePercent, 100 * 74 / 175);
  assert.equal(same.percent, 100 * 174 / 175);
  assert.equal(same.remaining, 1n);
  assert.equal(same.earned, false);
  const flat = huntProgression(genome, threshold(33), 100n);
  assert.equal(flat.beforeLevel, 32);
  assert.equal(flat.level, 33);
  assert.equal(flat.beforePercent, 100 * 1525 / 1625);
  assert.equal(flat.percent, 0);
  assert.equal(flat.growth?.target, 34);
  assert.equal(flat.earned, false);
});

test("the last level can grant stats and later hunts leave the bar full", () => {
  const cap = threshold(K.LEVEL_CAP);
  const last = huntProgression(genome, cap + 90n, 100n);
  assert.equal(last.earned, true);
  assert.equal(last.percent, 100);
  assert.equal(last.remaining, null);
  assert.deepEqual(huntProgression(genome, cap + 100n, 100n), {
    beforeLevel: K.LEVEL_CAP, level: K.LEVEL_CAP, beforePercent: 100, percent: 100, remaining: null,
    growth: undefined, earned: false,
  });
});
