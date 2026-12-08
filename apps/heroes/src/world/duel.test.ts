import { test } from "node:test";
import assert from "node:assert/strict";
import { schnorr } from "@noble/curves/secp256k1.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { hex } from "@scure/base";
import { Mode, Roll, encode } from "@arkade/packet-state";
import { listing } from "../../test/listing.ts";
import { orderEntry } from "./orders.ts";
import { FIRST_DUEL_ROUND_CAP, bandOf, rating, resolveDuel } from "../engine/duel.ts";
import { RenewFirst } from "./actions.ts";
import { block, encodeBlock, equip, levelOf } from "../engine/fight.ts";
import { gen0Genome } from "../engine/genome.ts";
import { p2tr } from "./address.ts";
import { BOUND, MAX_DUEL, MIN_LENGTH, RUN_ROUNDS, acceptDuel, bandOfTerms, concede, duelTerms, fightRoundCap, forfeit, inBand, orderDuel, ran, reveal, revealed, run, usableDuelCoin, wielded, type DuelOrder, type Pair } from "./duel.ts";
import { kindId } from "./forge.ts";
import * as K from "./kernel.ts";
import type { Coin, Hero } from "./ledger.ts";
import { parseManifest, serializeManifest, type Manifest } from "./manifest.ts";
import { MAX_HUNT } from "./wilds.ts";
import type { World } from "./world.ts";

const world = listing({
  worldId: new Uint8Array(32).fill(1), duel: { pkScript: new Uint8Array(34).fill(2) }, deathMatch: { pkScript: new Uint8Array(34).fill(4) }, manifest: { renewWindow: 43_200 },
});
const roundCap = fightRoundCap(world, world.duel.pkScript.slice(2));
const coin = (over: Partial<Coin> = {}): Coin => ({
  txid: "00".repeat(32), vout: 0, value: 330, script: "", isSpent: false, isUnrolled: false, arkTxId: "", expiresAt: 0, assets: [], commitmentTxids: [], ...over,
});
const sid = K.sessionId(K.serialOf(0n, 1n), 4n);
const ownerPriv = (minted: bigint) => sha256(Uint8Array.of(0x6b, Number(minted)));
const signer = (minted: bigint) => async (d: Uint8Array) => schnorr.sign(d, ownerPriv(minted));

function hero(minted: bigint, genome: number, xp: bigint, slot: number, stake = 0n, value = 330n): Hero {
  const serial = K.serialOf(0n, minted);
  const idle = { ...K.eggState(serial, 0n), mode: Mode.IDLE, xp };
  const terms = duelTerms(0, 0xffff_ffff);
  const state = K.entered(idle, {
    module: world.duel.pkScript.slice(2), stake, death: 0n, energy: 0n, length: 3_600n, terms,
    t: 1_850_000_000n, value, seq: 1n, sessionNonce: 4n, sessionId: sid, partner: K.serialOf(0n, 3n - minted),
  });
  return { serial, slot, coin: coin({ value: Number(value), expiresAt: 2_000_000_000 }), sheet: { ...K.eggSheet(serial, schnorr.getPublicKey(ownerPriv(minted)), new Uint8Array(32).fill(Number(minted))), genome: gen0Genome(sha256(Uint8Array.of(genome))) }, state };
}
const idle = (h: Hero): Hero => ({ ...h, state: K.cleared(h.state) });

