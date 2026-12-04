import { test } from "node:test";
import assert from "node:assert/strict";
import { absorb, absorbBounded, breedsOf, childGeneration, cooldownOf, kinOf, mix } from "./breed.ts";
import vectors from "./breed.vectors.json" with { type: "json" };
import { Locus, expressed } from "./genome.ts";

const bytes = (hex: string) => new Uint8Array(Buffer.from(hex, "hex"));
const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");

test("inheritance and absorption reproduce all 40 fixed vectors", () => {
  assert.equal(vectors.length, 40);
  for (const [index, vector] of vectors.entries()) {
    const seed = bytes(vector.seed);
    const dead = bytes(vector.dead);
    const { genome } = mix(seed, bytes(vector.sire), bytes(vector.dam), vector.generation, vector.kin);
    const vitality = expressed(genome, Locus.VITALITY);
    const absorbed = absorb(seed, genome, dead, vector.chance);
    const context = `vector ${index + 1}`;
    assert.equal(hex(genome), vector.child, `${context} child`);
    assert.equal(breedsOf(vitality, vector.generation), vector.breeds, `${context} breeds`);
    assert.equal(cooldownOf(vitality, vector.generation), vector.cooldown, `${context} cooldown`);
    assert.equal(hex(absorbed), vector.absorbed, `${context} absorbed`);
    assert.equal(absorbBounded(genome, absorbed, dead), vector.bounded, `${context} bound`);
  }
});

test("kinship counts identity, either parent, and nonzero shared parents", () => {
  const founder = { serial: 1n, sire: 0n, dam: 0n };
  const otherFounder = { serial: 2n, sire: 0n, dam: 0n };
  const child = { serial: 3n, sire: 1n, dam: 2n };
  const sibling = { serial: 4n, sire: 5n, dam: 1n };
  assert.equal(kinOf(founder, founder), 1);
  assert.equal(kinOf(founder, otherFounder), 0);
  assert.equal(kinOf(founder, child), 1);
  assert.equal(kinOf(child, otherFounder), 1);
  assert.equal(kinOf(child, sibling), 1);
});

test("a child advances past the older parent up to the generation limit", () => {
  assert.equal(childGeneration(6, 2), 7);
  assert.equal(childGeneration(2, 6), 7);
  assert.equal(childGeneration(65534, 65534), 65535);
  assert.equal(childGeneration(65535, 1), 65535);
});
