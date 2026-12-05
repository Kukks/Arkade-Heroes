import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { schnorr } from "@noble/curves/secp256k1.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { concatBytes } from "@noble/hashes/utils.js";
import { hex } from "@scure/base";
import { Mode } from "@arkade/packet-state";
import { listing } from "../../test/listing.ts";
import { gen0Genome } from "../engine/genome.ts";
import { acceptorChance, challenge, entryRefusal, ratingOf } from "./duels.ts";
import { acceptDeathMatch, orderDeathMatch } from "../world/death-match.ts";
import { MIN_LENGTH, acceptDuel, duelTerms, orderDuel } from "../world/duel.ts";
import { kindId } from "../world/forge.ts";
import { CATALOG } from "../world/genesis.ts";
import * as K from "../world/kernel.ts";
import type { Coin, Hero } from "../world/ledger.ts";
import { orderEntry, postedOf, type PostedOrder } from "../world/orders.ts";
import type { World } from "../world/world.ts";
import { acceptOf, choicesOf, choosing, declares, opponentLines, orderItem, type Row } from "./pages/challenges.ts";
import { deathEntryRefusal } from "./panels/death.ts";

const f = JSON.parse(readFileSync(new URL("../../test/vm/testdata/duel.json", import.meta.url), "utf8"));
const world = listing({
  worldId: hex.decode(f.worldId), duel: { pkScript: concatBytes(Uint8Array.of(0x51, 0x20), hex.decode(f.module)) },
  deathMatch: { pkScript: new Uint8Array(34).fill(4) }, wilds: { pkScript: new Uint8Array(34).fill(5) },
  manifest: { renewWindow: f.renewWindow, operator: "http://operator.test" },
  assets: { hero: "hero" }, hero: () => ({}), heroScript: (serial: bigint) => Uint8Array.of(Number(serial & 0xffn)),
});
const coin = (over: Partial<Coin> = {}): Coin => ({
  txid: "00".repeat(32), vout: 0, value: f.value, script: "", isSpent: false, isUnrolled: false, arkTxId: "", expiresAt: undefined, assets: [], commitmentTxids: [], ...over,
});
const ownerPriv = (n: number) => sha256(Uint8Array.of(0x6b, n));
function idleHero(minted: bigint, now: bigint): Hero {
  const serial = K.serialOf(0n, minted);
  const sheet = { ...K.eggSheet(serial, schnorr.getPublicKey(ownerPriv(Number(minted))), new Uint8Array(32).fill(Number(minted))), genome: gen0Genome(sha256(Uint8Array.of(Number(minted)))) };
  return { serial, slot: 0, coin: coin({ value: 5_330, expiresAt: Number(now) + 2 * f.renewWindow }), sheet, state: { ...K.eggState(serial, 0n), mode: Mode.IDLE } };
}
const pct = (share: number) => `${Math.round(share * 100)}%`;
const label = (serial: bigint) => `#${serial & 0xffffffffn}`;

test("a challenge outlives its hero's training, so the accept sheet shows the rating and chance of the records it signs over, and says they changed", async () => {
  const now = 1_850_000_000n;
  const shown = idleHero(1n, now), acceptor = idleHero(2n, now);
  const order = await orderDuel(world, orderEntry(world, world.duel.pkScript.slice(2))!, shown, { stake: 500n, length: MIN_LENGTH, low: 0, high: 0xffff_ffff, expiry: now + 600n }, async (d) => schnorr.sign(d, ownerPriv(1)));
  const live: Hero = { ...shown, state: K.trained(shown.state, now - 60n, 100n) };

  const c = challenge(world, postedOf(order, shown), live, now);
  assert.ok("order" in c, "openAccept's challenge check still passes");
  assert.equal(await entryRefusal(world, orderEntry(world, world.duel.pkScript.slice(2))!, c.order, live, acceptor, now), undefined, "and so does its entry check");
  const signed: Uint8Array[] = [];
  await acceptDuel(world, orderEntry(world, world.duel.pkScript.slice(2))!, c.order, live, acceptor, now + 60n, async (d) => { signed.push(d); return new Uint8Array(64); }, now);

  const row: Row = { text: "row", posted: postedOf(order, shown), order, orderer: shown, entry: c.entry };
  const read = (trained: Hero) => async (serial: bigint) => (serial === shown.serial ? trained : acceptor);
  const s = await acceptOf(world, row, acceptor, acceptor.sheet.ownerKey as Uint8Array, entryRefusal, () => now, read(live));
  assert.ok(!("refused" in s));
  assert.deepEqual([s.expected], signed, "the sheet shows the digest the acceptance signs, over the trained records");
  const [n, k] = [label(shown.serial), label(acceptor.serial)];
  assert.notEqual(ratingOf(live), ratingOf(shown));
  assert.deepEqual(opponentLines(n, k, s), [
    `${n} rates ${ratingOf(live)}, and ${k} won ${pct(acceptorChance(live, acceptor, f.roundCap))} of 256 practice fights against it.`,
    `This changed since the challenge was shown: ${n} rated ${ratingOf(shown)} there, and ${k} won ${pct(acceptorChance(shown, acceptor, f.roundCap))}.`,
  ]);

  const same = await acceptOf(world, row, acceptor, acceptor.sheet.ownerKey as Uint8Array, entryRefusal, () => now, read(shown));
  assert.ok(!("refused" in same));
  assert.equal(opponentLines(n, k, same).length, 1, "an unchanged opponent gets no warning");
});

