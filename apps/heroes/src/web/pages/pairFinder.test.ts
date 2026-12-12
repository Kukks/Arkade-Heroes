import assert from "node:assert/strict";
import { test } from "node:test";
import { Mode } from "@arkade/packet-state";
import { hero, NOW } from "../../../test/board-items.ts";
import { listing } from "../../../test/listing.ts";
import { GENOME_BYTES } from "../../engine/genome.ts";
import { CARRIER } from "../../world/kernel.ts";
import type { Hero } from "../../world/ledger.ts";
import { rosterForms } from "../forms.ts";
import { FRAMES } from "../render/foundry/appearance.ts";
import { bodyOdds } from "./bodyOdds.ts";
import { eligibleParents, pairSearch } from "./pairFinder.ts";

const now = Number(NOW), fee = 880n;
const world = listing({ manifest: { renewWindow: 43_200 } });
const cost = Number(fee + 2n * CARRIER);

function parent(id: number, visible = 0, hidden = visible, value = cost): Hero {
  const h = hero(BigInt(id));
  const genome = new Uint8Array(GENOME_BYTES);
  genome.set([visible, hidden]);
  return { ...h, sheet: { ...h.sheet, genome }, coin: { ...h.coin, value, expiresAt: now + 86_400 } };
}

function search(heroes: Hero[], target?: number, owned = new Set(rosterForms(heroes).keys())) {
  const result = pairSearch(world, heroes, owned, fee, now, target).next();
  assert.ok(result.done);
  return result.value;
}

test("ready parents exclude eggs, sessions, spent uses, recovery and renewal", () => {
  const h = parent(1);
  const inactive = [{ mode: Mode.EGG }, { mode: Mode.SESSION }, { breedsLeft: 0n }, { fertileAt: NOW + 1n }]
    .map(state => ({ ...h, state: { ...h.state, ...state } }));
  const renewing = { ...h, coin: { ...h.coin, expiresAt: now + 43_199 } };
  const ready = { ...h, state: { ...h.state, fertileAt: NOW } };
  assert.deepEqual(eligibleParents(world, [...inactive, renewing, ready], now), [ready]);
});

test("a pair is counted once, with the larger purse paying the exact egg and lane cost", () => {
  const short = parent(1, 1, 3, cost - 1), funded = parent(2);
  assert.deepEqual(search([short, parent(3, 0, 0, cost - 1)]), { count: 0, picks: [] });
  const result = search([short, funded, short]);
  assert.equal(result.count, 1);
  assert.deepEqual(result.picks[0]?.pair, { dam: funded, sire: short });
  assert.deepEqual(search([funded, short]), result);
  const rich = parent(3, 0, 0, cost + 1);
  assert.equal(search([funded, rich]).picks[0]?.pair.dam, rich);
});

test("exact hidden-body odds and all missing forms can favor different pairs", () => {
  const a = parent(1, 0, 3), b = parent(2, 1, 3), c = parent(3, 2, 4);
  const heroes = [c, a, b];
  const result = search(heroes, 3);
  const first = result.picks[0]!;
  const odds = bodyOdds(b.sheet.genome as Uint8Array, a.sheet.genome as Uint8Array, 1, false);
  assert.deepEqual(first.pair, { dam: a, sire: b });
  assert.deepEqual(first.odds, odds);
  assert.equal(first.chance, odds[3]);
  assert.equal(first.fresh, 1 - odds[0]! - odds[1]! - odds[2]!);
  const missing = search(heroes, undefined, new Set([0, 1, 2, 3]));
  assert.equal(missing.picks[0]?.pair.sire, c);
  assert.ok(missing.picks.every(p => p.fresh === p.chance));
  assert.deepEqual(search(heroes, 47), { count: 3, picks: [] });
  assert.deepEqual(search(heroes, undefined, new Set(FRAMES.keys())), { count: 3, picks: [] });
});

test("stable ties favor unrelated pairs and the search yields without accumulating every pairing", () => {
  const a = parent(1), b = parent(2), c = parent(3);
  const related = { ...b, sheet: { ...b.sheet, dam: a.serial } };
  const roster = [a, related, c];
  const result = search(roster, undefined, new Set());
  assert.deepEqual(result.picks.map(p => p.kin), [false, false, true]);
  assert.deepEqual(result, search([...roster].reverse(), undefined, new Set()));
  const many = Array.from({ length: 20 }, (_, i) => parent(i + 1));
  const searcher = pairSearch(world, many, new Set([0]), fee, now, undefined);
  assert.equal(searcher.next().done, false);
  assert.equal(searcher.next().done, false);
  const last = searcher.next();
  assert.ok(last.done);
  assert.equal(last.value.count, 190);
  assert.deepEqual(last.value.picks.map(p => p.pair.sire.serial), many.slice(1, 4).map(h => h.serial));
});