test("running a revealed duel reaches the engine's winner in one step per RUN_ROUNDS rounds, in either input order", () => {
  for (let g = 0; g < 12; g++) {
    const challenger = hero(1n, g, BigInt(g * 400), 0);
    const acceptor = hero(2n, g + 100, 0n, 1);
    const sig = sha256(Uint8Array.of(g, 7));
    const want = resolveDuel({ genome: challenger.sheet.genome as Uint8Array, xp: challenger.state.xp as bigint, terms: duelTerms(0, 0xffff_ffff), sessionId: sid },
      { genome: acceptor.sheet.genome as Uint8Array, xp: acceptor.state.xp as bigint }, sig, roundCap);
    for (const pair of [[challenger, acceptor], [acceptor, challenger]] as Pair[]) {
      let rolls = revealed(pair, sig).map((r) => encode(Roll, r)) as [Uint8Array, Uint8Array];
      assert.deepEqual(rolls.map((r) => [r[8], r[9], r[40]]), pair.map((h) => [1, h === challenger ? 0 : 1, 0]));
      let steps = 0;
      for (;;) {
        steps++;
        const o = ran(pair, rolls, roundCap);
        if (o.over) {
          assert.equal(o.winner, want.winner, `genome ${g}`);
          break;
        }
        rolls = o.next.map((r) => encode(Roll, r)) as [Uint8Array, Uint8Array];
        assert.deepEqual(rolls.map((r) => [r[8], r[40]]), [[steps + 1, steps * RUN_ROUNDS], [steps + 1, steps * RUN_ROUNDS]]);
      }
      assert.equal(steps, Math.ceil(want.fight.rounds / RUN_ROUNDS), `genome ${g}`);
    }
  }
});

test("a staked settlement keeps the heroes at outputs 1 and 2 and pays the stake to the winner at output 3", () => {
  const stub = { ...world, hero: () => world.duel, heroScript: (serial: bigint) => Uint8Array.of(Number(serial & 0xffn)) } as unknown as World;
  const challenger = hero(1n, 0, 0n, 0, 500n, 5_330n), acceptor = hero(2n, 1, 0n, 1, 500n, 5_330n);
  for (const pair of [[challenger, acceptor], [acceptor, challenger]] as Pair[]) {
    for (const [s, loser] of [[concede(stub, coin(), pair, 2, new Uint8Array(64)), 1], [forfeit(stub, coin(), pair), pair.indexOf(acceptor)]] as const) {
      assert.deepEqual(s.spec.outputs.map((o) => o.amount), [330n, ...pair.map((_, i) => (i === loser ? 4_830n : 5_330n)), 500n]);
      assert.deepEqual(s.spec.outputs.map((o) => o.script).slice(1), [...pair.map((h) => stub.heroScript(h.serial)), p2tr(pair[1 - loser]!.sheet.ownerProgram as Uint8Array)]);
    }
  }
});

test("duel terms are a well-formed band", () => {
  assert.deepEqual(bandOf(duelTerms(3, 0xffff_ffff)), { low: 3, high: 0xffff_ffff });
  assert.throws(() => duelTerms(4, 3), /band well-formed/);
  assert.throws(() => duelTerms(-1, 3), /band well-formed/);
  assert.throws(() => duelTerms(0, 2 ** 32), /band well-formed/);
});

const gear = { txid: "ab".repeat(32) };
const geared = { ...world, manifest: { renewWindow: 43_200, gear } } as unknown as World;
const holding = (h: Hero, ...kinds: number[]): Hero => ({ ...h, coin: { ...h.coin, assets: kinds.map((k) => ({ assetId: kindId(gear, k), amount: "1" })) } });
const unheld = (h: Hero, kind: number) => new RegExp(`hero ${h.serial} holds no item of kind ${kind}, so it cannot declare one$`);

