import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { schnorr } from "@noble/curves/secp256k1.js";
import { hex } from "@scure/base";
import { CSVMultisigTapscript } from "@arkade-os/sdk";
import { CATALOG, planManifest } from "../world/genesis.ts";
import { kindId } from "../world/forge.ts";
import { ITEM_FLOOR, NO_ASSET, itemOffer, itemTermsJson, type ItemTerms } from "../world/items.ts";
import { assetIds, openWorld, type Deps } from "../world/world.ts";
import { api } from "./api.ts";
import { openItems } from "./items.ts";
import { openOffers } from "./offers.ts";

const key = schnorr.getPublicKey(new Uint8Array(32).fill(1));
const deps: Deps = {
  operator: { getInfo: async () => ({
    signerPubkey: "02" + hex.encode(key), network: "regtest", unilateralExitDelay: 10n,
    checkpointTapscript: hex.encode(CSVMultisigTapscript.encode({ timelock: { type: "blocks", value: 10n }, pubkeys: [key] }).script),
  }) } as Deps["operator"],
  indexer: {} as Deps["indexer"],
};
const gear = { txid: "12".repeat(32) };
const trophy = "ab".repeat(32) + "0000";
const world = await openWorld(await planManifest(deps, "http://operator", "41".repeat(32), key, [{ seqSupply: 2n, gen0: 2n, treasury: key, price: 10_000n }], 43_200, { trophy, stockWindow: 50_400 }, undefined, undefined, { ...gear, ctrl: kindId(gear, 0), kinds: CATALOG }), deps);
const now = () => Math.floor(Date.now() / 1000);
const item = kindId(gear, 1);
const ask: ItemTerms = {
  giveAsset: item, giveAmount: 3n, wantAsset: NO_ASSET, wantAmount: 0n, wantValue: 2_000n,
  makerKey: schnorr.getPublicKey(new Uint8Array(32).fill(2)), makerProgram: new Uint8Array(32).fill(3), notAfter: BigInt(now() + 3_600),
};
const script = (t: ItemTerms) => hex.encode(itemOffer(world, t).pkScript);
const another = { ...ask, notAfter: ask.notAfter + 1n };
const LATER = now() + 86_400;
const coinRow = (at: string, units: [string, number][], o: { isSpent?: boolean; expiresAt?: number | undefined } = {}) => ({
  outpoint: { txid: "aa".repeat(32), vout: 1 }, amount: "330", script: at, isSpent: o.isSpent ?? false,
  expiresAt: "expiresAt" in o ? (o.expiresAt === undefined ? undefined : String(o.expiresAt)) : String(LATER),
  assets: units.map(([assetId, amount]) => ({ assetId, amount: String(amount) })),
});

/** The API on an item watch, its operator listing a coin of the ask's three units at every address unless `operator` says otherwise. */
function registrar(t: TestContext) {
  const db = new DatabaseSync(":memory:");
  const offers = openOffers(":memory:");
  const items = openItems(db);
  t.after(() => { offers.close(); db.close(); });
  const asked: string[] = [];
  const operator = { rows: (at: string): object[] => [coinRow(at, [[item, 3]])] };
  t.mock.method(globalThis, "fetch", async (input: string) => {
    asked.push(input);
    return Response.json({ vtxos: operator.rows(new URL(input).searchParams.get("scripts") ?? "") });
  });
  const app = api(world, offers, { blockers: () => [], heroes: () => new Map(), stale: () => false }, undefined, undefined, items);
  const post = async (sent: string) => {
    const res = await app.request("/api/items", { method: "POST", headers: { "content-type": "application/json" }, body: sent });
    return { status: res.status, body: (await res.json()) as Record<string, string> };
  };
  const register = (t: ItemTerms, address = itemOffer(world, t).address) => post(JSON.stringify({ ...itemTermsJson(t), address }));
  const listed = async () => ((await (await app.request("/api/items")).json()) as { items: Record<string, unknown>[] }).items;
  return { db, items, register, post, listed, asked, operator };
}

test("a registration is a 402 until the operator lists an unspent coin holding exactly the units the terms give, then it is listed", async (t) => {
  const { items, register, listed, operator } = registrar(t);
  const at = script(ask);
  const unpaid = [[], [coinRow(at, [[item, 2]])], [coinRow(at, [[item, 3], [assetIds("4b".repeat(32)).seq, 1]])], [coinRow(at, [[item, 3]], { isSpent: true })], [coinRow(script(another), [[item, 3]])]];
  for (const rows of unpaid) {
    operator.rows = () => rows;
    assert.equal((await register(ask)).status, 402, JSON.stringify(rows));
  }
  assert.deepEqual(items.all(), []);
  operator.rows = (s) => [coinRow(s, [[item, 3]])];
  assert.deepEqual(await register(ask), { status: 200, body: { address: itemOffer(world, ask).address } });
  assert.deepEqual(await listed(), [{ terms: itemTermsJson(ask), script: at, txid: "aa".repeat(32), vout: "1", value: "330", expiresAt: String(LATER) }]);
});

test("a registration a minute from notAfter, or whose coins are all near expiry, is a 409 and watches nothing", async (t) => {
  // The API reads the clock before fetch. Keep the mocked response on that same second at the exact cutoff.
  const instant = Date.now();
  t.mock.method(Date, "now", () => instant);
  const { items, register, asked, operator } = registrar(t);
  assert.equal((await register({ ...ask, notAfter: BigInt(now() + 60) })).status, 409);
  assert.deepEqual(asked, []);
  operator.rows = (s) => [coinRow(s, [[item, 3]], { expiresAt: now() + ITEM_FLOOR + 60 }), coinRow(s, [[item, 3]], { expiresAt: undefined })];
  assert.equal((await register(ask)).status, 409);
  assert.deepEqual(items.all(), []);
});

