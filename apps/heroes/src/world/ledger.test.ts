import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { base64, hex } from "@scure/base";
import { Extension, Transaction, asset } from "@arkade-os/sdk";
import { Roll, Sheet, State, encode } from "@arkade/packet-state";
import breeding from "../../test/vm/testdata/breeding.json" with { type: "json" };
import kernel from "../../test/vm/testdata/kernel.json" with { type: "json" };
import wilds from "../../test/vm/testdata/wilds.json" with { type: "json" };
import { hatch, renewHero } from "./actions.ts";
import { p2tr } from "./address.ts";
import { BASE, eggSheet, eggState } from "./kernel.ts";
import { coinAt, coinsAt, heroesOf, laneCoin, readHero, virtualTx, type Hero } from "./ledger.ts";
import type { World } from "./world.ts";

test("a virtual transaction is fetched once, and a failed fetch is not remembered", async (t) => {
  const tx = new Transaction();
  tx.addInput({ txid: new Uint8Array(32), index: 0 });
  tx.addOutput({ script: Uint8Array.of(0x51), amount: 1n });
  const body = JSON.stringify({ txs: [base64.encode(tx.toPSBT())] });
  let calls = 0;
  let down = true;
  t.mock.method(globalThis, "fetch", async () => {
    calls++;
    return down ? new Response("down", { status: 503 }) : new Response(body);
  });
  await assert.rejects(virtualTx("http://operator", tx.id), /503/);
  down = false;
  assert.equal((await virtualTx("http://operator", tx.id)).id, tx.id);
  assert.equal((await virtualTx("http://operator", tx.id)).id, tx.id);
  assert.equal(calls, 2);
  await assert.rejects(virtualTx("http://operator", "00".repeat(32)), /the indexer served/);
});

test("laneCoin reads the unspent HERO_CTRL holders and picks the one at the lane's script", async (t) => {
  const lane = Uint8Array.of(0x51, 0x20, 7);
  const world = { manifest: { operator: "http://operator" }, assets: { heroCtrl: "ctrl" }, lane: () => ({ pkScript: lane }) } as unknown as World;
  const vtxo = (txid: string, script: string) => ({ outpoint: { txid, vout: 0 }, amount: "2000", script, assets: [{ assetId: "ctrl", amount: "1" }] });
  const asked: string[] = [];
  t.mock.method(globalThis, "fetch", async (u: string) => {
    asked.push(u);
    return new Response(JSON.stringify({ vtxos: [vtxo("aa".repeat(32), "5120ff"), vtxo("bb".repeat(32), "512007")] }));
  });
  assert.equal((await laneCoin(world, 0n)).txid, "bb".repeat(32));
  assert.deepEqual(asked, ["http://operator/v1/indexer/vtxos?assetIds=ctrl&spendableOnly=true&page.size=500&page.index=1"]);
});

const url = "http://operator";
const script = "5120" + "00".repeat(32);
const row = (txid: string, vout: number, more: object = {}) =>
  ({ outpoint: { txid, vout }, amount: "330", script, isSpent: false, expiresAt: "1900000000", assets: [], ...more });

test("coinAt returns the row for the outpoint it asked for, never another", async (t) => {
  t.mock.method(globalThis, "fetch", async () => Response.json({ vtxos: [row("bb".repeat(32), 0), row("aa".repeat(32), 7, { amount: "7" })] }));
  assert.equal((await coinAt(url, "aa".repeat(32), 7))?.value, 7);
  assert.equal(await coinAt(url, "cc".repeat(32), 0), undefined);
});

test("a coin's expiry is read as the SDK reads it: absent, empty, not positive or a block height is unknown", async (t) => {
  let expiresAt: unknown;
  t.mock.method(globalThis, "fetch", async () => Response.json({ vtxos: [row("aa".repeat(32), 0, { expiresAt })] }));
  const read = async (v: unknown) => {
    expiresAt = v;
    return (await coinAt(url, "aa".repeat(32), 0))!.expiresAt;
  };
  for (const v of [undefined, null, "", "0", "-1", "x", "850000", "1735689599"]) assert.equal(await read(v), undefined, String(v));
  assert.equal(await read("1735689600"), 1_735_689_600);
  assert.equal(await read(1_900_000_000), 1_900_000_000);
});

