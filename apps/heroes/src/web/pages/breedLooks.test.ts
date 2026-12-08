import assert from "node:assert/strict";
import { test } from "node:test";
import { mix } from "../../engine/breed.ts";
import { GENOME_BYTES } from "../../engine/genome.ts";
import { lookForGenome } from "../render/foundry/appearance.ts";
import { sampleOffspringLooks } from "./breedLooks.ts";

test("breeding artwork examples have distinct appearances and are actual engine outcomes", () => {
  const sire = Uint8Array.from({ length: GENOME_BYTES }, (_, i) => (i * 13 + 19) % 52);
  const dam = Uint8Array.from({ length: GENOME_BYTES }, (_, i) => (i * 43 + 22) % 52);
  const generation = 4;
  const kin = true;
  const examples = sampleOffspringLooks(sire, dam, generation, kin);
  const seed = new Uint8Array(GENOME_BYTES);
  const valid = new Set<string>();
  for (let i = 0; i < 64; i++) {
    seed[0] = i;
    valid.add(mix(seed, sire, dam, generation, kin).genome.toString());
  }
  assert.equal(examples.length, 4);
  assert.equal(new Set(examples.map(({ look }) => Object.values(look).join("-"))).size, 4);
  assert.deepEqual(examples, sampleOffspringLooks(sire, dam, generation, kin));
  for (const { genome, look } of examples) {
    assert.ok(valid.has(genome.toString()));
    assert.deepEqual(look, lookForGenome(genome));
  }
});
