import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Worker } from "node:worker_threads";
import { schnorr } from "@noble/curves/secp256k1.js";
import { bech32m, hex } from "@scure/base";
import { offerNearFloor } from "../world/actions.ts";
import { encodeDestination, signCard } from "../world/card.ts";
import { OFFER_FLOOR } from "../world/kernel.ts";
import type { World } from "../world/world.ts";
import { OFFER_READ_MS, api } from "./api.ts";
import { openBoards } from "./boards.ts";
import { LOCK_WAIT_MS, openOffers } from "./offers.ts";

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
  const operator = { status: 200, hang: false, rows: (script: string): object[] => [coinRow(script, 1_330)] };
  t.mock.method(globalThis, "fetch", async (input: string) => {
    asked.push(input);
    if (operator.hang) return new Promise<never>(() => {});
    const script = new URL(input).searchParams.get("scripts") ?? "";
    return operator.status === 200 ? Response.json({ vtxos: operator.rows(script) }) : new Response("down", { status: operator.status });
  });
  const app = api(world, offers, { blockers: () => [], heroes: () => new Map(), stale: () => false });
  const post = async (sent: string) => {
    const res = await app.request("/api/offers", { method: "POST", headers: { "content-type": "application/json" }, body: sent });
    const body: unknown = (res.headers.get("content-type") ?? "").includes("json") ? await res.json() : await res.text();
    return { status: res.status, body: body as Record<string, string> };
  };
  const register = (destination: string, lane: string) => post(JSON.stringify({ destination, lane }));
  return { offers, register, post, path, asked, operator };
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

test("a registration is held to the boards' 1,024-byte body limit, and its refusal never repeats the destination it was given", async (t) => {
  const offers = openOffers(":memory:");
  t.after(() => offers.close());
  const app = api(world, offers, { blockers: () => [], heroes: () => new Map(), stale: () => false }, openBoards(new DatabaseSync(":memory:"), world));
  const post = (path: string, body: string) => app.request(path, { method: "POST", headers: { "content-type": "application/json" }, body });
  const board = await post("/api/orders", JSON.stringify({ order: "A".repeat(1_100) }));
  const res = await post("/api/offers", JSON.stringify({ destination: "hero1" + "q".repeat(4_000_000), lane: "0" }));
  const answer = await res.text();
  assert.deepEqual(
    { board: board.status, offers: res.status, echoesTheDestination: answer.includes("q".repeat(64)), answerUnder1KiB: answer.length < 1_024 },
    { board: 400, offers: 400, echoesTheDestination: false, answerUnder1KiB: true },
  );
});

test("the server does not acknowledge an offer that its own summoner skips as too near expiry, an acknowledgement the page turns into 'you can close this page'", async (t) => {
  const { register, operator } = registrar(t);
  const d = await destination(1);
  const now = Math.floor(Date.now() / 1000);
  const answers: [number, boolean][] = [];
  for (const at of [now + 86_400, now + OFFER_FLOOR, undefined]) {
    operator.rows = (script) => [{ ...coinRow(script, 1_330), expiresAt: at === undefined ? undefined : String(at) }];
    answers.push([(await register(d.text, "0")).status, offerNearFloor({ expiresAt: at }, now)]);
  }
  assert.deepEqual(
    { fresh: answers[0], acknowledgedButSkipped: answers.filter(([status, skipped]) => status === 200 && skipped).length },
    { fresh: [200, false], acknowledgedButSkipped: 0 },
  );
});

test("every refusal of a registration is a fixed text, read before the operator is asked, that repeats nothing it was sent", async (t) => {
  const { offers, post, asked } = registrar(t);
  const d = await destination(1);
  const mark = "zq".repeat(200);
  const key = schnorr.getPublicKey(new Uint8Array(32).fill(1)), program = schnorr.getPublicKey(new Uint8Array(32).fill(101));
  const strangers = await signCard(world.worldId, program, async (m) => schnorr.sign(m, new Uint8Array(32).fill(2), new Uint8Array(32)));
  const sent = (destination: unknown, lane: unknown = "0") => JSON.stringify({ destination, lane });
  const notHero = "destination: not a hero destination with a payout card its key signed";
  const cases = [
    [`{"destination":"${mark}"`, "body: not JSON"],
    [JSON.stringify([mark]), "body: not an object"],
    [JSON.stringify({ destination: d.text, lane: "0", [mark]: 1 }), "body: an unknown field; a registration has destination and lane only"],
    [sent([mark]), "destination: not a string"],
    [sent(d.text, mark), "lane: not a decimal integer string"],
    [sent(d.text, "9".repeat(400)), "lane: no such lane in this world"],
    [sent("hero1" + mark), notHero],
    [sent(bech32m.encode("zq".repeat(40), bech32m.decode(d.text as `${string}1${string}`, false).words, false)), notHero],
    [sent(bech32m.encode("hero", bech32m.toWords(new Uint8Array(100)), false)), notHero],
    [sent(encodeDestination({ key, program, card: strangers })), notHero],
  ] as const;
  for (const [body, error] of cases) assert.deepEqual(await post(body), { status: 400, body: { error } }, body.slice(0, 40));
  assert.deepEqual([asked, offers.all()], [[], []]);
});

