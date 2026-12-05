import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Mode } from "@arkade/packet-state";
import { NOW, hero, signedListing, signedOrder, signedStud, world } from "../../test/board-items.ts";
import type { Hero } from "../world/ledger.ts";
import { encodeListing } from "../world/listings.ts";
import { encodeOrder } from "../world/orders.ts";
import { encodeStud } from "../world/stud.ts";
import { moduleAt, moduleMap, type Derived } from "../world/world.ts";
import { api } from "./api.ts";
import { openBoards } from "./boards.ts";
import { openGraves } from "./graves.ts";
import { openOffers } from "./offers.ts";

const byserial = (...hs: Hero[]) => new Map(hs.map((h) => [h.serial, h]));

function boards(hs: Hero[], path = ":memory:") {
  const db = new DatabaseSync(path);
  const heroes = byserial(...hs);
  return { db, b: openBoards(db, world), heroOf: (s: bigint) => heroes.get(s) };
}

test("a checked post is listed, and a hero's next post replaces its last on each board", () => {
  const [h, g] = [hero(1n), hero(2n)];
  const { b, heroOf } = boards([h, g]);
  const first = encodeOrder(signedOrder(h)), other = encodeOrder(signedOrder(g)), second = encodeOrder(signedOrder(h, { stake: 0n }));
  for (const text of [first, other, second]) assert.equal(b.postOrder(text, heroOf, NOW), undefined);
  assert.deepEqual(b.orders(), [second, other]);
  const stud = encodeStud(signedStud(h)), cheaper = encodeStud(signedStud(h, { studFee: 0n }));
  for (const text of [stud, cheaper]) assert.equal(b.postStud(text, heroOf, NOW), undefined);
  assert.deepEqual(b.studs(), [cheaper]);
});

test("a death match order posts, lists and survives a prune like a duel order", () => {
  const h = hero(1n);
  const { b, heroOf } = boards([h]);
  const text = encodeOrder(signedOrder(h, { module: world.deathMatch.pkScript.slice(2), death: 1n }));
  assert.equal(b.postOrder(text, heroOf, NOW), undefined);
  b.prune(byserial(h), NOW);
  assert.deepEqual(b.orders(), [text]);
});

test("a closing module keeps its posted order through pruning and refuses a fresh post by id", () => {
  const h = hero(1n), other = hero(2n);
  const { db, b, heroOf } = boards([h, other]);
  const posted = encodeOrder(signedOrder(h)), module = world.duel.pkScript.slice(2);
  assert.equal(b.postOrder(posted, heroOf, NOW), undefined);
  const duel = moduleAt(world, module) as Derived;
  const closing = openBoards(db, { ...world, modules: moduleMap([...world.modules.values()].map((m) =>
    m === duel ? { ...duel, status: "closing" } : m)) });
  closing.prune(byserial(h, other), NOW);
  assert.deepEqual(closing.orders(), [posted]);
  assert.deepEqual(closing.postOrder(encodeOrder(signedOrder(other)), heroOf, NOW), {
    status: 400, error: "duel.1: closing modules take no new orders",
  });
  db.close();
});

