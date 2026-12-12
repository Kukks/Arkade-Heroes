import assert from "node:assert/strict";
import { test } from "node:test";
import { MAX_DEPTH } from "../../world/wilds.ts";
import { lootOf } from "../panels/hunt.ts";
import { forgeGoal, forgeHref, trophyPlan } from "./forge-goal.ts";

const gear = {
  txid: "ab".repeat(32), ctrl: "ab".repeat(32) + "0000", script: "51",
  kinds: ["Blade", "Ward", "Boots", "Sun Charm"].map((name, i) => ({ name, price: BigInt(8 + i) })),
};

test("the recipe comes from this world and the forge opens with the same hero", () => {
  const query = new URLSearchParams("hero=4294967303&forge=4&price=1&name=Other");
  const goal = forgeGoal(gear, query);
  assert.deepEqual(goal, { kind: 4, name: "Sun Charm", price: 11n });
  assert.equal(forgeHref(goal, 4294967303n), "#/forge?item=4&hero=4294967303");
  assert.equal(forgeGoal(undefined, query), undefined);
  assert.equal(forgeGoal({ ...gear, kinds: gear.kinds.slice(0, 3) }, query), undefined);
});

test("malformed, repeated or absent recipe selections leave the hunt unchanged", () => {
  for (const raw of ["", "forge=", "forge=0", "forge=5", "forge=01", "forge=1.0", "forge=1%20", "forge=2&forge=2", "forge=1&forge=3"]) {
    assert.equal(forgeGoal(gear, new URLSearchParams(raw)), undefined, raw);
  }
});

test("wins round up, while the one-win preview shows all loot and only the remaining shortfall", () => {
  assert.deepEqual(trophyPlan(9n, 0n, 1), { missing: 9n, wins: 3n, after: 4n, left: 5n, targetDepth: 6 });
  assert.deepEqual(trophyPlan(9n, 1n, 1), { missing: 8n, wins: 2n, after: 5n, left: 4n, targetDepth: 5 });
  assert.deepEqual(trophyPlan(9n, 8n, 1), { missing: 1n, wins: 1n, after: 12n, left: 0n, targetDepth: 0 });
  for (const held of [9n, 10n]) {
    assert.deepEqual(trophyPlan(9n, held, 0), { missing: 0n, wins: 0n, after: held + 3n, left: 0n, targetDepth: undefined });
  }
});

test("one-win targets include depth zero and stop at the actual hunt limit", () => {
  for (let d = 0; d <= MAX_DEPTH; d++) {
    assert.equal(trophyPlan(lootOf(d), 0n, 0).targetDepth, d);
  }
  const price = lootOf(MAX_DEPTH) + 1n;
  assert.equal(trophyPlan(price, 0n, MAX_DEPTH).targetDepth, undefined);
  assert.equal(trophyPlan(price, 0n, MAX_DEPTH).wins, 2n);
  assert.equal(trophyPlan(price, 1n, MAX_DEPTH).targetDepth, MAX_DEPTH);
});
