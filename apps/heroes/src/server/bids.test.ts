import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { schnorr } from "@noble/curves/secp256k1.js";
import { concatBytes } from "@noble/hashes/utils.js";
import { hex } from "@scure/base";
import { encodeDestination, signCard } from "../world/card.ts";
import { BASE, bidTerms } from "../world/kernel.ts";
import type { World } from "../world/world.ts";
import { api } from "./api.ts";
import { openBids, openOffers } from "./offers.ts";

const RENEW_WINDOW = 43_200;
const world = {
  worldId: new Uint8Array(32).fill(7),
  manifest: { operator: "http://operator", lanes: [], renewWindow: RENEW_WINDOW },
  buyOffer: (bid: Uint8Array, key: Uint8Array) => ({ address: `bid-${hex.encode(bid)}`, pkScript: concatBytes(key, bid) }),
} as unknown as World;

const serial = BASE + 5n;
const terms = (over: Record<string, string> = {}) => ({ serial: String(serial), maxPrice: "50000", notAfter: "1900000000", ...over });

async function buyer(seed: number) {
  const secret = new Uint8Array(32).fill(seed);
  const key = schnorr.getPublicKey(secret);
  const program = schnorr.getPublicKey(new Uint8Array(32).fill(seed + 100));
  const card = await signCard(world.worldId, program, async (digest) => schnorr.sign(digest, secret, new Uint8Array(32)));
  const scriptOf = (maxPrice = 50_000n) => hex.encode(concatBytes(key, bidTerms(serial, maxPrice, 1_900_000_000n)));
  return { key, program, card, text: encodeDestination({ key, program, card }), scriptOf };
}

const coinRow = (script: string, value: number, left: number | null = 86_400, isSpent = false) => ({
  outpoint: { txid: "aa".repeat(32), vout: 0 }, amount: String(value), script, isSpent, assets: [],
  expiresAt: left === null ? undefined : String(Math.floor(Date.now() / 1000) + left),
});

/** The API with a bid watch, its operator listing a coin of the default bid's maximum plus the carrier at every address unless `operator` says otherwise. */
function registrar(t: TestContext) {
  const db = new DatabaseSync(":memory:");
  const offers = openOffers(":memory:");
  const bids = openBids(db);
  t.after(() => {
    offers.close();
    db.close();
  });
  const asked: string[] = [];
  const operator = { status: 200, rows: (script: string): object[] => [coinRow(script, 50_330)] };
  t.mock.method(globalThis, "fetch", async (input: string) => {
    asked.push(input);
    const script = new URL(input).searchParams.get("scripts") ?? "";
    return operator.status === 200 ? Response.json({ vtxos: operator.rows(script) }) : new Response("down", { status: operator.status });
  });
  const app = api(world, offers, { blockers: () => [], heroes: () => new Map(), stale: () => false }, undefined, undefined, undefined, bids);
  const post = async (sent: string) => {
    const res = await app.request("/api/bids", { method: "POST", headers: { "content-type": "application/json" }, body: sent });
    return { status: res.status, body: (await res.json()) as Record<string, string> };
  };
  const register = (destination: string, over?: Record<string, string>) => post(JSON.stringify({ destination, ...terms(over) }));
  return { db, bids, register, post, asked, operator };
}

test("a paid bid is watched under the script its terms make, once however often it registers, and answers its address and amount", async (t) => {
  const { bids, register } = registrar(t);
  const b = await buyer(1);
  const answer = { status: 200, body: { address: `bid-${hex.encode(bidTerms(serial, 50_000n, 1_900_000_000n))}`, amount: "50330" } };
  assert.deepEqual(await register(b.text), answer);
  assert.deepEqual(await register(b.text), answer);
  assert.deepEqual(bids.all(), [{
    script: b.scriptOf(), serial, maxPrice: 50_000n, notAfter: 1_900_000_000n, key: hex.encode(b.key), program: hex.encode(b.program), card: hex.encode(b.card),
  }]);
});

