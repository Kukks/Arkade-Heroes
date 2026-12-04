import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Worker } from "node:worker_threads";
import { schnorr } from "@noble/curves/secp256k1.js";
import { hex } from "@scure/base";
import { encodeDestination, signCard } from "../world/card.ts";
import type { World } from "../world/world.ts";
import { api } from "./api.ts";
import { openOffers } from "./offers.ts";

const world = {
  worldId: new Uint8Array(32).fill(7),
  manifest: { operator: "http://operator", lanes: [{ id: 0n, price: 1_000n }, { id: 1n, price: 2_000n }] },
  offer: (key: Uint8Array) => ({ address: `offer-${hex.encode(key)}`, pkScript: key }),
} as unknown as World;

async function destination(seed: number) {
  const secret = new Uint8Array(32).fill(seed);
  const key = schnorr.getPublicKey(secret);
  const program = schnorr.getPublicKey(new Uint8Array(32).fill(seed + 100));
  const card = await signCard(world.worldId, program, async (digest) => schnorr.sign(digest, secret, new Uint8Array(32)));
  return { address: `offer-${hex.encode(key)}`, script: hex.encode(key), text: encodeDestination({ key, program, card }) };
}

const coinRow = (script: string, value: number, isSpent = false) =>
  ({ outpoint: { txid: "aa".repeat(32), vout: 0 }, amount: String(value), script, isSpent, expiresAt: "1900000000", assets: [] });

/** The API on an offer database, its operator listing a coin of lane 0's price plus the carrier at every address unless `operator` says otherwise. */
function registrar(t: TestContext, file = false) {
  const dir = file ? mkdtempSync(join(tmpdir(), "heroes-offers-")) : undefined;
  const path = dir ? join(dir, "offers.db") : ":memory:";
  const offers = openOffers(path);
  t.after(() => {
    offers.close();
    if (dir) rmSync(dir, { recursive: true, force: true });
  });
  const asked: string[] = [];
  const operator = { status: 200, rows: (script: string): object[] => [coinRow(script, 1_330)] };
  t.mock.method(globalThis, "fetch", async (input: string) => {
    asked.push(input);
    const script = new URL(input).searchParams.get("scripts") ?? "";
    return operator.status === 200 ? Response.json({ vtxos: operator.rows(script) }) : new Response("down", { status: operator.status });
  });
  const app = api(world, offers, { blockers: () => [], heroes: () => new Map(), stale: () => false });
  const register = async (destination: string, lane: string) => {
    const res = await app.request("/api/offers", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ destination, lane }) });
    const body: unknown = (res.headers.get("content-type") ?? "").includes("json") ? await res.json() : await res.text();
    return { status: res.status, body: body as Record<string, string> };
  };
  return { offers, register, path, asked, operator };
}

function fill(path: string, rows: number) {
  const db = new DatabaseSync(path);
  db.prepare(`WITH RECURSIVE seq(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM seq WHERE i < ?)
    INSERT INTO offers SELECT printf('%064x', i), '', '', '', '0', i FROM seq`).run(rows - 1);
  db.close();
}

test("a second registration of the same destination is idempotent whatever lane it names", async (t) => {
  const { offers, register } = registrar(t);
  const d = await destination(1);
  assert.deepEqual(await register(d.text, "0"), { status: 200, body: { address: d.address, amount: "1330" } });
  const watched = offers.all();
  assert.equal(watched.length, 1);
  assert.deepEqual(await register(d.text, "1"), { status: 200, body: { address: d.address, amount: "2330" } });
  assert.deepEqual(offers.all(), watched);
});

test("a registration is refused, and nothing watched, until the operator lists an unspent coin of a lane's price plus the carrier at the offer address", async (t) => {
  const { offers, register, asked, operator } = registrar(t);
  const d = await destination(1);
  const unpaid = [[], [coinRow(d.script, 1_329)], [coinRow(d.script, 1_000)], [coinRow(d.script, 1_330, true)], [coinRow("51" + d.script.slice(2), 1_330)]];
  for (const rows of unpaid) {
    operator.rows = () => rows;
    const refused = await register(d.text, "0");
    assert.equal(refused.status, 402, JSON.stringify(rows));
    assert.match(refused.body.error!, /no unspent coin of a lane's price/);
    assert.deepEqual(offers.all(), []);
  }
  operator.status = 500;
  const down = await register(d.text, "0");
  assert.equal(down.status, 503);
  assert.match(down.body.error!, /coin listing/);
  assert.deepEqual(offers.all(), []);

  operator.status = 200;
  operator.rows = () => [coinRow(d.script, 1_000), coinRow(d.script, 2_330)];
  assert.deepEqual(await register(d.text, "0"), { status: 200, body: { address: d.address, amount: "1330" } });
  assert.equal(offers.all().length, 1);
  assert.equal(asked.length, unpaid.length + 2);
  for (const url of asked) assert.ok(url.startsWith(`http://operator/v1/indexer/vtxos?scripts=${d.script}&spendableOnly=true&`), url);
});

test("at the row limit a new destination is refused with 503, no watch is removed, and a watched one still registers", async (t) => {
  const { offers, register, path } = registrar(t, true);
  const watched = await destination(1);
  assert.equal((await register(watched.text, "0")).status, 200);
  fill(path, 9_999);

  const refused = await register((await destination(2)).text, "0");
  assert.equal(refused.status, 503);
  assert.match(refused.body.error!, /offer watch/);
  const rows = offers.all().map((r) => r.script);
  assert.equal(rows.length, 10_000);
  assert.ok(rows.includes("0".repeat(64)), "the oldest watch is kept");
  assert.equal((await register(watched.text, "1")).status, 200);
  assert.equal(offers.all().length, 10_000);
});

test("a registration waits out another writer's lock and decides on the rows that writer committed", async (t) => {
  const { offers, register, path } = registrar(t, true);
  fill(path, 9_999);
  // Like the server's own connection, the writer waits to commit while a polling registration holds a read lock for a moment.
  const writer = new Worker(`
    const { DatabaseSync } = require("node:sqlite");
    const { parentPort, workerData } = require("node:worker_threads");
    const db = new DatabaseSync(workerData.path, { timeout: 5_000 });
    db.exec("BEGIN IMMEDIATE");
    db.prepare("INSERT INTO offers VALUES ('ff', '', '', '', '0', 0)").run();
    parentPort.postMessage("locked");
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1_000);
    db.exec("COMMIT");
    db.close();
  `, { eval: true, workerData: { path } });
  const d = await destination(1);
  await once(writer, "message");
  const refused = await register(d.text, "0");
  await once(writer, "exit");
  assert.equal(refused.status, 503, JSON.stringify(refused));
  assert.match(refused.body.error!, /offer watch/, "refused for the other writer's row, not for its lock");
  assert.equal(offers.all().length, 10_000);
});

test("a registration still locked out after 5 s answers 503 and leaves no watch; retried, it is watched", async (t) => {
  const { offers, register, path } = registrar(t, true);
  const d = await destination(1);
  const other = new DatabaseSync(path);
  other.exec("BEGIN IMMEDIATE");
  const started = performance.now();
  const locked = await register(d.text, "0");
  const waited = performance.now() - started;
  other.exec("ROLLBACK");
  other.close();
  assert.equal(locked.status, 503, JSON.stringify(locked));
  assert.match(locked.body.error!, /busy/);
  assert.ok(waited >= 4_500, `gave up after ${waited} ms`);
  assert.deepEqual(offers.all(), []);
  assert.equal((await register(d.text, "0")).status, 200);
  assert.equal(offers.all().length, 1);
});
