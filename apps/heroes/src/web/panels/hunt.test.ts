import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { concatBytes } from "@noble/hashes/utils.js";
import { base64, hex } from "@scure/base";
import { Extension, Transaction, asset } from "@arkade-os/sdk";
import { Mode, Roll, Sheet, State, decode, encode } from "@arkade/packet-state";
import { listing } from "../../../test/listing.ts";
import type { Coin, Hero } from "../../world/ledger.ts";
import type { Stock } from "../../world/wilds.ts";
import type { World } from "../../world/world.ts";
import { replay } from "../fight-replay.ts";
import { BUSY, LENGTH, NO_LOOT, afterSubmit, fightOf, follow, huntOf, outcomeOf, proofOf, readHuntEnding, refusal, type Hunt } from "./hunt.ts";

const f = JSON.parse(readFileSync(new URL("../../../test/vm/testdata/wilds.json", import.meta.url), "utf8"));
const RENEW = 43_200;
const inSession = decode(State, hex.decode(f.won.state));
const heroAsset = "ab".repeat(32) + "0000";
const world = listing({
  manifest: { operator: "http://operator", renewWindow: RENEW },
  assets: { hero: heroAsset },
  worldId: new Uint8Array(32),
  wilds: { pkScript: concatBytes(Uint8Array.of(0x51, 0x20), inSession.sessionModule as Uint8Array) },
  duel: { pkScript: new Uint8Array(34).fill(6) },
  hero: () => ({}),
  heroScript: () => new Uint8Array(34),
});
const coin = (over: Partial<Coin> = {}): Coin => ({
  txid: "00".repeat(32), vout: 0, value: f.value, script: "", isSpent: false, isUnrolled: false, arkTxId: "", expiresAt: f.start + 86_000, assets: [], commitmentTxids: [], ...over,
});
const hero = (kind: "won" | "lost", over: Partial<Hero> = {}): Hero =>
  ({ serial: BigInt(f.serial), slot: 0, coin: coin(), sheet: decode(Sheet, hex.decode(f.sheet)), state: decode(State, hex.decode(f[kind].idle)), ...over });
const hunting = (kind: "won" | "lost") => hero(kind, { state: decode(State, hex.decode(f[kind].state)), roll: decode(Roll, hex.decode(f[kind].entry)) });
const ended = (kind: "won" | "lost", roll = true) =>
  hero(kind, { state: decode(State, hex.decode(f[kind].cleared)), ...(roll && { roll: decode(Roll, hex.decode(f[kind].outcome)) }) });

const t = BigInt(f.start), notAfter = t + 120n;
const plan = { element: 1, depth: 2, t, notAfter };
const stock = (over: Partial<Stock> = {}): Stock => ({ ...coin({ value: 2_000, expiresAt: Number(notAfter + LENGTH) + RENEW }), trophy: 100n, ...over });

function serveHuntEnding(ctx: TestContext, result: Hero, vout: number) {
  const script = Uint8Array.of(0x51, 0x20, ...new Uint8Array(32).fill(7));
  const source = { ...hunting("won"), coin: coin({ script: hex.encode(script) }) };
  const tx = new Transaction();
  tx.addInput({ txid: hex.decode(source.coin.txid), index: source.coin.vout });
  if (vout === 1) tx.addOutput({ script: world.wilds.pkScript, amount: 330n });
  tx.addOutput({ script, amount: BigInt(source.coin.value) });
  const packet = (type: number, bytes: Uint8Array) => ({ type: () => type, serialize: () => bytes });
  tx.addOutput(Extension.create([
    asset.Packet.create([asset.AssetGroup.create(asset.AssetId.fromString(heroAsset), null, [], [asset.AssetOutput.create(vout, source.serial)], [])]),
    packet(Sheet.type, encode(Sheet, result.sheet)),
    packet(State.type, encode(State, result.state)),
    ...(result.roll ? [packet(Roll.type, encode(Roll, result.roll))] : []),
  ]).txOut());
  const row = (txid: string, index: number, isSpent: boolean, arkTxid = "") => ({
    outpoint: { txid, vout: index }, script: source.coin.script, amount: String(source.coin.value),
    isSpent, arkTxid, assets: [{ assetId: heroAsset, amount: String(source.serial) }],
  });
  ctx.mock.method(globalThis, "fetch", async (input: string) => {
    const url = new URL(input);
    if (url.pathname === `/v1/indexer/virtualTx/${tx.id}`) return Response.json({ txs: [base64.encode(tx.toPSBT())] });
    assert.equal(url.pathname, "/v1/indexer/vtxos");
    const rows = [row(source.coin.txid, source.coin.vout, true, tx.id), row(tx.id, vout, vout === 1)];
    return Response.json({ vtxos: rows.filter(({ outpoint }) => url.searchParams.get("outpoints") === `${outpoint.txid}:${outpoint.vout}`) });
  });
  return source;
}

test("the gate passes an idle hero with energy and a stock coin that can pay this depth's loot", async () => {
  assert.equal(await refusal(world, hero("won"), plan, [stock()]), null);
  assert.equal(await refusal(world, hero("won"), plan, [stock({ trophy: 5n })]), null);
});