test("an order declares at byte 8 of the terms it signs only an item kind the orderer's coin holds; kind 0 declares none", async () => {
  const orderer = idle(hero(1n, 0, 0n, 0));
  const order = (w: World, o: Hero, item?: number) => orderDuel(w, orderEntry(w, w.duel.pkScript.slice(2))!, o, { stake: 0n, length: MIN_LENGTH, low: 0, high: 0xffff_ffff, expiry: 9n, ...(item === undefined ? {} : { item }) }, signer(1n));
  const refused: [World, Hero, number][] = [[geared, orderer, 3], [geared, holding(orderer, 4), 3], [world, holding(orderer, 3), 3], [geared, holding(orderer, 3), 256]];
  for (const [w, o, kind] of refused) await assert.rejects(order(w, o, kind), unheld(orderer, kind));
  const o = await order(geared, holding(orderer, 3), 3);
  assert.deepEqual([o.terms.terms[8], bandOfTerms(o.terms.terms)], [3, { low: 0, high: 0xffff_ffff }]);
  const digest = (terms: Uint8Array) => K.orderDigest({ ...o.terms, terms, worldId: world.worldId, serial: orderer.serial, epoch: orderer.state.epoch as bigint, nonce: o.nonce, expiry: o.expiry });
  assert.equal(schnorr.verify(o.orderSig, digest(o.terms.terms), orderer.sheet.ownerKey as Uint8Array), true);
  assert.equal(schnorr.verify(o.orderSig, digest(duelTerms(0, 0xffff_ffff)), orderer.sheet.ownerKey as Uint8Array), false);
  for (const item of [undefined, 0]) assert.deepEqual((await order(geared, orderer, item)).terms.terms, duelTerms(0, 0xffff_ffff));
});

