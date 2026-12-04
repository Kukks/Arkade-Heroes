import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { openGraves } from "./graves.ts";

const widest = 2n ** 64n - 1n;

test("a serial one scan saw is a grave once a later scan misses it, newest first; a grave found again leaves the list", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_000 });
  const g = openGraves(new DatabaseSync(":memory:"));
  g.note(new Set([1n, 2n, 3n, widest]));
  assert.deepEqual(g.list(), []);
  g.note(new Set([1n, 3n, widest]));
  assert.deepEqual(g.list(), [2n]);
  t.mock.timers.tick(1);
  g.note(new Set([4n]));
  const [a, b, c, d] = g.list();
  assert.deepEqual([[a, b, c].map(String).sort(), d], [["1", "18446744073709551615", "3"], 2n]);
  g.note(new Set([4n, 3n]));
  assert.deepEqual(g.list().slice(2), [2n]);
  assert.deepEqual(g.list().map(String).sort(), ["1", "18446744073709551615", "2"]);
});

test("graves outlive a restart, and a scan that changes nothing takes no write lock", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "heroes-graves-"));
  const path = join(dir, "server.db");
  const first = new DatabaseSync(path);
  openGraves(first).note(new Set([1n, 2n]));
  first.close();
  const db = new DatabaseSync(path);
  const writer = new DatabaseSync(path);
  t.after(() => {
    writer.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const g = openGraves(db);
  writer.exec("BEGIN IMMEDIATE");
  g.note(new Set([2n, 1n]));
  writer.exec("ROLLBACK");
  g.note(new Set([2n]));
  assert.deepEqual(g.list(), [1n]);
});