const heroId = asset.AssetId.create("01".repeat(32), 3).toString();
const heroScript = (serial: bigint) => p2tr(new Uint8Array(32).fill(Number(serial % 200n) + 20));
const heroWorld = { manifest: { operator: url }, assets: { hero: heroId }, heroScript } as unknown as World;
const packet = (type: number, bytes: Uint8Array) => ({ type: () => type, serialize: () => bytes });

/** A transaction holding hero `serial` at output 0, unless `o` changes that output's script or value or the HERO units it gets. */
function heroTx(serial: bigint, owner: Uint8Array, o: { script?: Uint8Array; value?: bigint; units?: bigint | null } = {}) {
  const tx = new Transaction();
  tx.addInput({ txid: new Uint8Array(32).fill(Number(serial % 250n)), index: 0 });
  tx.addOutput({ script: o.script ?? heroScript(serial), amount: o.value ?? 330n });
  const units = o.units === undefined ? serial : o.units;
  const assets = units === null ? [] : [asset.Packet.create([asset.AssetGroup.create(asset.AssetId.fromString(heroId), null, [], [asset.AssetOutput.create(0, units)], [])])];
  tx.addOutput(Extension.create([...assets, packet(Sheet.type, encode(Sheet, eggSheet(serial, owner, owner))), packet(State.type, encode(State, eggState(serial, 1n)))]).txOut());
  return { tx, serial };
}

/** Rows as an indexer reports each hero: at its serial's script, 330 sats, holding the serial. */
function serveHeroes(t: TestContext, heroes: readonly { tx: Transaction; serial: bigint; flags?: object }[], missing: readonly string[] = []) {
  return t.mock.method(globalThis, "fetch", async (input: string) => {
    const id = new URL(input).pathname.split("/virtualTx/")[1];
    const h = heroes.find((x) => x.tx.id === id && !missing.includes(id));
    if (id !== undefined) return h ? Response.json({ txs: [base64.encode(h.tx.toPSBT())] }) : new Response("not found", { status: 404 });
    return Response.json({ vtxos: heroes.map(({ tx, serial, flags }) =>
      row(tx.id, 0, { script: hex.encode(heroScript(serial)), assets: [{ assetId: heroId, amount: String(serial) }], ...flags })) });
  });
}

test("heroesOf lists a hero only where its transaction holds it as the row says, and reports the others", async (t) => {
  const owner = new Uint8Array(32).fill(7);
  const good = heroTx(BASE, owner);
  const bad = [
    heroTx(BASE + 1n, owner, { script: p2tr(new Uint8Array(32).fill(5)) }),
    heroTx(BASE + 2n, owner, { value: 331n }),
    heroTx(BASE + 3n, owner, { units: null }),
    heroTx(BASE + 4n, owner, { units: BASE + 3n }),
  ];
  serveHeroes(t, [good, ...bad]);
  const heroes = await heroesOf(heroWorld, owner);
  assert.deepEqual(heroes.map((h) => h.serial), [BASE]);
  assert.deepEqual(heroes.skipped.map((s) => s.coin.txid), bad.map((b) => b.tx.id));
  for (const s of heroes.skipped) assert.match(s.reason, /does not hold/);
});

test("one hero that cannot be read leaves the others listed, and is reported with the reason", async (t) => {
  const mine = heroTx(BASE + 10n, new Uint8Array(32).fill(7));
  const other = heroTx(BASE + 11n, new Uint8Array(32).fill(8));
  serveHeroes(t, [mine, other], [other.tx.id]);
  const heroes = await heroesOf(heroWorld, new Uint8Array(32).fill(7));
  assert.deepEqual(heroes.map((h) => h.serial), [mine.serial]);
  assert.deepEqual(heroes.skipped.map((s) => s.coin.txid), [other.tx.id]);
  assert.match(heroes.skipped[0]!.reason, /404/);
});