test("so does a death-match challenge: its accept sheet shows the trained opponent it signs over, and says it changed", async () => {
  const now = 1_850_000_000n;
  const shown = idleHero(1n, now), acceptor = idleHero(2n, now);
  const order = await orderDeathMatch(world, orderEntry(world, world.deathMatch.pkScript.slice(2))!, shown, { stake: 500n, length: MIN_LENGTH, low: 0, high: 0xffff_ffff, expiry: now + 600n }, async (d) => schnorr.sign(d, ownerPriv(1)));
  const live: Hero = { ...shown, state: K.trained(shown.state, now - 60n, 100n) };
  const c = challenge(world, postedOf(order, shown), live, now);
  assert.ok("order" in c);
  const signed: Uint8Array[] = [];
  await acceptDeathMatch(world, orderEntry(world, world.deathMatch.pkScript.slice(2))!, c.order, live, acceptor, now + 60n, async (d) => { signed.push(d); return new Uint8Array(64); }, now);

  const row: Row = { text: "row", posted: postedOf(order, shown), order, orderer: shown, entry: c.entry };
  const s = await acceptOf(world, row, acceptor, acceptor.sheet.ownerKey as Uint8Array, deathEntryRefusal, () => now, async (serial) => (serial === shown.serial ? live : acceptor));
  assert.ok(!("refused" in s), "refused" in s ? s.refused : undefined);
  assert.deepEqual([s.expected], signed);
  assert.equal(opponentLines(label(shown.serial), label(acceptor.serial), s)[1], `This changed since the challenge was shown: ${label(shown.serial)} rated ${ratingOf(shown)} there, and ${label(acceptor.serial)} won ${pct(acceptorChance(shown, acceptor, f.roundCap))}.`);
});

test("a duel or death-match challenge declaring an item its hero holds is checked and accepted like any other, and its practice fights give the challenger that item", async () => {
  const now = 1_850_000_000n;
  const gear = { txid: "ee".repeat(32), kinds: [{}, {}, {}, {}] };
  const armed = { ...world, manifest: { ...world.manifest, gear } } as unknown as World;
  const bare = idleHero(1n, now), acceptor = idleHero(2n, now);
  const orderer: Hero = { ...bare, coin: { ...bare.coin, assets: [{ assetId: kindId(gear, 3), amount: "1" }] } };
  const terms = { stake: 500n, length: MIN_LENGTH, low: 0, high: 0xffff_ffff, expiry: now + 600n, item: 3 }, sign = async (d: Uint8Array) => schnorr.sign(d, ownerPriv(1));
  const orders = [[await orderDuel(armed, orderEntry(armed, armed.duel.pkScript.slice(2))!, orderer, terms, sign), entryRefusal], [await orderDeathMatch(armed, orderEntry(armed, armed.deathMatch.pkScript.slice(2))!, orderer, terms, sign), deathEntryRefusal]] as const;
  for (const [order, refusal] of orders) {
    const posted = postedOf(order, orderer), c = challenge(armed, posted, orderer, now);
    assert.ok("order" in c);
    assert.equal(await refusal(armed, c.entry, c.order, orderer, acceptor, now), undefined);
    const s = await acceptOf(armed, { text: "row", posted, order, orderer, entry: c.entry }, acceptor, acceptor.sheet.ownerKey as Uint8Array, refusal, () => now, async (n) => (n === orderer.serial ? orderer : acceptor));
    assert.ok(!("refused" in s), "refused" in s ? s.refused : undefined);
    assert.deepEqual([s.shown.chance, s.live.chance], [acceptorChance(orderer, acceptor, f.roundCap, 3), acceptorChance(orderer, acceptor, f.roundCap, 3)]);
  }
  assert.notEqual(acceptorChance(orderer, acceptor, f.roundCap, 3), acceptorChance(orderer, acceptor, f.roundCap));
});

