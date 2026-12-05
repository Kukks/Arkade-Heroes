import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { schnorr } from "@noble/curves/secp256k1.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { concatBytes } from "@noble/hashes/utils.js";
import { hex } from "@scure/base";
import { Mode } from "@arkade/packet-state";
import { gen0Genome } from "../engine/genome.ts";
import { acceptorChance, challenge, entryRefusal, ratingOf } from "./duels.ts";
import { acceptDeathMatch, orderDeathMatch } from "../world/death-match.ts";
import { MIN_LENGTH, acceptDuel, orderDuel } from "../world/duel.ts";
import { kindId } from "../world/forge.ts";
import * as K from "../world/kernel.ts";
import type { Coin, Hero } from "../world/ledger.ts";
import { postedOf } from "../world/orders.ts";
import type { World } from "../world/world.ts";
import { acceptOf, opponentLines, type Row } from "./pages/challenges.ts";
import { deathEntryRefusal } from "./panels/death.ts";

const f = JSON.parse(readFileSync(new URL("../../test/vm/testdata/duel.json", import.meta.url), "utf8"));
const world = {
  worldId: hex.decode(f.worldId), duel: { pkScript: concatBytes(Uint8Array.of(0x51, 0x20), hex.decode(f.module)) },
  deathMatch: { pkScript: new Uint8Array(34).fill(4) }, wilds: { pkScript: new Uint8Array(34).fill(5) },
  manifest: { renewWindow: f.renewWindow, operator: "http://operator.test" },
  assets: { hero: "hero" }, hero: () => ({}), heroScript: (serial: bigint) => Uint8Array.of(Number(serial & 0xffn)),
} as unknown as World;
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
  const order = await orderDuel(world, shown, { stake: 500n, length: MIN_LENGTH, low: 0, high: 0xffff_ffff, expiry: now + 600n }, async (d) => schnorr.sign(d, ownerPriv(1)));
  const live: Hero = { ...shown, state: K.trained(shown.state, now - 60n, 100n) };

  const c = challenge(world, postedOf(order, shown), live, now);
  assert.ok("order" in c, "openAccept's challenge check still passes");
  assert.equal(await entryRefusal(world, c.order, live, acceptor, now), undefined, "and so does its entry check");
  const signed: Uint8Array[] = [];
  await acceptDuel(world, c.order, live, acceptor, now + 60n, async (d) => { signed.push(d); return new Uint8Array(64); }, now);

  const row: Row = { text: "row", posted: postedOf(order, shown), order, orderer: shown };
  const read = (trained: Hero) => async (serial: bigint) => (serial === shown.serial ? trained : acceptor);
  const s = await acceptOf(world, row, acceptor, acceptor.sheet.ownerKey as Uint8Array, entryRefusal, () => now, read(live));
  assert.ok(!("refused" in s));
  assert.deepEqual([s.expected], signed, "the sheet shows the digest the acceptance signs, over the trained records");
  const [n, k] = [label(shown.serial), label(acceptor.serial)];
  assert.notEqual(ratingOf(live), ratingOf(shown));
  assert.deepEqual(opponentLines(n, k, s), [
    `${n} rates ${ratingOf(live)}, and ${k} won ${pct(acceptorChance(live, acceptor))} of 256 practice fights against it.`,
    `This changed since the challenge was shown: ${n} rated ${ratingOf(shown)} there, and ${k} won ${pct(acceptorChance(shown, acceptor))}.`,
  ]);

  const same = await acceptOf(world, row, acceptor, acceptor.sheet.ownerKey as Uint8Array, entryRefusal, () => now, read(shown));
  assert.ok(!("refused" in same));
  assert.equal(opponentLines(n, k, same).length, 1, "an unchanged opponent gets no warning");
});

test("so does a death-match challenge: its accept sheet shows the trained opponent it signs over, and says it changed", async () => {
  const now = 1_850_000_000n;
  const shown = idleHero(1n, now), acceptor = idleHero(2n, now);
  const order = await orderDeathMatch(world, shown, { stake: 500n, length: MIN_LENGTH, low: 0, high: 0xffff_ffff, expiry: now + 600n }, async (d) => schnorr.sign(d, ownerPriv(1)));
  const live: Hero = { ...shown, state: K.trained(shown.state, now - 60n, 100n) };
  const c = challenge(world, postedOf(order, shown), live, now);
  assert.ok("order" in c);
  const signed: Uint8Array[] = [];
  await acceptDeathMatch(world, c.order, live, acceptor, now + 60n, async (d) => { signed.push(d); return new Uint8Array(64); }, now);

  const row: Row = { text: "row", posted: postedOf(order, shown), order, orderer: shown };
  const s = await acceptOf(world, row, acceptor, acceptor.sheet.ownerKey as Uint8Array, deathEntryRefusal, () => now, async (serial) => (serial === shown.serial ? live : acceptor));
  assert.ok(!("refused" in s), "refused" in s ? s.refused : undefined);
  assert.deepEqual([s.expected], signed);
  assert.equal(opponentLines(label(shown.serial), label(acceptor.serial), s)[1], `This changed since the challenge was shown: ${label(shown.serial)} rated ${ratingOf(shown)} there, and ${label(acceptor.serial)} won ${pct(acceptorChance(shown, acceptor))}.`);
});

test("a duel or death-match challenge declaring an item its hero holds is checked and accepted like any other, and its practice fights give the challenger that item", async () => {
  const now = 1_850_000_000n;
  const gear = { txid: "ee".repeat(32), kinds: [{}, {}, {}, {}] };
  const armed = { ...world, manifest: { ...world.manifest, gear } } as unknown as World;
  const bare = idleHero(1n, now), acceptor = idleHero(2n, now);
  const orderer: Hero = { ...bare, coin: { ...bare.coin, assets: [{ assetId: kindId(gear, 3), amount: "1" }] } };
  const terms = { stake: 500n, length: MIN_LENGTH, low: 0, high: 0xffff_ffff, expiry: now + 600n, item: 3 }, sign = async (d: Uint8Array) => schnorr.sign(d, ownerPriv(1));
  const orders = [[await orderDuel(armed, orderer, terms, sign), entryRefusal], [await orderDeathMatch(armed, orderer, terms, sign), deathEntryRefusal]] as const;
  for (const [order, refusal] of orders) {
    const posted = postedOf(order, orderer), c = challenge(armed, posted, orderer, now);
    assert.ok("order" in c);
    assert.equal(await refusal(armed, c.order, orderer, acceptor, now), undefined);
    const s = await acceptOf(armed, { text: "row", posted, order, orderer }, acceptor, acceptor.sheet.ownerKey as Uint8Array, refusal, () => now, async (n) => (n === orderer.serial ? orderer : acceptor));
    assert.ok(!("refused" in s), "refused" in s ? s.refused : undefined);
    assert.deepEqual([s.shown.chance, s.live.chance], [acceptorChance(orderer, acceptor, 3), acceptorChance(orderer, acceptor, 3)]);
  }
  assert.notEqual(acceptorChance(orderer, acceptor, 3), acceptorChance(orderer, acceptor));
});
