import assert from "node:assert/strict";
import { test } from "node:test";
import { COMMON, GENOME_BYTES, Locus } from "../../../engine/genome.ts";
import {
  BODY_PAINTS, CRESTS, CREST_FINISHES, CREST_MOUNTS, FRAMES, FRAME_MOUNTS, MANTLES, MANTLE_PAINTS,
  PORTRAIT_COMBINATIONS, appearanceForAllele, fitCrest, lookForGenome,
} from "./appearance.ts";

test("six independent expressed genes address the entire portrait catalog", () => {
  const axes = [
    ["frame", Locus.BODY, FRAMES], ["mantle", Locus.PATTERN, MANTLES], ["crest", Locus.CREST, CRESTS],
    ["bodyPaint", Locus.PALETTE, BODY_PAINTS], ["mantlePaint", Locus.EYES, MANTLE_PAINTS],
    ["crestFinish", Locus.AURA, CREST_FINISHES],
  ] as const;
  const genome = new Uint8Array(GENOME_BYTES);
  const baseline = lookForGenome(genome);
  assert.equal(PORTRAIT_COMBINATIONS, 28_311_552);
  for (const [axis, locus, options] of axes) {
    for (const [index, option] of options.entries()) {
      genome[2 * locus] = COMMON + index;
      assert.deepEqual(lookForGenome(genome), { ...baseline, [axis]: index });
      assert.equal(appearanceForAllele(locus, COMMON + index), option.name);
    }
    genome[2 * locus] = 0;
  }
  assert.equal(appearanceForAllele(Locus.MIGHT, 0), undefined);
});

test("changes to carried genes and gameplay genes leave a portrait stable", () => {
  const genome = Uint8Array.from({ length: GENOME_BYTES }, (_, i) => i * 7);
  const look = lookForGenome(genome);
  for (let i = 1; i < GENOME_BYTES; i += 2) genome[i] = genome[i]! ^ 0xff;
  for (let i = 2 * Locus.MIGHT; i < GENOME_BYTES; i += 2) genome[i] = genome[i]! ^ 0xff;
  assert.deepEqual(lookForGenome(genome), look);
});

test("every crest clips within the frame width and leaves the visor clear", () => {
  assert.equal(FRAME_MOUNTS.length, FRAMES.length);
  assert.equal(CREST_MOUNTS.length, CRESTS.length);
  for (const frame of FRAME_MOUNTS) for (const crest of CREST_MOUNTS) {
    const fit = fitCrest(frame, crest);
    const scale = fit.size / 64;
    assert.ok(scale > 0);
    assert.ok(fit.left + crest.minX * scale >= 0);
    assert.ok(fit.left + (crest.maxX + 1) * scale <= 64);
    assert.ok(fit.top + crest.minY * scale >= -6.001);
    assert.ok(fit.top + (crest.maxY + 1) * scale <= frame.brow);
    assert.ok(Math.abs(fit.left + (crest.x + .5) * scale - (frame.x + .5)) < 1e-10);
    assert.ok(Math.abs(fit.top + (crest.y + .5) * scale - (frame.y + 1.25)) < 1e-10);
  }
});
