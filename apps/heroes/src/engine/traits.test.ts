import { test } from "node:test";
import assert from "node:assert/strict";
import { sha256 } from "@noble/hashes/sha2.js";
import { COMMON, GENOME_BYTES, LOCI, Locus, gen0Genome } from "./genome.ts";
import { rarity, traits } from "./traits.ts";

const gen0 = (i: number) => gen0Genome(sha256(Uint8Array.of(i)));
const BUILDS = ["might", "vigor", "grace", "wit", "fortune"] as const;

test("a first-generation hero is common everywhere and its builds stay under three quarters", () => {
  for (let i = 0; i < 64; i++) {
    const t = traits(gen0(i));
    for (const tier of [t.stance, t.aura, t.temper, t.affinity.tier, t.pattern.tier, t.eyes.tier, t.crest.tier, t.sigil.tier]) assert.equal(tier, 0);
    for (const k of BUILDS) assert.ok(t[k] >= 0 && t[k] <= 0.75);
    assert.deepEqual(rarity(gen0(i)), { tier: 0, score: LOCI });
  }
});

test("first-generation heroes do not all look alike", () => {
  const seen = new Set<string>();
  for (let i = 0; i < 64; i++) {
    const t = traits(gen0(i));
    seen.add([t.element, t.headShape, t.ears, t.muzzle, t.pattern.form, t.eyes.form, t.crest.form].join());
  }
  assert.ok(seen.size > 56);
});

test("hidden alleles change nothing that is drawn", () => {
  const g = gen0(1);
  const other = g.map((b, i) => (i % 2 === 1 ? 255 - b : b));
  assert.deepEqual(traits(other), traits(g));
  assert.deepEqual(rarity(other), rarity(g));
});

test("a tier raises the grade and keeps the family", () => {
  const base = gen0(2);
  const low = traits(base);
  for (let tier = 1; tier <= 4; tier++) {
    // The legendary tier holds 256 - 4 * COMMON variants; keep the variant inside it.
    const g = base.map((b, i) => (i % 2 === 0 ? tier * COMMON + (b % (256 - 4 * COMMON)) : b));
    const t = traits(g);
    for (const got of [t.stance, t.aura, t.temper, t.affinity.tier, t.pattern.tier, t.eyes.tier, t.crest.tier, t.sigil.tier]) assert.equal(got, tier);
    for (const k of BUILDS) assert.ok(t[k] <= 1 && t[k] >= tier / 16);
    assert.equal(rarity(g).tier, tier);
  }
  const g = base.slice();
  g[2 * Locus.CREST] = base[2 * Locus.CREST]! + 3 * COMMON;
  assert.deepEqual(traits(g).crest, { tier: 3, form: low.crest.form });
});

test("a genome of the wrong length is refused", () => {
  assert.throws(() => traits(new Uint8Array(GENOME_BYTES - 1)), RangeError);
});