const catalog = { txid: "ee".repeat(32), kinds: CATALOG };
const geared = { ...world, manifest: { ...world.manifest, gear: catalog } } as unknown as World;
const holding = (h: Hero, ...kinds: number[]): Hero => ({ ...h, coin: { ...h.coin, assets: kinds.map((k) => ({ assetId: kindId(catalog, k), amount: "1" })) } });

test("the item choice is no item, then exactly the kinds the hero's own coin holds, with their effects; a hero holding none gets no choice, and a world without gear neither", () => {
  const h = idleHero(1n, 1_850_000_000n);
  const listed = (c: ReturnType<typeof choicesOf>) => c?.map((x) => [x.kind, x.text, x.out]);
  assert.deepEqual(listed(choicesOf(geared, holding(h, 4, 2))), [[0, "No item", false], [2, "Oak Ward (defence +8%)", false], [4, "Lucky Charm (fortune +2)", false]]);
  assert.deepEqual(listed(choicesOf(geared, h)), [[0, "No item", false]]);
  assert.equal(choicesOf(world, holding(h, 3)), undefined);
  assert.equal(ratingOf(h, 3), ratingOf(h) + 2);
  const r = ratingOf(h);
  assert.deepEqual(choicesOf(geared, holding(h, 3), duelTerms(r, r))?.map((c) => c.out), [false, true], "Swift Boots would rate it outside a rating range of its bare rating alone");
});

test("a sheet declaring an item names it and when it counts, and declaring none adds no line", () => {
  assert.deepEqual(declares(geared, "#7", 3), ["#7 declares Swift Boots (initiative +2), which counts only while #7 still holds one when the fight is revealed."]);
  assert.deepEqual(declares(geared, "#7", 0), []);
});

test("the accept sheet's odds fight the challenger's held item against the acceptor's choice, follow the choice without calling it a change, and sign the chosen item", async () => {
  const now = 1_850_000_000n;
  const orderer = holding(idleHero(1n, now), 3), acceptor = holding(idleHero(2n, now), 4);
  const terms = { stake: 500n, length: MIN_LENGTH, low: 0, high: 0xffff_ffff, expiry: now + 600n, item: 3 }, sign = async (d: Uint8Array) => schnorr.sign(d, ownerPriv(1));
  const orders = [[await orderDuel(geared, orderEntry(geared, geared.duel.pkScript.slice(2))!, orderer, terms, sign), entryRefusal, acceptDuel], [await orderDeathMatch(geared, orderEntry(geared, geared.deathMatch.pkScript.slice(2))!, orderer, terms, sign), deathEntryRefusal, acceptDeathMatch]] as const;
  for (const [order, refusal, accept] of orders) {
    const entry = orderEntry(geared, order.terms.module)!;
    const s = await acceptOf(geared, { text: "row", posted: postedOf(order, orderer), order, orderer, entry }, acceptor, acceptor.sheet.ownerKey as Uint8Array, refusal, () => now, async (n) => (n === orderer.serial ? orderer : acceptor));
    assert.ok(!("refused" in s), "refused" in s ? s.refused : undefined);
    const charmed = choosing(geared, s, 4);
    assert.deepEqual([s.item, s.live, charmed.live], [0, { rating: ratingOf(orderer, 3), chance: acceptorChance(orderer, acceptor, f.roundCap, 3) }, { rating: ratingOf(orderer, 3), chance: acceptorChance(orderer, acceptor, f.roundCap, 3, 4) }]);
    assert.notEqual(charmed.live.chance, s.live.chance, "Lucky Charm moves the odds");
    assert.equal(opponentLines("#1", "#2", charmed).length, 1, "the acceptor's own choice is no change in the challenge");
    for (const x of [s, charmed]) {
      const signed: Uint8Array[] = [];
      await accept(geared, entry, s.row.order, orderer, acceptor, s.acceptNotAfter, async (d) => { signed.push(d); return new Uint8Array(64); }, now, x.item);
      assert.deepEqual(signed, [x.expected], `item ${x.item}: the sheet shows the digest the acceptance signs`);
    }
  }
});

test("a board row names the item its challenger declared, says so when its hero no longer holds one, and says nothing of no item", () => {
  const h = idleHero(1n, 1_850_000_000n), row = (orderer: Hero, item: number) => ({ posted: { item } as PostedOrder, orderer });
  assert.equal(orderItem(geared, row(holding(h, 3), 3)), "declares Swift Boots");
  assert.equal(orderItem(geared, row(holding(h, 4), 3)), "declares Swift Boots, no longer held: fights with none");
  assert.equal(orderItem(geared, row(h, 0)), undefined);
});