test("an acceptance declares at byte 0 of the terms it signs only an item kind the acceptor's coin holds, and is rated with it against the band", async () => {
  const orderer = idle(hero(1n, 0, 0n, 0)), acceptor = hero(2n, 1, 0n, 1), charmed = holding(acceptor, 4);
  const order = (low: number, high: number) => orderDuel(geared, orderEntry(geared, geared.duel.pkScript.slice(2))!, orderer, { stake: 0n, length: MIN_LENGTH, low, high, expiry: 9n }, signer(1n));
  const accept = async (a: Hero, item: number, low = 0, high = 0xffff_ffff) => acceptDuel(geared, orderEntry(geared, geared.duel.pkScript.slice(2))!, await order(low, high), orderer, a, 9n, signer(2n), 0n, item);
  await assert.rejects(accept(acceptor, 4), unheld(acceptor, 4));
  await assert.rejects(accept(holding(acceptor, 3), 4), unheld(acceptor, 4));
  const shown = await order(0, 0xffff_ffff);
  const a = await acceptDuel(geared, orderEntry(geared, geared.duel.pkScript.slice(2))!, shown, orderer, charmed, 9n, signer(2n), 0n, 4);
  assert.deepEqual(a.acceptTerms, Uint8Array.of(4, ...new Uint8Array(31)));
  const over = (acceptTerms: Uint8Array) => K.acceptDigest({
    worldId: world.worldId, serial: acceptor.serial, seq: acceptor.state.seq as bigint, orderDigest: shown.digest, acceptTerms,
    ordererSheet: orderer.sheet, ordererState: orderer.state, acceptNotAfter: 9n,
  });
  assert.equal(schnorr.verify(a.acceptSig, over(a.acceptTerms), acceptor.sheet.ownerKey as Uint8Array), true);
  assert.equal(schnorr.verify(a.acceptSig, over(new Uint8Array(32)), acceptor.sheet.ownerKey as Uint8Array), false);
  const r = rating(block(acceptor.sheet.genome as Uint8Array, levelOf(0n)));
  await assert.rejects(accept(charmed, 0, r + 2, r + 2), /outside the challenger's band/);
  await accept(charmed, 4, r + 2, r + 2);
  await assert.rejects(accept(charmed, 4, r, r), /outside the challenger's band/);
  assert.deepEqual([inBand(duelTerms(r, r, 3), acceptor), inBand(duelTerms(r + 2, r + 2, 3), acceptor, 4)], [true, true]);
});

test("wielded keeps a declared kind only while the declaring hero's own coin holds a unit, and revealed equips exactly that kind, in either input order", () => {
  const c = hero(1n, 0, 0n, 0), a = hero(2n, 1, 0n, 1), sig = sha256(Uint8Array.of(9));
  const bare = (h: Hero) => block(h.sheet.genome as Uint8Array, levelOf(h.state.xp as bigint));
  const declared = (kc: number, ka: number): [Uint8Array, Uint8Array] =>
    [encode(Roll, K.entryRoll(c.serial, 0, duelTerms(0, 0xffff_ffff, kc))), encode(Roll, K.entryRoll(a.serial, 1, Uint8Array.of(ka, ...new Uint8Array(31))))];
  const cases: [World, Hero, Hero, [number, number], [number, number]][] = [
    [geared, holding(c, 3), holding(a, 4), [3, 4], [3, 4]],
    [geared, c, a, [3, 4], [0, 0]],
    [geared, holding(c, 4), holding(a, 3), [3, 4], [0, 0]],
    [geared, holding(c, 3, 4), a, [3, 0], [3, 0]],
    [geared, holding(c, 0), holding(a, 5), [0, 5], [0, 5]],
    [world, holding(c, 3), holding(a, 4), [3, 4], [0, 0]],
  ];
  for (const [w, hc, ha, kinds, want] of cases) {
    const [rc, ra] = declared(kinds[0], kinds[1]);
    const orders: [Pair, [Uint8Array, Uint8Array], [number, number]][] = [[[hc, ha], [rc, ra], want], [[ha, hc], [ra, rc], [want[1], want[0]]]];
    for (const [pair, rolls, expected] of orders) {
      const got = wielded(w, pair, rolls);
      assert.deepEqual(got, expected, `declared ${kinds}`);
      const records = revealed(pair, sig, got).map((x) => encode(Roll, x));
      pair.forEach((h, i) => {
        const written = hex.encode(records[i]!.subarray(10, 35));
        const kind = got[i]!;
        assert.equal(written, hex.encode(encodeBlock(equip(bare(h), kind))));
        assert.equal(written === hex.encode(encodeBlock(bare(h))), !(kind >= 1 && kind <= 4));
      });
    }
  }
});

test("an order refuses a stake below the dust limit and a length outside the offered range", async () => {
  const orderer = hero(1n, 0, 0n, 0);
  const order = (stake: bigint, length: number) => orderDuel(world, orderEntry(world, world.duel.pkScript.slice(2))!, orderer, { stake, length, low: 0, high: 9, expiry: 1n }, async () => new Uint8Array(64));
  for (const stake of [1n, K.CARRIER - 1n, -1n]) await assert.rejects(order(stake, MIN_LENGTH), /a stake is 0 or at least 330/);
  for (const length of [MIN_LENGTH - 1, MAX_DUEL + 1]) await assert.rejects(order(0n, length), /a duel lasts/);
  const o = await order(K.CARRIER, MAX_DUEL);
  assert.deepEqual([o.terms.death, o.terms.length, o.nonce], [0n, BigInt(MAX_DUEL), 5n]);
  assert.deepEqual(o.terms.module, world.duel.pkScript.slice(2));
});

test("an acceptance refuses an acceptor outside the challenger's band", async () => {
  const orderer = idle(hero(1n, 0, 0n, 0)), acceptor = hero(2n, 1, 0n, 1);
  const r = rating(block(acceptor.sheet.genome as Uint8Array, levelOf(0n)));
  const sign = async () => new Uint8Array(64);
  const accept = async (low: number, high: number) =>
    acceptDuel(world, orderEntry(world, world.duel.pkScript.slice(2))!, await orderDuel(world, orderEntry(world, world.duel.pkScript.slice(2))!, orderer, { stake: 0n, length: MIN_LENGTH, low, high, expiry: 1n }, signer(1n)), orderer, acceptor, 1n, sign, 0n);
  await assert.rejects(accept(r + 1, r + 1), /duel\.1: the acceptor is outside the challenger's band/);
  await assert.rejects(accept(0, r - 1), /outside the challenger's band/);
  assert.deepEqual((await accept(r, r)).acceptTerms, new Uint8Array(32));
});

test("an acceptance signs the digest of the terms it checked, and only for an order its orderer signed over them", async () => {
  const orderer = idle(hero(1n, 0, 0n, 0)), acceptor = hero(2n, 1, 0n, 1);
  const shown = await orderDuel(world, orderEntry(world, world.duel.pkScript.slice(2))!, orderer, { stake: 0n, length: MIN_LENGTH, low: 0, high: 0xffff_ffff, expiry: 9n }, signer(1n));
  const hidden = K.orderDigest({
    ...shown.terms, module: new Uint8Array(32).fill(7), stake: 1_000n, death: 1n,
    worldId: world.worldId, serial: orderer.serial, epoch: orderer.state.epoch as bigint, nonce: shown.nonce, expiry: shown.expiry,
  });
  const accept = (o: DuelOrder) => acceptDuel(world, orderEntry(world, world.duel.pkScript.slice(2))!, o, orderer, acceptor, 9n, signer(2n), 0n);
  await assert.rejects(accept({ ...shown, digest: hidden, orderSig: await signer(1n)(hidden) }), /the orderer's owner did not sign this order/);
  await assert.rejects(accept({ ...shown, orderSig: await signer(2n)(shown.digest) }), /the orderer's owner did not sign this order/);
  const a = await accept({ ...shown, digest: hidden });
  const over = (orderDigest: Uint8Array) => K.acceptDigest({
    worldId: world.worldId, serial: acceptor.serial, seq: acceptor.state.seq as bigint, orderDigest, acceptTerms: a.acceptTerms,
    ordererSheet: orderer.sheet, ordererState: orderer.state, acceptNotAfter: 9n,
  });
  assert.equal(schnorr.verify(a.acceptSig, over(shown.digest), acceptor.sheet.ownerKey as Uint8Array), true);
  assert.equal(schnorr.verify(a.acceptSig, over(hidden), acceptor.sheet.ownerKey as Uint8Array), false);
});

test("an acceptance refuses a signed order whose terms orderDuel would not build: entry energy, death, another module, a dust stake, a length out of range", async () => {
  const orderer = idle(hero(1n, 0, 0n, 0)), acceptor = hero(2n, 1, 0n, 1);
  const base = (await orderDuel(world, orderEntry(world, world.duel.pkScript.slice(2))!, orderer, { stake: 0n, length: MIN_LENGTH, low: 0, high: 0xffff_ffff, expiry: 9n }, signer(1n))).terms;
  const accept = async (change: Partial<K.SessionTerms>) => {
    const terms = { ...base, ...change };
    const digest = K.orderDigest({ ...terms, worldId: world.worldId, serial: orderer.serial, epoch: orderer.state.epoch as bigint, nonce: 5n, expiry: 9n });
    return acceptDuel(world, orderEntry(world, world.duel.pkScript.slice(2))!, { terms, nonce: 5n, expiry: 9n, digest, orderSig: await signer(1n)(digest) }, orderer, acceptor, 9n, signer(2n), 0n);
  };
  const refused: [Partial<K.SessionTerms>, RegExp][] = [
    [{ energy: 1n }, /spends no energy/],
    [{ death: 1n }, /not a duel of this world/],
    [{ module: new Uint8Array(32).fill(7) }, /not a duel of this world/],
    [{ module: world.deathMatch.pkScript.slice(2), death: 1n }, /not a duel of this world/],
    [{ stake: 1n }, /stake is neither 0 nor at least the carrier/],
    [{ stake: K.CARRIER - 1n }, /stake is neither 0 nor at least the carrier/],
    [{ length: BigInt(MIN_LENGTH - 1) }, /session length is outside the module's range/],
    [{ length: BigInt(MAX_DUEL + 1) }, /session length is outside the module's range/],
  ];
  for (const [change, why] of refused) await assert.rejects(accept(change), why, String(Object.entries(change)));
  assert.deepEqual((await accept({ stake: K.CARRIER, length: BigInt(MAX_DUEL) })).acceptTerms, new Uint8Array(32));
});

test("an acceptance refuses what checkOrder refuses: an orderer not idle, a nonce other than its next, an order at its expiry", async () => {
  const busy = hero(1n, 0, 0n, 0), orderer = idle(busy), acceptor = hero(2n, 1, 0n, 1);
  const order = await orderDuel(world, orderEntry(world, world.duel.pkScript.slice(2))!, orderer, { stake: 0n, length: MIN_LENGTH, low: 0, high: 0xffff_ffff, expiry: 9n }, signer(1n));
  const accept = (o: Hero, now: bigint) => acceptDuel(world, orderEntry(world, world.duel.pkScript.slice(2))!, order, o, acceptor, 9n, signer(2n), now);
  await assert.rejects(accept(busy, 0n), /the orderer is not idle/);
  await assert.rejects(accept({ ...orderer, state: { ...orderer.state, sessionNonce: 5n } }, 0n), /nonce is not the orderer's next session nonce/);
  await assert.rejects(accept(orderer, 9n), /the order expired/);
  assert.deepEqual((await accept(orderer, 8n)).acceptTerms, new Uint8Array(32));
});

test("an order and an acceptance refuse a hero whose coin ends before the latest deadline plus MAX_SESSION and the renewal window", async () => {
  const orderer = idle(hero(1n, 0, 0n, 0)), acceptor = hero(2n, 1, 0n, 1);
  const lasting = (h: Hero, end: bigint, by = 0): Hero => ({ ...h, coin: { ...h.coin, expiresAt: Number(end + BigInt(MIN_LENGTH) + K.MAX_SESSION) + 43_200 + by } });
  const refused = (h: Hero) => (e: unknown) => e instanceof RenewFirst && e.serial === h.serial;
  const order = (o: Hero) => orderDuel(world, orderEntry(world, world.duel.pkScript.slice(2))!, o, { stake: 0n, length: MIN_LENGTH, low: 0, high: 0xffff_ffff, expiry: 9n }, signer(1n));
  await assert.rejects(order(lasting(orderer, 9n, -1)), refused(orderer));
  const o = await order(lasting(orderer, 9n));
  const accept = (or: Hero, ac: Hero, notAfter: bigint) => acceptDuel(world, orderEntry(world, world.duel.pkScript.slice(2))!, o, or, ac, notAfter, signer(2n), 0n);
  await assert.rejects(accept(orderer, lasting(acceptor, 5n, -1), 5n), refused(acceptor));
  await assert.rejects(accept(lasting(orderer, 9n, -1), acceptor, 9n), refused(orderer));
  await accept(lasting(orderer, 5n), lasting(acceptor, 5n), 5n);
});

test("a usable pool coin outlives the session by the renewal window and carries no asset; the longest-lived one is taken", () => {
  const deadline = 1_850_003_600n;
  const enough = Number(deadline) + 43_200;
  const coins = [coin({ vout: 0, expiresAt: enough - 1 }), coin({ vout: 1, expiresAt: enough, assets: [{ assetId: "aa", amount: "1" }] }), coin({ vout: 2, expiresAt: enough })];
  assert.equal(usableDuelCoin(world, coins, deadline)?.vout, 2);
  assert.equal(usableDuelCoin(world, coins.slice(0, 2), deadline), undefined);
  assert.equal(usableDuelCoin(world, [coin({ vout: 3, expiresAt: undefined })], deadline), undefined);
  const later = coin({ vout: 4, expiresAt: enough + 60 });
  for (const order of [[...coins, later], [later, ...coins]]) assert.equal(usableDuelCoin(world, order, deadline)?.vout, 4);
});

test("a pool coin the operator lists but will not spend is never taken for a duel or a death match, however long it lives", () => {
  const deadline = 1_850_003_600n;
  const kept = coin({ vout: 0, expiresAt: Number(deadline) + 43_200 });
  const unrolled = coin({ vout: 1, expiresAt: Number(deadline) + 43_260, isUnrolled: true });
  const swept = coin({ vout: 2, expiresAt: Number(deadline) + 43_320, isSwept: true });
  assert.equal(usableDuelCoin(world, [unrolled, swept, kept], deadline), kept);
  assert.equal(usableDuelCoin(world, [unrolled, swept], deadline), undefined);
});

test("once the clock is within MAX_SESSION and the renewal window of the heroes' life, a usable pool coin lives no longer than that life", () => {
  const deadline = 1_850_003_600n, life = 1_850_100_000n, floor = life - K.MAX_SESSION - 43_200n;
  const within = coin({ vout: 0, expiresAt: Number(life) }), past = coin({ vout: 1, expiresAt: Number(life) + 1 });
  assert.equal(usableDuelCoin(world, [within, past], deadline, life, floor - 1n)?.vout, 1);
  assert.equal(usableDuelCoin(world, [within, past], deadline, life, floor)?.vout, 0);
  assert.equal(usableDuelCoin(world, [past], deadline, life, floor), undefined);
});

test("a reveal and a continuing run carry in packet BOUND the heroes' life, at most the deadline plus MAX_SESSION and the renewal window, cut to the pool coin's expiry", () => {
  const stub = { ...world, hero: () => world.duel, heroScript: (serial: bigint) => Uint8Array.of(Number(serial & 0xffn)) } as unknown as World;
  const pair: Pair = [hero(1n, 0, 0n, 0), hero(2n, 1, 0n, 1)];
  const full = Number(1_850_003_600n + K.MAX_SESSION) + 43_200;
  const u32 = (v: number) => Uint8Array.of(v, v >>> 8, v >>> 16, v >>> 24);
  const rollsAt = (sig: Uint8Array) => revealed(pair, sig).map((r) => encode(Roll, r)) as [Uint8Array, Uint8Array];
  const sig = [...Array(20).keys()].map((i) => sha256(Uint8Array.of(i))).find((s) => !ran(pair, rollsAt(s), roundCap).over)!;
  const entry: [Uint8Array, Uint8Array] = [encode(Roll, K.entryRoll(pair[0].serial, 0, duelTerms(0, 0xffff_ffff))), encode(Roll, K.entryRoll(pair[1].serial, 1, new Uint8Array(32)))];
  for (const e of [full + 1, full - 1]) assert.deepEqual(reveal(stub, coin({ expiresAt: e }), pair, sig, entry).spec.packets?.[BOUND], u32(Math.min(e, full)));
  assert.throws(() => reveal(stub, coin({ expiresAt: undefined }), pair, sig, entry), /the pool coin's expiry is unknown/);
  const sooner = pair.map((h) => ({ ...h, coin: { ...h.coin, expiresAt: full - 600 } })) as unknown as Pair;
  for (const e of [full, full - 900]) assert.deepEqual(run(stub, coin({ expiresAt: e }), sooner, rollsAt(sig), roundCap).spec.packets?.[BOUND], u32(Math.min(e, full - 600)));
});

test("the manifest requires a duel pool window covering the renewal window and the longest duel", () => {
  const m: Manifest = { network: "regtest", operator: "o", signer: "02" + "e3".repeat(32), genesis: "41".repeat(32), publisher: "aa".repeat(32), renewWindow: 43_200, lanes: [],
    wilds: { trophy: "ab".repeat(32) + "0000", stockWindow: 43_200 + 2 * MAX_HUNT }, duel: { poolWindow: 43_200 + MAX_DUEL, roundCap: FIRST_DUEL_ROUND_CAP }, deathMatch: { poolWindow: 43_200 + MAX_DUEL } };
  const json = JSON.parse(serializeManifest(m));
  assert.deepEqual(parseManifest(json), m);
  assert.throws(() => parseManifest({ ...json, duel: { ...json.duel, poolWindow: 43_199 + MAX_DUEL } }), /manifest.duel.poolWindow/);
  assert.throws(() => parseManifest({ ...json, duel: {} }), /manifest.duel: missing field poolWindow/);
  const { duel: _, ...rest } = json;
  assert.throws(() => parseManifest(rest), /missing field duel/);
});
