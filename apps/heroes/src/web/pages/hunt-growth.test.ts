import assert from "node:assert/strict";
import { test } from "node:test";
import { K, block } from "../../engine/fight.ts";
import { GENOME_BYTES } from "../../engine/genome.ts";
import { huntGrowth } from "./hunt-growth.ts";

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
