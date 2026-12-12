import assert from "node:assert/strict";
import test from "node:test";
import { FRAMES } from "./render/foundry/appearance.ts";
import { readShowcase, showcaseHref } from "./showcase.ts";

const look = { frame: 47, bodyPaint: 12, mantle: 14, mantlePaint: 0, crest: 1, crestFinish: 1 };
const code = "47-12-14-0-1-1";
const read = (href: string) => readShowcase(new URLSearchParams(href.split("?")[1]));

test("a showcase shares distinct bodies in index order and only the featured cosmetics", () => {
  const featured = { ...look, serial: 4294967303n, genome: "hidden", wallet: "private" };
  const href = showcaseHref([47, 0, 32, 0, 31, 47], featured);
  assert.equal(href, `#/showcase?book=800180000001&look=${code}`);
  assert.deepEqual(read(href), { frames: [0, 31, 32, 47], look });
});

test("each single form and the complete 48-form book round-trip", () => {
  for (const frame of FRAMES.keys()) {
    const featured = { ...look, frame };
    assert.deepEqual(read(showcaseHref([frame], featured)), { frames: [frame], look: featured });
  }
  const all = showcaseHref(FRAMES.keys(), look);
  assert.equal(all, `#/showcase?book=ffffffffffff&look=${code}`);
  assert.deepEqual(read(all), { frames: [...FRAMES.keys()], look });
});

test("sharing rejects invalid frames, empty books and looks outside the book", () => {
  for (const bad of [-1, 0.5, 48, NaN, Infinity]) assert.throws(() => showcaseHref([47, bad], look), RangeError);
  assert.throws(() => showcaseHref([], look), RangeError);
  assert.throws(() => showcaseHref([0], look), RangeError);
  assert.throws(() => showcaseHref([47], { ...look, crest: 99 }), RangeError);
});

test("a guest link must have one canonical book and one matching canonical look", () => {
  const book = "800000000000";
  const valid = `book=${book}&look=${code}`;
  for (const bad of [
    "", `book=${book}`, `look=${code}`, `${valid}&hero=1`, `${valid}&look=${code}`, `${valid}&book=${book}`,
    `book=${book}&book=${book}`, `look=${code}&look=${code}`,
    ...["", "0", "000000000000", "000000000001", "80000000000", "1000000000000", "FFFFFFFFFFFF", "80000000000g"]
      .map(value => `book=${value}&look=${code}`),
    ...["", "47", "48-0-0-0-0-0", "47-0-0-0-0-99", "47-01-0-0-0-0", code + "%0a"].map(value => `book=${book}&look=${value}`),
  ]) assert.equal(readShowcase(new URLSearchParams(bad)), undefined, bad);
});