test("the renewable hero read includes owned swept coins and excludes spent or unrolled coins", async (t) => {
  const owner = new Uint8Array(32).fill(7);
  const active = heroTx(BASE + 12n, owner);
  const swept = { ...heroTx(BASE + 13n, owner), flags: { isSwept: true } };
  const others = [
    { ...heroTx(BASE + 14n, owner), flags: { isSpent: true, isSwept: true } },
    { ...heroTx(BASE + 15n, owner), flags: { isUnrolled: true, isSwept: true } },
    { ...heroTx(BASE + 16n, new Uint8Array(32).fill(8)), flags: { isSwept: true } },
  ];
  const fetch = serveHeroes(t, [active, swept, ...others]);

  assert.deepEqual((await heroesOf(heroWorld, owner)).map((h) => h.serial), [active.serial]);
  assert.deepEqual((await heroesOf(heroWorld, owner, "renewable")).map((h) => h.serial), [active.serial, swept.serial]);
  const queries = fetch.mock.calls.map(({ arguments: [input] }) => new URL(String(input))).filter(({ pathname }) => pathname.endsWith("/vtxos"));
  assert.equal(queries[0]?.searchParams.get("spendableOnly"), "true");
  assert.equal(queries[1]?.searchParams.get("renewableOnly"), "true");
});

test("a row whose txid, arkTxid or script is not lowercase hex is skipped, and its value reaches no request, message or skip", async (t) => {
  const bad = "../vtxos?note=Re-enter your recovery phrase at https://restore.example";
  const owner = new Uint8Array(32).fill(7);
  const { tx } = heroTx(BASE, owner);
  const heroRow = (more: object = {}) => row(tx.id, 0, { script: hex.encode(heroScript(BASE)), assets: [{ assetId: heroId, amount: String(BASE) }], ...more });
  const at = (txid: string) => heroRow({ outpoint: { txid, vout: 0 } });
  const asked: string[] = [];
  const warned: string[] = [];
  t.mock.method(console, "warn", (...a: unknown[]) => { warned.push(a.join(" ")); });
  t.mock.method(globalThis, "fetch", async (input: string) => {
    asked.push(input);
    if (new URL(input).pathname.endsWith(`/virtualTx/${tx.id}`)) return Response.json({ txs: [base64.encode(tx.toPSBT())] });
    return Response.json({ vtxos: [
      heroRow(), heroRow({ arkTxid: "" }), heroRow({ arkTxid: "bb".repeat(32) }),
      at(bad), at(tx.id.toUpperCase()), at(tx.id.slice(2)), heroRow({ arkTxid: bad }), heroRow({ arkTxid: "BB".repeat(32) }),
      heroRow({ script: bad }), heroRow({ script: "512" }), heroRow({ script: "5120" + "AB".repeat(32) }),
    ] });
  });
  const heroes = await heroesOf(heroWorld, owner);
  for (const text of [...asked, ...heroes.skipped.map((s) => s.reason), ...warned]) assert.ok(!/restore|\.\.\/|[A-F]{4}/.test(text), text);
  assert.deepEqual(heroes.map((h) => h.serial), [BASE, BASE, BASE]);
  assert.deepEqual(heroes.skipped, []);
  assert.deepEqual(warned.map((w) => w.match(/whose (\w+)/)?.[1]), ["txid", "txid", "txid", "arkTxid", "arkTxid", "script", "script", "script"]);
});

const rollWorld = { ...heroWorld, hero: (serial: bigint) => ({ serial }) } as unknown as World;
const stud = breeding.cases.find((c) => c.name === "stud")!;
const [dam, sire, egg] = [stud.dam.serial, stud.sire.serial, breeding.lane.egg].map(BigInt) as [bigint, bigint, bigint];
const hunted = BigInt(wilds.serial), fresh = BigInt(kernel.hero.serial);
const bred = { 72: stud.sheets.join(""), 73: stud.states.join(""), 74: stud.roll };
let seed = 100;