test("every refusal of an item registration is a fixed text, read before the operator is asked, that repeats nothing it was sent", async (t) => {
  const { items, post, asked } = registrar(t);
  const mark = "zq".repeat(200);
  const sent = (change: Record<string, unknown>) => JSON.stringify({ ...itemTermsJson(ask), address: itemOffer(world, ask).address, ...change });
  const cases = [
    [`{"giveAsset":"${mark}"`, "body: not JSON"],
    [JSON.stringify([mark]), "body: not an object"],
    [sent({ [mark]: 1 }), "body: an unknown field; a registration has the eight terms and address only"],
    [sent({ makerKey: [mark] }), "makerKey: not a string"],
    [sent({ giveAsset: mark.slice(0, 68) }), "giveAsset: not 34 bytes of lowercase hex"],
    [sent({ wantValue: "1e9" }), "wantValue: not a decimal integer string"],
    [sent({ giveAmount: "0", giveAsset: NO_ASSET }), "an item offer gives or wants units"],
    [sent({ address: mark }), "address: not the item offer these terms make"],
    [sent({ address: itemOffer(world, { ...ask, giveAmount: 4n }).address }), "address: not the item offer these terms make"],
  ] as const;
  for (const [body, error] of cases) assert.deepEqual(await post(body), { status: 400, body: { error } }, body.slice(0, 40));
  assert.deepEqual([asked, items.all()], [[], []]);
});

const sweptCoin = { txid: "bb".repeat(32), vout: 2, value: 330, expiresAt: LATER };

test("an item watch without its coin leaves the listing on the first complete miss and stops being watched on the second", async (t) => {
  const { items, register, listed } = registrar(t);
  const at = script(ask);
  assert.equal((await register(ask)).status, 200);
  items.sweep(new Map([[at, [sweptCoin]]]));
  assert.deepEqual((await listed()).map((l) => [l.txid, l.vout]), [[sweptCoin.txid, "2"]]);
  const missing = new Map([[at, []]]);
  items.sweep(missing);
  assert.deepEqual([await listed(), items.scripts()], [[], [at]]);
  items.sweep(missing);
  assert.deepEqual(items.scripts(), []);
});

test("an item watch whose coin returns needs two fresh complete misses before it is dropped", async (t) => {
  const { items, register, listed } = registrar(t);
  const at = script(ask);
  const missing = new Map([[at, []]]);
  assert.equal((await register(ask)).status, 200);
  items.sweep(missing);
  items.sweep(new Map([[at, [sweptCoin]]]));
  assert.deepEqual([items.scripts(), (await listed()).map((l) => l.txid)], [[at], [sweptCoin.txid]]);
  items.sweep(missing);
  assert.deepEqual(items.scripts(), [at]);
  items.sweep(missing);
  assert.deepEqual(items.scripts(), []);
});

test("a failed item read keeps the listing and watch, and leaves the complete miss count alone", async (t) => {
  const { items, register, listed } = registrar(t);
  const at = script(ask);
  const missing = new Map([[at, []]]);
  assert.equal((await register(ask)).status, 200);
  const before = await listed();
  items.sweep(undefined);
  assert.deepEqual([await listed(), items.scripts()], [before, [at]]);
  items.sweep(missing);
  items.sweep(undefined);
  assert.deepEqual(items.scripts(), [at]);
  items.sweep(missing);
  assert.deepEqual(items.scripts(), []);
});

test("at the item row limit a new offer is a 503 until a second complete miss frees a place it can take", async (t) => {
  const { db, items, register } = registrar(t);
  assert.equal((await register(ask)).status, 200);
  db.prepare(`WITH RECURSIVE seq(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM seq WHERE i < 9999)
    INSERT INTO items SELECT printf('%064x', i), ?, '[]', ? FROM seq`).run(JSON.stringify(itemTermsJson(ask)), Date.now());
  const at = script(ask);
  const missing = new Map(items.scripts().map((s) => [s, s === at ? [] : [{ ...sweptCoin, txid: s }]]));
  const full = { status: 503, body: { error: "every item offer watch is taken" } };
  assert.deepEqual(await register(another), full);
  assert.equal((await register(ask)).status, 200);
  items.sweep(missing);
  assert.deepEqual(await register(another), full);
  items.sweep(missing);
  assert.equal((await register(another)).status, 200);
  assert.equal(items.scripts().length, 10_000);
  assert.equal(items.scripts().includes(at), false);
  assert.equal(items.scripts().includes(script(another)), true);
});

test("a registration giving or wanting an asset other than this world's items and TROPHY is a 400, read before the operator is asked", async (t) => {
  const { items, register, asked } = registrar(t);
  const foreign = assetIds("4b".repeat(32)).seq;
  for (const terms of [{ ...ask, giveAsset: foreign }, { ...ask, giveAsset: NO_ASSET, giveAmount: 0n, wantAsset: foreign, wantAmount: 1n }]) {
    assert.deepEqual(await register(terms), { status: 400, body: { error: "giveAsset and wantAsset: this world's items or TROPHY, or none" } });
  }
  assert.deepEqual([asked, items.all()], [[], []]);
  assert.equal((await register({ ...ask, giveAsset: trophy })).status, 402);
});
