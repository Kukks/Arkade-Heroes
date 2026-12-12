import assert from "node:assert/strict";
import test from "node:test";
import { lookCode, readLook } from "./costume.ts";
import { readWardrobe, updateWardrobe, WARDROBE_KEY, WARDROBE_LIMIT } from "./wardrobe.ts";

const first = readLook("22-12-14-0-1-1")!;
const second = { ...first, crestFinish: 0 };
const codes = [lookCode(first), lookCode(second)];

function memory(initial: string | null = null) {
  const values = new Map([[WARDROBE_KEY, initial]]);
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
  };
}

test("the wardrobe keeps only canonical appearance codes, newest first", () => {
  const store = memory();
  const extra = { ...first, serial: 123n, owner: "private" };
  assert.deepEqual(updateWardrobe(extra, true, store).looks, [first]);
  updateWardrobe(second, true, store);
  assert.deepEqual(updateWardrobe(first, true, store).looks, [second, first]);
  assert.equal(store.getItem(WARDROBE_KEY), JSON.stringify([lookCode(second), lookCode(first)]));
  assert.deepEqual(readWardrobe(store), { looks: [second, first], available: true });
  assert.deepEqual(updateWardrobe(first, false, store).looks, [second]);
  assert.deepEqual(updateWardrobe(first, false, store).looks, [second]);
});

test("bad storage records and invalid looks do not hide valid designs or cause a write on read", () => {
  for (const raw of [null, "", "{", "null", "{}", JSON.stringify(codes[0])]) {
    const store = memory(raw);
    assert.deepEqual(readWardrobe(store), { looks: [], available: true });
    assert.equal(store.getItem(WARDROBE_KEY), raw);
  }
  const raw = JSON.stringify([null, first, 3, "22-12-14-00-01-01", "99-0-0-0-0-0", ...codes, ...codes]);
  const store = memory(raw);
  assert.deepEqual(readWardrobe(store).looks, [first, second]);
  updateWardrobe({ ...first, frame: -1 }, true, store);
  assert.equal(store.getItem(WARDROBE_KEY), raw);
});

test("an update reads other tabs' changes and refuses a thirteenth look without replacing any", () => {
  const store = memory();
  const looks = Array.from({ length: WARDROBE_LIMIT }, (_, frame) => ({ ...first, frame }));
  const full = JSON.stringify(looks.map(lookCode));
  assert.deepEqual(readWardrobe(store).looks, []);
  store.setItem(WARDROBE_KEY, full);
  assert.deepEqual(updateWardrobe(first, true, store), { looks, available: true, full: true });
  assert.equal(store.getItem(WARDROBE_KEY), full);
  assert.equal(updateWardrobe(looks[0]!, true, store).full, false);
  updateWardrobe(looks[0]!, false, store);
  assert.deepEqual(updateWardrobe(first, true, store), { looks: [first, ...looks.slice(1)], available: true, full: false });
  assert.deepEqual(readWardrobe(memory(JSON.stringify([...looks.map(lookCode), ...codes]))).looks, looks);
});

test("blocked reads never overwrite storage and failed saves and removals preserve the last readable designs", () => {
  const raw = JSON.stringify([lookCode(first)]);
  const store = memory(raw);
  const fail = (): never => { throw new Error("unavailable"); };
  const blocked = { ...store, getItem: fail };
  assert.deepEqual(readWardrobe(blocked), { looks: [], available: false });
  assert.equal(updateWardrobe(second, true, blocked).available, false);
  const readOnly = { ...store, setItem: fail };
  for (const save of [true, false]) {
    assert.deepEqual(updateWardrobe(save ? second : first, save, readOnly), { looks: [first], available: false, full: false });
  }
  assert.equal(store.getItem(WARDROBE_KEY), raw);
});