test("the gate refuses a busy hero, an egg, and a hero below 10 energy, each in a sentence", async () => {
  assert.equal(await refusal(world, hunting("won"), plan, [stock()]), BUSY);
  const idle = hero("won").state;
  assert.equal(await refusal(world, hero("won", { state: { ...idle, mode: Mode.EGG } }), plan, [stock()]), "This hero has not hatched yet.");
  const tired = hero("won", { state: { ...idle, energyAt: t - 9n * 360n } });
  assert.equal(await refusal(world, tired, plan, [stock()]), "This hero has 9 energy, and a hunt takes 10. It gets 1 back every 6 minutes.");
});

test("the gate refuses when no stock coin can pay this depth's loot until the hunt's latest end", async () => {
  for (const coins of [[], [stock({ trophy: 4n })], [stock({ value: 659 })], [stock({ expiresAt: Number(notAfter + LENGTH) + RENEW - 1 })]]) {
    assert.equal(await refusal(world, hero("won"), plan, coins), NO_LOOT);
  }
  assert.equal(await refusal(world, hero("won"), { ...plan, depth: 1 }, [stock({ trophy: 4n })]), null, "depth 1 pays 4 TROPHY");
});

test("a hunt is followed from its entry to a settled win or loss", () => {
  for (const kind of ["won", "lost"] as const) {
    const running = follow(world, undefined, hunting(kind));
    assert.equal(running?.kind, "running");
    assert.deepEqual([running.hunt.element, running.hunt.depth, running.hunt.round], [f[kind].element, f[kind].depth, f.round]);
    const settled = follow(world, running, ended(kind));
    assert.ok(settled?.kind === "settled");
    assert.deepEqual([settled.outcome.won, settled.outcome.reward], [f[kind].won, BigInt(f[kind].reward)]);
    assert.equal(follow(world, settled, ended(kind, false)), settled, "a settled hunt stays settled");
  }
});

test("an abort with no outcome reads as freed after its output is read", async (ctx) => {
  const result = ended("won", false);
  const hunter = serveHuntEnding(ctx, result, 0);
  const reading = follow(world, follow(world, undefined, hunter), result);
  assert.ok(reading?.kind === "reading");
  assert.deepEqual(await readHuntEnding(world, reading.hunt), { kind: "freed", hunt: reading.hunt });
});

test("a renewed hero still shows the outcome from its hunt output at position one", async (ctx) => {
  const hunter = serveHuntEnding(ctx, ended("won"), 1);
  const reading = follow(world, follow(world, undefined, hunter), ended("won", false));
  assert.ok(reading?.kind === "reading");
  const result = await readHuntEnding(world, reading.hunt);
  assert.ok(result?.kind === "settled");
  assert.deepEqual(result.outcome, outcomeOf(ended("won").roll));
});

test("a hero in an unknown program shows none of its earlier hunt", () => {
  const last = hunting("won");
  const running = follow(world, undefined, last);
  assert.equal(running?.kind, "running");
  const hero = { ...last, state: { ...last.state, sessionModule: new Uint8Array(32).fill(0xc3), sessionNonce: 2n } };
  assert.equal(follow(world, running, hero), undefined);
});

test("a read older than the hunt changes nothing, and a newer hunt or another hero starts over", () => {
  const running = follow(world, undefined, hunting("won"))!;
  assert.equal(follow(world, running, hero("won")), running, "the hero's state from before the entry");
  assert.equal(follow(world, running, hunting("won")), running);
  const settled = follow(world, running, ended("won"))!;
  const again = hunting("lost");
  const next = follow(world, settled, { ...again, state: { ...again.state, sessionNonce: (hunting("won").state.sessionNonce as bigint) + 1n } });
  assert.ok(next?.kind === "running" && next.hunt.element === f.lost.element);
  assert.equal(follow(world, settled, { ...hero("won"), serial: 5n }), undefined);
  assert.equal(follow(world, undefined, ended("won")), undefined, "an outcome this page never saw start");
});

test("a submit the operator refused reads as refused in the page's words; one it took anyway reads as sent", (ctx) => {
  ctx.mock.method(console, "info", () => {});
  assert.deepEqual(afterSubmit(false, Object.assign(new Error("operator text"), { status: 400 })), { kind: "refused", reason: "The hunt did not start (HTTP 400)" });
  assert.deepEqual(afterSubmit(true, new Error("timeout")), { kind: "sent" });
});

test("the proof and the replay link both reproduce the outcome on the ledger", () => {
  const sig = hex.decode(f.signatures.hunt);
  for (const kind of ["won", "lost"] as const) {
    const s = follow(world, follow(world, undefined, hunting(kind)), ended(kind)) as Extract<Hunt, { kind: "settled" }>;
    assert.ok(proofOf(s.hunt, s.outcome, sig).every((c) => c.ok !== false));
    assert.equal(replay(fightOf(s.hunt, s.outcome.seed)).winner === 0, f[kind].won);
    const forged = s.outcome.data.slice();
    forged[0] = forged[0]! ^ 1;
    assert.equal(proofOf(s.hunt, { ...s.outcome, data: forged }, sig).at(-1)?.ok, false);
  }
  assert.equal(huntOf(world, hero("won")), undefined);
  assert.equal(outcomeOf(decode(Roll, hex.decode(f.won.entry))), undefined, "an entry roll is no outcome");
});
