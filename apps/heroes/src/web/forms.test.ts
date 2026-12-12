import assert from "node:assert/strict";
import { test } from "node:test";
import { Mode } from "@arkade/packet-state";
import { hero } from "../../test/board-items.ts";
import { COMMON, GENOME_BYTES } from "../engine/genome.ts";
import { formIndex, hiddenParents, rosterForms } from "./forms.ts";
import { FRAMES, lookForGenome } from "./render/foundry/appearance.ts";

function member(id: bigint, body: number, carried = 0, breedsLeft = 1n) {
  const h = hero(id, { breedsLeft });
  const genome = new Uint8Array(GENOME_BYTES);
  genome.set([body, carried]);
  return { ...h, sheet: { ...h.sheet, generation: id - 1n, genome } };
}

test("breeding and the form book share one-based folios and ignore invalid or ambiguous targets", () => {
  for (const i of FRAMES.keys()) assert.equal(formIndex(new URLSearchParams(`form=${i + 1}`)), i);
  for (const q of ["", "form=0", "form=01", "form=49", "form=-1", "form=2.3", "form=1&form=2", "form=1a"]) {
    assert.equal(formIndex(new URLSearchParams(q)), undefined, q);
  }
});

test("the book follows the rendered body for every allele, including variants that wrap to common", () => {
  const all = Array.from({ length: 256 }, (_, i) => member(BigInt(i + 1), i));
  const book = rosterForms(all);
  assert.equal(book.size, FRAMES.length);
  for (const h of all) assert.ok(book.get(lookForGenome(h.sheet.genome).frame)?.includes(h));
});

test("duplicate bodies keep every hero, exclude eggs and disappear when the last hero leaves", () => {
  const egg = hero(9n, { mode: Mode.EGG });
  const first = member(1n, 2), second = member(2n, COMMON + 2);
  assert.deepEqual([...rosterForms([first, egg, second])], [[2, [first, second]]]);
  assert.deepEqual([...rosterForms([egg, second])], [[2, [second]]]);
  assert.equal(rosterForms([egg]).size, 0);
});

test("hidden forms only suggest a ready parent with uses left and never increase collection progress", () => {
  const spent = member(1n, 5, 255, 0n), resting = member(2n, 5, 255), ready = member(3n, 5, 255);
  const heroes = [spent, resting, ready];
  assert.deepEqual([...hiddenParents(heroes, h => h !== resting)], [[47, ready]]);
  assert.deepEqual([...rosterForms(heroes).keys()], [5]);
  assert.equal(hiddenParents([spent, resting], h => h !== resting).size, 0);
});
