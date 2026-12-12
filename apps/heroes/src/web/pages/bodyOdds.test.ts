import assert from "node:assert/strict";
import { test } from "node:test";
import { mix } from "../../engine/breed.ts";
import { GENOME_BYTES, Locus } from "../../engine/genome.ts";
import { FRAMES, lookForGenome } from "../render/foundry/appearance.ts";
import { bodyOdds, oddsLabel } from "./bodyOdds.ts";

function body(visible: number, hidden = visible) {
  const genome = new Uint8Array(GENOME_BYTES);
  genome.set([visible, hidden], 2 * Locus.BODY);
  return genome;
}

test("frame odds account for all four body bytes exactly, regardless of parent order", () => {
  for (let i = 0; i < 256; i++) {
    const a = body(i, 255 - i), b = body((73 * i) % 256, (117 * i) % 256);
    const generation = i % 14, kin = i % 2 === 0;
    const odds = bodyOdds(a, b, generation, kin);
    assert.equal(odds.length, FRAMES.length);
    assert.ok(odds.every(p => p >= 0 && p <= 1 && Number.isInteger(p * 2 ** 32)));
    assert.equal(odds.reduce((sum, p) => sum + p), 1);
    assert.deepEqual(odds, bodyOdds(b, a, generation, kin));
  }
});

test("equal tiers split evenly, hidden draws take a quarter, and the higher tier wins one flip in eight", () => {
  const tied = bodyOdds(body(4, 5), body(6, 7), 1, false);
  const drift = 3 * 96 / 65536;
  for (const [frame, numerator] of [[4, 3], [5, 1], [6, 3], [7, 1]] as const) {
    assert.equal(tied[frame], (1 - drift) * numerator / 8 + drift * 10 / 256);
  }
  const mixed = bodyOdds(body(11), body(52 + 12), 1, false);
  assert.equal(mixed[11]! - mixed[12]!, (7 / 8 - 1 / 8) * (1 - 3 / 256));
});

test("awakening keeps the visible frame, primal starts at 11, and kin doubles the capped rate", () => {
  const same = (generation: number, kin = false) => bodyOdds(body(24), body(24), generation, kin);
  assert.equal(same(4)[24], 9 * 160 / 65536);
  assert.equal(same(5)[24], 11 * 112 / 65536);
  assert.equal(same(10)[47], 0);
  const primal = 23 / 65536;
  assert.equal(same(11)[24], primal * (112 + 5 / 256));
  assert.equal(same(65535, true)[47], 2 * primal * 5 / 256);
  assert.equal(same(11)[15]! - same(11)[16]!, primal / 256);
});

test("drift wraps surplus common variants and legendary ascension clamps to the last frame", () => {
  const common = bodyOdds(body(8), body(8), 3, false);
  assert.equal(common[0], 7 * 96 * (5 + 5 + 4) / 256 ** 3);
  const legendary = bodyOdds(body(210), body(210), 10, false);
  assert.equal(legendary[47], 21 * (112 * 256 + 96 * 5) / 256 ** 3);
  assert.equal(legendary[15]! - legendary[16]!, 21 * 96 / 256 ** 3);
});

test("fixed engine rolls track the forecast for mixed tiers and hidden body variants", () => {
  const a = body(78, 210), b = body(50, 93);
  const odds = bodyOdds(a, b, 11, true);
  const counts = FRAMES.map(() => 0);
  const seed = new Uint8Array(GENOME_BYTES);
  const samples = 4096;
  for (let i = 0; i < samples; i++) {
    seed[0] = i & 255;
    seed[1] = i >> 8;
    const { genome } = mix(seed, a, b, 11, true);
    counts[lookForGenome(genome).frame]!++;
  }
  for (const [i, p] of odds.entries()) {
    const spread = Math.sqrt(samples * p * (1 - p));
    assert.ok(Math.abs(counts[i]! - samples * p) <= 6 * spread + 1, FRAMES[i]!.name);
  }
});

test("rounded labels preserve the difference between unlikely, impossible and certain", () => {
  assert.deepEqual([0, 1 / 2 ** 32, 0.001, 0.125, 0.5, 0.999, 1 - 1 / 2 ** 32, 1].map(oddsLabel),
    ["0%", "<0.1%", "0.1%", "12.5%", "50%", "99.9%", ">99.9%", "100%"]);
});
