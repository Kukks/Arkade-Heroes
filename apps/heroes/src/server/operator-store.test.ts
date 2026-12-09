import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { EMPTY_CONTENT, type OperatorSettings } from "../operator.ts";
import { openOperatorStore } from "./operator-store.ts";

const lanes = new Set(["0", "7"]);
const DAY = 24 * 60 * 60 * 1_000;
const defaultSettings = { revision: 0, preferredLane: null, content: EMPTY_CONTENT };
const draft = {
  revision: 0,
  preferredLane: "7",
  content: {
    lore: "  Long after the harvest\nthere was a vault.  ",
    dungeons: [
      { name: "  Ash Vault ", lore: " Ancient sandstone. ", element: 7, depth: 32 },
      { name: "The Gates", lore: "", element: 0, depth: 0 },
    ],
  },
} satisfies OperatorSettings;

test("settings are isolated by world, preserve valid hunt presets and reject stale edits across connections", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "heroes-operator-"));
  const dbPath = join(dir, "server.db");
  const first = new DatabaseSync(dbPath);
  const second = new DatabaseSync(dbPath);
  t.after(() => {
    first.close();
    second.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const a = openOperatorStore(first, "alpha", lanes);
  const b = openOperatorStore(second, "alpha", lanes);
  const otherWorld = openOperatorStore(second, "beta", lanes);
  assert.deepEqual(a.getSettings(), defaultSettings);
  assert.deepEqual(b.getSettings(), defaultSettings);
  const expected = {
    ...draft, revision: 1,
    content: {
      lore: draft.content.lore.trim(),
      dungeons: draft.content.dungeons.map((d) => ({ ...d, name: d.name.trim(), lore: d.lore.trim() })),
    },
  };
  assert.deepEqual(a.saveSettings(draft), { settings: expected });
  assert.deepEqual(b.getSettings(), expected);
  assert.deepEqual(b.saveSettings(draft), { error: "Settings changed. Refresh before saving again.", status: 409 });
  assert.deepEqual(otherWorld.getSettings(), defaultSettings);
  assert.deepEqual(openOperatorStore(second, "alpha", lanes).getSettings(), expected);
});

test("configuration validates exact fields, supported lanes, lore limits and known dungeon terms", (t) => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const store = openOperatorStore(db, "alpha", lanes);
  const [preset] = draft.content.dungeons;
  for (const invalid of [
    { ...draft, settle: true },
    { ...draft, revision: "0" },
    { ...draft, preferredLane: "8" },
    { ...draft, content: { ...draft.content, script: {} } },
    { ...draft, content: { ...draft.content, lore: "x".repeat(2_401) } },
    { ...draft, content: { lore: "\x00", dungeons: [] } },
    { ...draft, content: { ...draft.content, dungeons: Array.from({ length: 9 }, () => preset) } },
    ...[
      [{ ...preset, name: " " }], [{ ...preset, name: "Two\nlines" }], [{ ...preset, name: "a".repeat(61) }],
      [{ ...preset, lore: "x".repeat(401) }], [{ ...preset, element: 8 }], [{ ...preset, depth: 33 }],
      [{ ...preset, element: 3.5 }], [{ ...preset, depth: -1 }], [{ ...preset, depth: "3" }],
      [{ ...preset, payout: 1 }], [preset, { ...preset, name: " ash vault " }],
    ].map((dungeons) => ({ ...draft, content: { ...draft.content, dungeons } })),
  ]) {
    const saved = store.saveSettings(invalid);
    assert.ok("error" in saved);
    assert.equal(saved.status, 400);
    assert.deepEqual(store.getSettings(), defaultSettings);
  }
});

test("activity deduplicates receipts across collectors, keeps counts per world and reports a rolling window", (t) => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  let time = 100;
  const store = openOperatorStore(db, "alpha", lanes, () => time);
  assert.equal(store.activity().since, 100);
  assert.ok(store.activity().counts.every(({ count }) => count === 0));
  store.record("Summons", "first action");
  store.record("Summons", "first action");
  store.record("Summons", "");
  const restart = openOperatorStore(db, "alpha", lanes, () => time);
  restart.record("Summons", "first action");
  restart.record("Hatches", "first action");
  const otherWorld = openOperatorStore(db, "beta", lanes, () => time);
  otherWorld.record("Summons", "first action");
  assert.equal(restart.activity().counts.find(({ action }) => action === "Summons")?.count, 1);
  assert.equal(otherWorld.activity().counts.find(({ action }) => action === "Hatches")?.count, 0);
  assert.equal(restart.activity().counts.find(({ action }) => action === "Hatches")?.count, 1);
  assert.equal(db.prepare("SELECT count(*) AS total FROM operator_activity WHERE receipt_hash = 'first action'").get()?.total, 0);
  time += DAY;
  assert.equal(restart.activity().since, 100);
  assert.equal(restart.activity().counts.find(({ action }) => action === "Hatches")?.count, 1);
  time++;
  assert.equal(restart.activity().since, 101);
  assert.ok(restart.activity().counts.every(({ count }) => count === 0));
  time += 30 * DAY;
  restart.record("Renewals", "fresh action");
  assert.equal(db.prepare("SELECT count(*) AS total FROM operator_activity WHERE world = 'alpha'").get()?.total, 1);
  assert.equal(restart.activity().counts.find(({ action }) => action === "Renewals")?.count, 1);
});