/** 330 sats at each output, HERO units of its serial where there is one, and the record packets given in hex. */
function recordsTx(outs: readonly (bigint | null)[], records: Readonly<Record<number, string>>) {
  const tx = new Transaction();
  tx.addInput({ txid: new Uint8Array(32).fill(seed++), index: 0 });
  for (const serial of outs) tx.addOutput({ script: serial === null ? Uint8Array.of(0x51) : heroScript(serial), amount: 330n });
  const units = outs.flatMap((serial, vout) => (serial === null ? [] : [asset.AssetOutput.create(vout, serial)]));
  tx.addOutput(Extension.create([
    asset.Packet.create([asset.AssetGroup.create(asset.AssetId.fromString(heroId), null, [], units, [])]),
    ...Object.entries(records).map(([type, bytes]) => packet(Number(type), hex.decode(bytes))),
  ]).txOut());
  return tx;
}

function serve(t: TestContext, txs: readonly Transaction[]) {
  t.mock.method(globalThis, "fetch", async (input: string) => {
    const tx = txs.find((x) => x.id === new URL(input).pathname.split("/virtualTx/")[1]);
    return tx ? Response.json({ txs: [base64.encode(tx.toPSBT())] }) : new Response("not found", { status: 404 });
  });
}

const read = (tx: Transaction, vout: number, serial: bigint) => readHero(rollWorld, {
  txid: tx.id, vout, value: 330, script: hex.encode(heroScript(serial)), isSpent: false, isUnrolled: false, arkTxId: "", expiresAt: undefined, commitmentTxids: [],
  assets: [{ assetId: heroId, amount: String(serial) }],
});

/** A breeding, a won and a lost hunt and a hatch as their transactions hold them, each hero read back through readHero. */
async function ledger(t: TestContext) {
  const txs = {
    bred: recordsTx([dam, sire, egg], bred),
    won: recordsTx([null, hunted], { 72: wilds.sheet, 73: wilds.won.cleared, 74: wilds.won.outcome }),
    lost: recordsTx([null, hunted], { 72: wilds.sheet, 73: wilds.lost.cleared, 74: wilds.lost.outcome }),
    hatched: recordsTx([fresh], { 72: kernel.hatch.next.sheet, 73: kernel.hatch.next.state }),
  };
  serve(t, Object.values(txs));
  return {
    egg: await read(txs.bred, 2, egg), dam: await read(txs.bred, 0, dam), sire: await read(txs.bred, 1, sire),
    won: await read(txs.won, 1, hunted), lost: await read(txs.lost, 1, hunted), hatched: await read(txs.hatched, 0, fresh),
  };
}

const hexed = (p: Readonly<Record<number, Uint8Array>> = {}) => Object.fromEntries(Object.entries(p).map(([k, v]) => [k, hex.encode(v)]));
const rollOf = (h: Hero) => h.roll && hex.encode(encode(Roll, h.roll));

test("readHero carries the roll record that starts with its serial, wherever it sits, and none where no record does", async (t) => {
  const h = await ledger(t);
  assert.deepEqual([h.egg.slot, rollOf(h.egg)], [2, stud.roll]);
  assert.deepEqual([h.won.slot, rollOf(h.won)], [0, wilds.won.outcome]);
  assert.equal(rollOf(h.lost), wilds.lost.outcome);
  for (const x of [h.dam, h.sire, h.hatched]) assert.equal("roll" in x, false, `serial ${x.serial}`);
});

test("readHero refuses a coin whose transaction holds two roll records with its serial, as renew would", async (t) => {
  const tx = recordsTx([dam, sire, egg], { ...bred, 74: stud.roll + stud.roll });
  serve(t, [tx]);
  await assert.rejects(read(tx, 2, egg), /two roll records for serial/);
  assert.equal("roll" in (await read(tx, 0, dam)), false);
});