test("a refused post is a 400 whose fixed text never quotes it, and the listed item stays", () => {
  const h = hero(1n);
  const { b, heroOf } = boards([h]);
  const good = encodeOrder(signedOrder(h));
  assert.equal(b.postOrder(good, heroOf, NOW), undefined);
  const cases: [string, RegExp][] = [
    [encodeOrder({ ...signedOrder(h), stake: 0n }), /^duel\.1: the orderer's owner did not sign this order$/],
    [encodeOrder(signedOrder(hero(3n))), /^no live hero has this serial$/],
    [encodeOrder(signedOrder(h, { expiry: NOW })), /^duel\.1: the order expired$/],
    [good.slice(0, -1) + "!", /^not an encoded order$/],
    [encodeStud(signedStud(h)), /^not an encoded order$/],
  ];
  for (const [text, why] of cases) {
    const r = b.postOrder(text, heroOf, NOW);
    assert.equal(r?.status, 400, text);
    assert.match(r.error, why);
    assert.ok(!r.error.includes(text));
  }
  assert.match(b.postStud(encodeStud({ ...signedStud(h), studFee: 0n }), heroOf, NOW)!.error, /^the sire's owner did not sign this offer$/);
  assert.deepEqual([b.orders(), b.studs()], [[good], []]);
});

test("a full board refuses a new hero's post with 503 and evicts nothing, while a listed hero still replaces its post", () => {
  const [h, g] = [hero(1n), hero(2n)];
  const { db, b, heroOf } = boards([h, g]);
  assert.equal(b.postOrder(encodeOrder(signedOrder(h)), heroOf, NOW), undefined);
  db.exec("WITH RECURSIVE seq(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM seq WHERE i < 9999) INSERT INTO orders SELECT 'x' || i, 'x' FROM seq");
  assert.deepEqual(b.postOrder(encodeOrder(signedOrder(g)), heroOf, NOW), { status: 503, error: "the orders board is full" });
  const replaced = encodeOrder(signedOrder(h, { stake: 0n }));
  assert.equal(b.postOrder(replaced, heroOf, NOW), undefined);
  assert.equal(b.orders().length, 10_000);
  assert.equal(b.orders()[0], replaced);
  assert.equal(b.postStud(encodeStud(signedStud(g)), heroOf, NOW), undefined);
});

test("an item whose hero one prune lacks stays, the next prune that lacks it too drops it, and a prune that finds the hero starts over", () => {
  const [h, g] = [hero(1n), hero(2n)];
  const { b, heroOf } = boards([h, g]);
  const order = encodeOrder(signedOrder(h)), stud = encodeStud(signedStud(h));
  assert.equal(b.postOrder(order, heroOf, NOW), undefined);
  assert.equal(b.postStud(stud, heroOf, NOW), undefined);
  const items = () => [b.orders(), b.studs()];
  b.prune(byserial(g), NOW);
  assert.deepEqual(items(), [[order], [stud]]);
  b.prune(byserial(h, g), NOW);
  b.prune(byserial(g), NOW);
  assert.deepEqual(items(), [[order], [stud]]);
  b.prune(byserial(g), NOW);
  assert.deepEqual(items(), [[], []]);
});

test("a prune drops each item its hero no longer honours, two running drop each item whose hero both lack, and a prune takes no write lock when nothing moved", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "heroes-boards-"));
  const heroes = [1n, 2n, 3n, 4n, 5n, 6n].map((m) => hero(m));
  const { db, b, heroOf } = boards(heroes, join(dir, "server.db"));
  const writer = new DatabaseSync(join(dir, "server.db"));
  t.after(() => {
    writer.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const orders = new Map(heroes.map((h) => [h, encodeOrder(signedOrder(h))]));
  const studs = new Map(heroes.map((h) => [h, encodeStud(signedStud(h))]));
  for (const h of heroes) {
    assert.equal(b.postOrder(orders.get(h)!, heroOf, NOW), undefined);
    assert.equal(b.postStud(studs.get(h)!, heroOf, NOW), undefined);
  }
  const [kept, absent, bumped, busy, back, spent] = heroes as [Hero, Hero, Hero, Hero, Hero, Hero];
  const at = (h: Hero, state: Record<string, bigint>) => ({ ...h, state: { ...h.state, ...state } });
  const after = byserial(kept, at(bumped, { epoch: 1n }), at(busy, { mode: Mode.SESSION }), at(back, { sessionNonce: 1n }), at(spent, { breedsLeft: 0n }));
  b.prune(after, NOW);
  assert.deepEqual(b.orders(), [kept, absent, spent].map((h) => orders.get(h)));
  assert.deepEqual(b.studs(), [kept, absent, busy, back].map((h) => studs.get(h)));
  b.prune(after, NOW);
  assert.deepEqual(b.orders(), [kept, spent].map((h) => orders.get(h)));
  assert.deepEqual(b.studs(), [kept, busy, back].map((h) => studs.get(h)));
  writer.exec("BEGIN IMMEDIATE");
  b.prune(after, NOW);
  writer.exec("ROLLBACK");
  b.prune(after, NOW + 600n);
  assert.deepEqual([b.orders(), b.studs()], [[], []]);
});

test("a listing is listed and replaced by its hero's next, a stud offer posted as one is refused, and a prune drops it once its hero is not idle, its epoch moved or it expired", () => {
  const heroes = [1n, 2n, 3n, 4n].map((m) => hero(m));
  const [kept, bumped, busy, egg] = heroes as [Hero, Hero, Hero, Hero];
  const { b, heroOf } = boards(heroes);
  const cheaper = encodeListing(signedListing(kept, { price: 30_000n }));
  assert.equal(b.postListing(cheaper, heroOf, NOW), undefined);
  assert.deepEqual(b.listings(), [cheaper]);
  assert.deepEqual(b.postListing(encodeStud(signedStud(bumped)), heroOf, NOW), { status: 400, error: "the hero's owner did not sign this listing" });
  const texts = new Map(heroes.map((h) => [h, encodeListing(signedListing(h))]));
  for (const text of texts.values()) assert.equal(b.postListing(text, heroOf, NOW), undefined);
  assert.deepEqual(b.listings(), [...texts.values()]);
  const at = (h: Hero, state: Record<string, bigint>) => ({ ...h, state: { ...h.state, ...state } });
  b.prune(byserial(kept, at(bumped, { epoch: 1n }), at(busy, { mode: Mode.SESSION }), at(egg, { mode: Mode.EGG })), NOW);
  assert.deepEqual(b.listings(), [texts.get(kept)]);
  b.prune(byserial(kept), NOW + 600n);
  assert.deepEqual(b.listings(), []);
});

test("the listing routes: a post is 200 and listed, and a listing its owner did not sign or a body without it is 400 with fixed text", async (t) => {
  const db = new DatabaseSync(":memory:");
  const offers = openOffers(":memory:");
  t.after(() => {
    offers.close();
    db.close();
  });
  const h = hero(1n);
  const app = api(world, offers, { blockers: () => [], heroes: () => byserial(h), stale: () => false }, openBoards(db, world));
  const call = async (path: string, body?: string) => {
    const res = await app.request(path, body === undefined ? {} : { method: "POST", headers: { "content-type": "application/json" }, body });
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };
  const notAfter = BigInt(Math.floor(Date.now() / 1000)) + 600n;
  const listing = encodeListing(signedListing(h, { notAfter }));
  assert.deepEqual(await call("/api/listings", JSON.stringify({ listing })), { status: 200, body: { ok: true } });
  assert.deepEqual(await call("/api/listings"), { status: 200, body: { listings: [listing] } });
  const forged = encodeListing({ ...signedListing(h, { notAfter }), price: 1_000n });
  assert.deepEqual(await call("/api/listings", JSON.stringify({ listing: forged })), { status: 400, body: { error: "the hero's owner did not sign this listing" } });
  assert.deepEqual(await call("/api/listings", JSON.stringify({ stud: listing })), { status: 400, body: { error: "body: an object whose one field, listing, is a string" } });
  assert.deepEqual((await call("/api/listings")).body, { listings: [listing] });
});

test("the routes: a post is 200 and listed, a refusal or a malformed or oversized body is 400 with fixed text, and graves list newest first", async (t) => {
  const db = new DatabaseSync(":memory:");
  const offers = openOffers(":memory:");
  t.after(() => {
    offers.close();
    db.close();
  });
  const h = hero(1n);
  const graves = openGraves(db);
  const app = api(world, offers, { blockers: () => [], heroes: () => byserial(h), stale: () => false }, openBoards(db, world), graves);
  const call = async (path: string, body?: string) => {
    const res = await app.request(path, body === undefined ? {} : { method: "POST", headers: { "content-type": "application/json" }, body });
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };
  const expiry = BigInt(Math.floor(Date.now() / 1000)) + 600n;
  const order = encodeOrder(signedOrder(h, { expiry }));
  const stud = encodeStud(signedStud(h, { expiry }));
  assert.deepEqual(await call("/api/orders", JSON.stringify({ order })), { status: 200, body: { ok: true } });
  assert.deepEqual(await call("/api/studs", JSON.stringify({ stud })), { status: 200, body: { ok: true } });
  assert.deepEqual(await call("/api/orders"), { status: 200, body: { orders: [order] } });
  assert.deepEqual(await call("/api/studs"), { status: 200, body: { studs: [stud] } });
  const forged = encodeOrder({ ...signedOrder(h, { expiry }), stake: 0n });
  const refusals = {
    forged: [JSON.stringify({ order: forged }), /did not sign/],
    json: ["{", /^body: not JSON$/],
    field: [JSON.stringify({ stud: order }), /one field, order/],
    extra: [JSON.stringify({ order, note: "x" }), /one field, order/],
    number: [JSON.stringify({ order: 5 }), /one field, order/],
    oversized: [JSON.stringify({ order: "A".repeat(1_100) }), /^body: over 1024 bytes$/],
  } as const;
  for (const [name, [body, why]] of Object.entries(refusals)) {
    const r = await call("/api/orders", body);
    assert.equal(r.status, 400, name);
    assert.match(String(r.body.error), why, name);
    assert.ok(!String(r.body.error).includes(forged), name);
  }
  assert.deepEqual((await call("/api/orders")).body, { orders: [order] });
  t.mock.timers.enable({ apis: ["Date"], now: 1_000 });
  graves.note(new Set([1n, 2n, 3n]));
  graves.note(new Set([1n, 3n]));
  t.mock.timers.tick(1);
  graves.note(new Set([3n]));
  assert.deepEqual(await call("/api/graves"), { status: 200, body: { graves: ["1", "2"] } });
});
