import assert from "node:assert/strict";
import { test } from "node:test";
import { mix } from "../../../engine/breed.ts";
import { COMMON, GENOME_BYTES, Locus, gen0Genome } from "../../../engine/genome.ts";
import {
  BODY_PAINTS, CRESTS, CREST_FINISHES, CREST_MOUNTS, FRAMES, FRAME_MOUNTS, MANTLES, MANTLE_PAINTS,
  PORTRAIT_COMBINATIONS, appearanceForAllele, availablePieceCount, fitCrest, lookForGenome, pieceTier,
} from "./appearance.ts";

test("six independent expressed genes address 226,492,416 portraits", () => {
  const axes = [
    ["frame", Locus.BODY, FRAMES], ["mantle", Locus.PATTERN, MANTLES], ["crest", Locus.CREST, CRESTS],
    ["bodyPaint", Locus.PALETTE, BODY_PAINTS], ["mantlePaint", Locus.EYES, MANTLE_PAINTS],
    ["crestFinish", Locus.AURA, CREST_FINISHES],
  ] as const;
  const genome = new Uint8Array(GENOME_BYTES);
  const baseline = lookForGenome(genome);
  assert.equal(PORTRAIT_COMBINATIONS, 226_492_416);
  for (const [axis, locus, options] of axes) {
    for (const [index, option] of options.entries()) {
      const allele = 4 * COMMON + index;
      genome[2 * locus] = allele;
      assert.deepEqual(lookForGenome(genome), { ...baseline, [axis]: index });
      assert.equal(appearanceForAllele(locus, allele), option.name);
    }
    genome[2 * locus] = 0;
  }
  assert.equal(appearanceForAllele(Locus.MIGHT, 0), undefined);
});

test("founders can express every Common piece and only Common pieces", () => {
  const found = new Set<number>();
  for (let byte = 0; byte <= 255; byte++) {
    const { frame, mantle, crest } = lookForGenome(gen0Genome(new Uint8Array(GENOME_BYTES).fill(byte)));
    assert.ok([frame, mantle, crest].every((index) => pieceTier(index) === 0));
    found.add(frame);
  }
  assert.equal(found.size, 24);
});

test("each piece's own expressed tier unlocks six fixed slots per rarity step", () => {
  const axes = [["frame", Locus.BODY, FRAMES], ["mantle", Locus.PATTERN, MANTLES], ["crest", Locus.CREST, CRESTS]] as const;
  const slots = [24, 30, 36, 42, 48];
  for (const [tier, unlocked] of slots.entries()) {
    assert.equal(availablePieceCount(tier), unlocked);
    for (let index = slots[tier - 1] ?? 0; index < unlocked; index++) {
      assert.equal(pieceTier(index), tier);
    }
    for (const [axis, locus, options] of axes) {
      const genome = new Uint8Array(GENOME_BYTES);
      genome[2 * Locus.MIGHT] = 255;
      genome[2 * locus + 1] = 255;
      const shown = new Set<number>();
      const range = tier === 4 ? 48 : COMMON;
      for (let variant = 0; variant < range; variant++) {
        const allele = tier * COMMON + variant;
        genome[2 * locus] = allele;
        const look = lookForGenome(genome);
        const index = variant < unlocked ? variant : variant % 24;
        assert.equal(look[axis], index);
        assert.ok(pieceTier(index) <= tier);
        assert.equal(appearanceForAllele(locus, allele), options[index]?.name);
        assert.ok(axes.every(([other]) => other === axis || pieceTier(look[other]) === 0));
        shown.add(index);
      }
      assert.equal(shown.size, unlocked);
    }
  }
});

test("changes to carried genes and gameplay genes leave a portrait stable", () => {
  const genome = Uint8Array.from({ length: GENOME_BYTES }, (_, i) => i * 7);
  const look = lookForGenome(genome);
  for (let i = 1; i < GENOME_BYTES; i += 2) genome[i] = genome[i]! ^ 0xff;
  for (let i = 2 * Locus.MIGHT; i < GENOME_BYTES; i += 2) genome[i] = genome[i]! ^ 0xff;
  assert.deepEqual(lookForGenome(genome), look);
});

test("breeding ascension unlocks the selected piece on that layer", () => {
  const parent = gen0Genome(new Uint8Array(GENOME_BYTES).fill(24));
  const seed = new Uint8Array(GENOME_BYTES);
  seed[0] = 169;
  const { genome, events } = mix(seed, parent, parent, 1, false);
  assert.equal(lookForGenome(parent).frame, 0);
  assert.equal(events[Locus.BODY]?.kind, "ascension");
  assert.deepEqual(lookForGenome(genome), { ...lookForGenome(parent), frame: 24 });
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