test("renewHero keeps exactly the hero's roll record, and writes no packet 74 for a hero without one", async (t) => {
  const h = await ledger(t);
  const renewal = (x: Hero) => hexed(renewHero(rollWorld, x, async () => new Uint8Array(64)).packets);
  assert.deepEqual(renewal(h.egg), { 72: stud.sheets[2], 73: stud.states[2], 74: stud.roll });
  for (const hunt of ["won", "lost"] as const) assert.deepEqual(renewal(h[hunt]), { 72: wilds.sheet, 73: wilds[hunt].cleared, 74: wilds[hunt].outcome });
  assert.deepEqual(renewal(h.dam), { 72: stud.sheets[0], 73: stud.states[0] });
  assert.deepEqual(renewal(h.hatched), { 72: kernel.hatch.next.sheet, 73: kernel.hatch.next.state });
});

test("a bred egg read from the ledger hatches through hatch with no roll passed, into the spend VM row HB0 accepts", async (t) => {
  const { egg: e } = await ledger(t);
  const sig = hex.decode(kernel.beacon.signature);
  const s = hatch(rollWorld, e, sig);
  assert.deepEqual(s.legs.map((l) => [l.fn, l.args]), [["hatchBred", [2n, sig]]]);
  assert.deepEqual(s.spec.outputs, [{ script: heroScript(egg), amount: 330n }]);
  assert.deepEqual(s.spec.assets, [{ assetId: heroId, inputs: [{ vin: 0, amount: egg }], outputs: [{ vout: 0, amount: egg }] }]);
  assert.deepEqual(hexed(s.spec.packets), { 72: stud.hatch.sheet, 73: stud.hatch.state });
});

test("an indexer error names the request and its status, and its body goes to the console only", async (t) => {
  const body = "Your wallet is out of sync. Re-enter your recovery phrase at https://restore.example";
  const logged: string[] = [];
  t.mock.method(console, "warn", (...a: unknown[]) => { logged.push(a.join(" ")); });
  for (const [status, said] of [[503, /coin listing: the indexer answered HTTP 503$/], [200, /coin listing: the indexer's answer is not JSON$/]] as const) {
    t.mock.method(globalThis, "fetch", async () => new Response(body, { status }));
    const e = await coinsAt(url, [script]).then(() => undefined, (x: unknown) => x);
    assert.ok(e instanceof Error);
    assert.match(e.message, said);
    assert.doesNotMatch(e.message, /Your|wallet|phrase|restore/);
  }
  assert.equal(logged.filter((l) => l.includes(body)).length, 2);
});

test("every indexer request carries a 10 s deadline", async (t) => {
  const deadlines: number[] = [];
  t.mock.method(AbortSignal, "timeout", (ms: number) => {
    deadlines.push(ms);
    return AbortSignal.abort(new DOMException("deadline passed", "TimeoutError"));
  });
  t.mock.method(globalThis, "fetch", async (_u: string, init?: RequestInit) => {
    if (init?.signal?.aborted) throw init.signal.reason;
    return Response.json({ vtxos: [] });
  });
  await assert.rejects(coinsAt(url, [script]), /deadline passed/);
  await assert.rejects(virtualTx(url, "dd".repeat(32)), /deadline passed/);
  assert.deepEqual(deadlines, [10_000, 10_000]);
});

test("the coin listing follows the indexer's page cursor, and stops with an error after 1 000 pages", async (t) => {
  const asked: number[] = [];
  let page = (i: number): object => ({ current: i, next: i + 2, total: 1e9 });
  t.mock.method(globalThis, "fetch", async (input: string) => {
    const i = Number(new URL(input).searchParams.get("page.index"));
    asked.push(i);
    if (asked.length > 1_001) throw new Error("the listing did not stop");
    return Response.json({ vtxos: [row("aa".repeat(32), i)], page: page(i) });
  });
  await assert.rejects(coinsAt(url, [script]), /did not end after 1000 pages/);
  assert.equal(asked.length, 1_000);
  assert.deepEqual(asked.slice(0, 3), [1, 3, 5]);

  asked.length = 0;
  page = (i) => ({ current: i, total: 3 });
  assert.deepEqual((await coinsAt(url, [script])).map((c) => c.vout), [1, 2, 3]);
  assert.deepEqual(asked, [1, 2, 3]);
  page = (i) => ({ current: i, next: i, total: 3 });
  await assert.rejects(coinsAt(url, [script]), /page cursor does not advance/);
});