test("every refusal of a hero read is a fixed text that repeats nothing it was sent", async (t) => {
  const offers = openOffers(":memory:");
  t.after(() => offers.close());
  const app = api(world, offers, { blockers: () => [], heroes: () => new Map(), stale: () => false });
  const mark = "zq".repeat(200);
  const cases = [
    [`/api/heroes?${mark}=1`, 400, "an unknown query parameter; owner is the only one"],
    [`/api/heroes?owner=${"ab".repeat(32)}&${mark}`, 400, "an unknown query parameter; owner is the only one"],
    ["/api/heroes", 400, "owner is required"],
    [`/api/heroes?owner=${mark}`, 400, "owner: not 32 bytes of lowercase hex"],
    [`/api/heroes/${mark}`, 400, "serial: not a decimal integer"],
    [`/api/heroes/${"9".repeat(400)}`, 404, "no live hero has this serial"],
  ] as const;
  for (const [path, status, error] of cases) {
    const res = await app.request(path);
    assert.deepEqual({ status: res.status, body: await res.json() }, { status, body: { error } }, path.slice(0, 40));
  }
});

test("a registration whose paid coins are all within OFFER_FLOOR plus a minute of expiry, or of unknown expiry, is a 409 and watches nothing; a fresher coin beside them is accepted", async (t) => {
  const { offers, register, operator } = registrar(t);
  const d = await destination(1);
  const left = (s?: number) => ({ ...coinRow(d.script, 1_330), expiresAt: s === undefined ? undefined : String(Math.floor(Date.now() / 1000) + s) });
  operator.rows = () => [left(OFFER_FLOOR + 60), left()];
  const error = "the coin at this destination's offer address is too near expiry to summon with; take it back, then pay again";
  assert.deepEqual(await register(d.text, "0"), { status: 409, body: { error } });
  assert.deepEqual(offers.all(), []);
  operator.rows = () => [left(OFFER_FLOOR + 60), left(OFFER_FLOOR + 120)];
  assert.equal((await register(d.text, "0")).status, 200);
  assert.equal(offers.all().length, 1);
});

test("a coin listing still unanswered at OFFER_READ_MS gets a 503 then, and nothing watched", async (t) => {
  const { offers, register, operator } = registrar(t);
  operator.hang = true;
  const started = performance.now();
  const hung = await register((await destination(1)).text, "0");
  const waited = performance.now() - started;
  assert.deepEqual(hung, { status: 503, body: { error: "the operator's coin listing did not answer; try again" } });
  assert.ok(waited >= OFFER_READ_MS - 50 && waited < OFFER_READ_MS + LOCK_WAIT_MS,`answered after ${waited} ms`);
  assert.deepEqual(offers.all(), []);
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

test("an offer without its coin stays watched after one complete read and is dropped after two", async (t) => {
  const { offers, register } = registrar(t);
  const d = await destination(1);
  assert.equal((await register(d.text, "0")).status, 200);

  offers.sweep([]);
  assert.deepEqual(offers.all().map((r) => r.script), [d.script]);
  offers.sweep([]);
  assert.deepEqual(offers.all(), []);
});

test("a coin seen after one missed read keeps the offer and restarts the miss count", async (t) => {
  const { offers, register } = registrar(t);
  const d = await destination(1);
  assert.equal((await register(d.text, "0")).status, 200);

  offers.sweep([]);
  offers.sweep([d.script]);
  assert.deepEqual(offers.all().map((r) => r.script), [d.script]);
  offers.sweep([]);
  assert.deepEqual(offers.all().map((r) => r.script), [d.script]);
  offers.sweep([]);
  assert.deepEqual(offers.all(), []);
});

test("a failed offer read leaves the watch and its previous miss in place", async (t) => {
  const { offers, register } = registrar(t);
  const d = await destination(1);
  assert.equal((await register(d.text, "0")).status, 200);

  offers.sweep([]);
  offers.sweep(undefined);
  assert.deepEqual(offers.all().map((r) => r.script), [d.script]);
  offers.sweep([]);
  assert.deepEqual(offers.all(), []);
});

test("an offer watch reopened after one miss needs two fresh misses", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "heroes-offers-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "offers.db");
  const script = "ab".repeat(32);
  const first = openOffers(path);
  try {
    assert.equal(first.add({ script, key: "", program: "", card: "", lane: 0n }), undefined);
    first.sweep([]);
    assert.deepEqual(first.all().map((r) => r.script), [script]);
  } finally {
    first.close();
  }

  const reopened = openOffers(path);
  try {
    reopened.sweep([]);
    assert.deepEqual(reopened.all().map((r) => r.script), [script]);
    reopened.sweep([]);
    assert.deepEqual(reopened.all(), []);
  } finally {
    reopened.close();
  }
});

test("an offer registered again during a read needs two misses from reads begun after that registration", async (t) => {
  const now = Date.now();
  t.mock.method(Date, "now", () => now);
  const { offers, register } = registrar(t);
  const d = await destination(1);
  assert.equal((await register(d.text, "0")).status, 200);
  offers.sweep([]);
  const snapshot = offers.snapshot([d.script]);
  assert.equal((await register(d.text, "0")).status, 200);

  offers.sweep([], snapshot);
  offers.sweep([]);
  assert.deepEqual(offers.all().map((r) => r.script), [d.script]);
  offers.sweep([]);
  assert.deepEqual(offers.all(), []);
});

test("at the row limit two complete reads without an offer coin free a place for a new registration", async (t) => {
  const { offers, register, path } = registrar(t, true);
  const gone = await destination(1), next = await destination(2);
  assert.equal((await register(gone.text, "0")).status, 200);
  fill(path, 9_999);
  const seen = offers.all().map((r) => r.script).filter((script) => script !== gone.script);

  offers.sweep(seen);
  assert.equal((await register(next.text, "0")).status, 503);
  offers.sweep(seen);
  assert.equal((await register(next.text, "0")).status, 200);
  assert.deepEqual(new Set(offers.all().map((r) => r.script)), new Set([...seen, next.script]));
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