test("a bid is refused, and nothing watched, until the operator lists an unspent coin of at least its maximum plus the carrier at its address", async (t) => {
  const { bids, register, operator } = registrar(t);
  const b = await buyer(1);
  const unpaid = [[], [coinRow(b.scriptOf(), 50_329)], [coinRow(b.scriptOf(), 50_330, 86_400, true)], [coinRow(b.scriptOf(49_999n), 50_330)]];
  for (const rows of unpaid) {
    operator.rows = () => rows;
    const refused = await register(b.text);
    assert.equal(refused.status, 402, JSON.stringify(rows));
    assert.match(refused.body.error!, /no unspent coin of at least the bid's maximum plus the carrier/);
  }
  operator.status = 500;
  assert.deepEqual(await register(b.text), { status: 503, body: { error: "the operator's coin listing did not answer; try again" } });
  assert.deepEqual(bids.all(), []);
  operator.status = 200;
  operator.rows = () => [coinRow(b.scriptOf(), 90_000)];
  assert.equal((await register(b.text)).status, 200);
});

test("a bid whose paid coins all expire within the hero's renewal window, or at an unknown time, is a 409 and watches nothing; a fresher coin beside them is accepted", async (t) => {
  const { bids, register, operator } = registrar(t);
  const b = await buyer(1);
  t.mock.timers.enable({ apis: ["Date"], now: 1_800_000_000_000 });
  operator.rows = (script) => [coinRow(script, 50_330, RENEW_WINDOW - 1), coinRow(script, 50_330, null)];
  assert.deepEqual(await register(b.text), {
    status: 409, body: { error: "every coin at this bid's address expires within the hero's renewal window; take it back, then pay again" },
  });
  assert.deepEqual(bids.all(), []);
  operator.rows = (script) => [coinRow(script, 50_330, RENEW_WINDOW - 1), coinRow(script, 50_330, RENEW_WINDOW)];
  assert.equal((await register(b.text)).status, 200);
  assert.equal(bids.all().length, 1);
});

test("every refusal of a bid's terms is a fixed text, read before the operator is asked, that repeats nothing it was sent", async (t) => {
  const { bids, post, asked } = registrar(t);
  const b = await buyer(1);
  const mark = "zq".repeat(200);
  const sent = (over: Record<string, unknown>) => JSON.stringify({ destination: b.text, ...terms(), ...over });
  const range = "bid: a hero's serial, a maximum of at least the carrier, and an expiry that fit a bid";
  const cases = [
    [`{"destination":"${mark}"`, "body: not JSON"],
    [JSON.stringify([mark]), "body: not an object"],
    [sent({ [mark]: 1 }), "body: an unknown field; a bid has destination, serial, maxPrice and notAfter only"],
    [sent({ destination: [mark] }), "destination: not a string"],
    [sent({ serial: mark }), "serial: not a decimal integer string"],
    [sent({ maxPrice: "050000" }), "maxPrice: not a decimal integer string"],
    [sent({ notAfter: 1_900_000_000 }), "notAfter: not a decimal integer string"],
    [sent({ serial: String(BASE - 1n) }), range],
    [sent({ serial: "9".repeat(400) }), range],
    [sent({ maxPrice: "329" }), range],
    [sent({ notAfter: String(2n ** 40n) }), range],
    [sent({ notAfter: String(Math.floor(Date.now() / 1000)) }), "notAfter: already passed"],
    [sent({ destination: "hero1" + mark }), "destination: not a hero destination with a payout card its key signed"],
  ] as const;
  for (const [body, error] of cases) assert.deepEqual(await post(body), { status: 400, body: { error } }, body.slice(0, 60));
  assert.deepEqual([asked, bids.all()], [[], []]);
});

test("a bid whose coin is gone stays watched after one complete read and is dropped after two", async (t) => {
  const { bids, register } = registrar(t);
  const b = await buyer(1);
  assert.equal((await register(b.text)).status, 200);
  bids.sweep([]);
  assert.deepEqual(bids.all().map((r) => r.script), [b.scriptOf()]);
  bids.sweep([]);
  assert.deepEqual(bids.all(), []);
});

test("a bid whose coin returns after a missed read stays watched and needs two fresh misses", async (t) => {
  const { bids, register } = registrar(t);
  const b = await buyer(1);
  assert.equal((await register(b.text)).status, 200);
  bids.sweep([]);
  bids.sweep([b.scriptOf()]);
  assert.deepEqual(bids.all().map((r) => r.script), [b.scriptOf()]);
  bids.sweep([]);
  assert.deepEqual(bids.all().map((r) => r.script), [b.scriptOf()]);
  bids.sweep([]);
  assert.deepEqual(bids.all(), []);
});

test("a failed bid read leaves the watch and its previous miss in place", async (t) => {
  const { bids, register } = registrar(t);
  const b = await buyer(1);
  assert.equal((await register(b.text)).status, 200);
  bids.sweep([]);
  bids.sweep(undefined);
  assert.deepEqual(bids.all().map((r) => r.script), [b.scriptOf()]);
  bids.sweep([]);
  assert.deepEqual(bids.all(), []);
});

test("at the bid watch limit two complete misses make room for a new paid bid", async (t) => {
  const { db, bids, register } = registrar(t);
  const b = await buyer(1);
  const newcomer = await buyer(2);
  assert.equal((await register(b.text)).status, 200);
  db.prepare(`WITH RECURSIVE seq(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM seq WHERE i < 9999)
    INSERT INTO bids SELECT printf('%064x', i), ?, '50000', '1900000000', '', '', '', ? FROM seq`).run(String(serial), Date.now());
  const missing = b.scriptOf();
  const present = bids.all().map((r) => r.script).filter((script) => script !== missing);
  bids.sweep(present);
  assert.deepEqual(await register(newcomer.text), { status: 503, body: { error: "every bid watch is taken" } });
  bids.sweep(present);
  assert.equal((await register(newcomer.text)).status, 200);
  const watched = bids.all().map((r) => r.script);
  assert.deepEqual(watched, [...present, newcomer.scriptOf()]);
});
