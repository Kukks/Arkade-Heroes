import { test } from "node:test";
import assert from "node:assert/strict";
import { schnorr } from "@noble/curves/secp256k1.js";
import { concatBytes } from "@noble/hashes/utils.js";
import { hex } from "@scure/base";
import { Mode, Roll, Sheet, State, decode, encode, type RecordData } from "@arkade/packet-state";
import { listing } from "../../test/listing.ts";
import fixture from "../../test/vm/testdata/death-match.json" with { type: "json" };
import { orderEntry } from "./orders.ts";
import { ABSORB_CHANCE, DEATH_MATCH_ROUND_CAP } from "../engine/death-match.ts";
import { FIRST_DUEL_ROUND_CAP, rating } from "../engine/duel.ts";
import { block, encodeState, fight, levelOf } from "../engine/fight.ts";
import { RenewFirst } from "./actions.ts";
import { p2tr } from "./address.ts";
import * as DM from "./death-match.ts";
import { BOUND, MAX_DUEL, MIN_LENGTH, duelTerms, type Pair } from "./duel.ts";
import { kindId } from "./forge.ts";
import * as K from "./kernel.ts";
import type { Coin, Hero } from "./ledger.ts";
import { parseManifest, serializeManifest, type Manifest } from "./manifest.ts";
import { MAX_HUNT } from "./wilds.ts";
import type { World } from "./world.ts";

const HERO = "aa".repeat(32) + "0003";
const world = listing({
  worldId: new Uint8Array(32).fill(1), manifest: { renewWindow: 43_200 }, assets: { hero: HERO },
  deathMatch: { pkScript: concatBytes(Uint8Array.of(0x51, 0x20), new Uint8Array(32).fill(2)) },
  duel: { pkScript: concatBytes(Uint8Array.of(0x51, 0x20), new Uint8Array(32).fill(3)) },
  hero: () => ({}), heroScript: (serial: bigint) => Uint8Array.of(0x51, Number(serial & 0xffn)),
});
const coin = (value: number, assets: Record<string, bigint> = {}): Coin => ({
  txid: "00".repeat(32), vout: 0, value, script: "", isSpent: false, isUnrolled: false, arkTxId: "", expiresAt: 0, commitmentTxids: [],
  assets: Object.entries(assets).map(([assetId, amount]) => ({ assetId, amount: String(amount) })),
});
const bags = (n: number) => Object.fromEntries(Array.from({ length: n }, (_, i) => ["cd".repeat(32) + i.toString(16).padStart(4, "0"), 10n]));
const sheets = fixture.heroes.map((h) => decode(Sheet, hex.decode(h.sheet)));
const heroOf = (h: number, state: RecordData, assets: Record<string, bigint> = {}): Hero => {
  const serial = sheets[h]!.serial as bigint;
  return { serial, slot: h, coin: coin(fixture.value, { [HERO]: serial, ...assets }), sheet: sheets[h]!, state };
};
const pairOf = (s: { states: string[] }): Pair => [heroOf(0, decode(State, hex.decode(s.states[0]!))), heroOf(1, decode(State, hex.decode(s.states[1]!)))];
const rollsOf = (records: string[]) => records.map((r) => hex.decode(r)) as [Uint8Array, Uint8Array];
const pool = coin(330);

test("the driver buries exactly when the engine says the fight is decided, and runs until then", () => {
  const [c, a] = pairOf(fixture.reveal);
  const blocks = [c, a].map((h) => block(h.sheet.genome as Uint8Array, levelOf(h.state.xp as bigint))) as [ReturnType<typeof block>, ReturnType<typeof block>];
  for (const [kind, b] of Object.entries(fixture.burials)) {
    const heroes = pairOf(b);
    let rolls = rollsOf(b.revealed);
    for (let steps = 0; ; steps++) {
      const round = rolls[0][40]!;
      const engine = fight(rolls[0].subarray(41, 73), ...blocks, round);
      assert.equal(hex.encode(concatBytes(rolls[0].subarray(35, 40), rolls[1].subarray(35, 40))), hex.encode(encodeState(engine.state)), `${kind} round ${round}`);
      const decided = engine.over || round >= DEATH_MATCH_ROUND_CAP;
      const next = DM.nextStep(heroes, rolls);
      assert.equal(next.fn, decided ? "bury" : "run", `${kind} round ${round}`);
      if (next.fn === "bury") {
        assert.deepEqual([next.winner, steps, rolls.map((r) => hex.encode(r))], [engine.winner, b.steps, b.decided]);
        assert.equal(next.winner, b.winner);
        break;
      }
      assert.ok(next.fn === "run");
      rolls = next.next.map((r) => encode(Roll, r)) as [Uint8Array, Uint8Array];
    }
    assert.throws(() => DM.run(world, pool, heroes, rolls), /call for bury, not run/);
    assert.throws(() => DM.bury(world, pool, heroes, rollsOf(b.before)), /call for run, not bury/);
  }
  assert.equal(DM.nextStep(pairOf(fixture.reveal), rollsOf(fixture.reveal.rolls)).fn, "reveal");
  assert.equal(DM.nextStep(pairOf(fixture.forfeit), rollsOf(fixture.forfeit.rolls)).fn, "forfeit");
});

test("bury writes the records the VM rows accept: the loser paid its floor, the stake to the winner, the winner absorbed and idle", () => {
  for (const [kind, b] of Object.entries(fixture.burials)) {
    for (const order of [[0, 1], [1, 0]] as const) {
      const pair = pairOf(b);
      const heroes = [pair[order[0]], pair[order[1]]] as Pair;
      const rolls = rollsOf(b.decided);
      const s = DM.bury(world, pool, heroes, [rolls[order[0]]!, rolls[order[1]]!]);
      const winner = pair[b.winner]!, loser = pair[1 - b.winner]!;
      const at = (h: Hero) => 1 + heroes.indexOf(h);
      assert.deepEqual(s.legs.map((l) => l.fn), ["bury", ...heroes.map((h) => (h === winner ? "obeyAbsorb" : "obeyDeath"))], kind);
      assert.deepEqual(s.spec.outputs[at(loser)], { script: p2tr(loser.sheet.ownerProgram as Uint8Array), amount: BigInt(fixture.value - b.stake) });
      assert.deepEqual(s.spec.outputs[at(winner)], { script: world.heroScript(winner.serial), amount: BigInt(fixture.value) });
      assert.deepEqual(s.spec.outputs[3], { script: p2tr(winner.sheet.ownerProgram as Uint8Array), amount: BigInt(b.stake) });
      assert.equal(hex.encode(s.spec.packets![Sheet.type]!), b.absorbed);
      assert.deepEqual(decode(Sheet, s.spec.packets![Sheet.type]!), K.absorbed(winner.sheet, loser.sheet, rolls[0].subarray(41, 73), ABSORB_CHANCE));
      assert.equal(hex.encode(s.spec.packets![State.type]!), b.cleared[b.winner]);
      assert.equal(s.spec.packets![Roll.type], undefined);
      const heroGroup = s.spec.assets!.find((g) => g.assetId === HERO)!;
      assert.deepEqual(heroGroup.outputs, [{ vout: at(winner), amount: winner.serial }]);
    }
  }
});

test("reveal and run write the records the VM rows accept", () => {
  const revealed = DM.reveal(world, pool, pairOf(fixture.reveal), hex.decode(fixture.signature), rollsOf(fixture.reveal.rolls));
  assert.equal(hex.encode(revealed.spec.packets![Roll.type]!), fixture.reveal.revealed.join(""));
  for (const b of Object.values(fixture.burials)) {
    const s = DM.run(world, pool, pairOf(b), rollsOf(b.before));
    assert.equal(hex.encode(s.spec.packets![Roll.type]!), b.decided.join(""));
    assert.deepEqual(s.spec.outputs.map((o) => o.amount), [330n, BigInt(fixture.value), BigInt(fixture.value)]);
  }
});

test("reveal and a continuing run carry in packet BOUND the heroes' life cut to the pool coin's expiry, as the Duel's do", () => {
  const full = fixture.t + fixture.length + Number(K.MAX_SESSION) + 43_200;
  const u32 = (v: number) => Uint8Array.of(v, v >>> 8, v >>> 16, v >>> 24);
  const lasting = (s: { states: string[] }, expiresAt: number) => pairOf(s).map((h) => ({ ...h, coin: { ...h.coin, expiresAt } })) as unknown as Pair;
  const b = Object.values(fixture.burials)[0]!;
  assert.deepEqual(DM.reveal(world, { ...pool, expiresAt: full + 1 }, lasting(fixture.reveal, full + 5), hex.decode(fixture.signature), rollsOf(fixture.reveal.rolls)).spec.packets![BOUND], u32(full));
  assert.deepEqual(DM.run(world, { ...pool, expiresAt: full }, lasting(b, full - 600), rollsOf(b.before)).spec.packets![BOUND], u32(full - 600));
});

const ownerPriv = new Uint8Array(32).fill(7), acceptorPriv = new Uint8Array(32).fill(9);
const idle = (h: number, keyPriv: Uint8Array, assets: Record<string, bigint> = {}): Hero => {
  const serial = sheets[h]!.serial as bigint;
  const sheet = { ...sheets[h]!, ownerKey: schnorr.getPublicKey(keyPriv) };
  const hero = heroOf(h, { ...K.eggState(serial, 0n), mode: Mode.IDLE, xp: 120n, seq: 5n + BigInt(h), epoch: 2n, sessionNonce: 3n }, assets);
  return { ...hero, sheet, coin: { ...hero.coin, expiresAt: 2_000_000_000 } };
};
const orderer = idle(0, ownerPriv), acceptor = idle(1, acceptorPriv);
const sign = (priv: Uint8Array) => async (digest: Uint8Array) => schnorr.sign(digest, priv);
const EXPIRY = 1_900_000_000n, NOT_AFTER = 1_900_000_100n;
const deathTerms = { module: world.deathMatch.pkScript.slice(2), stake: 500n, death: 1n, energy: 0n, length: BigInt(MIN_LENGTH), terms: duelTerms(0, 0xffff_ffff) };
function signedOrder(terms: K.SessionTerms, by = ownerPriv): DM.DeathMatchOrder {
  const nonce = (orderer.state.sessionNonce as bigint) + 1n;
  const digest = K.orderDigest({ ...terms, worldId: world.worldId, serial: orderer.serial, epoch: orderer.state.epoch as bigint, nonce, expiry: EXPIRY });
  return { terms, nonce, expiry: EXPIRY, digest, orderSig: schnorr.sign(digest, by) };
}
const accept = (order: DM.DeathMatchOrder, o = orderer, a = acceptor, now = EXPIRY - 1n) => DM.acceptDeathMatch(world, orderEntry(world, world.deathMatch.pkScript.slice(2))!, order, o, a, NOT_AFTER, sign(acceptorPriv), now);

test("an acceptance signs the digest it recomputed from the terms, over the orderer's records", async () => {
  const { orderSig, ...order } = await DM.orderDeathMatch(world, orderEntry(world, world.deathMatch.pkScript.slice(2))!, orderer, { stake: 500n, length: MIN_LENGTH, low: 0, high: 0xffff_ffff, expiry: EXPIRY }, sign(ownerPriv));
  const { orderSig: _, ...want } = signedOrder(deathTerms);
  assert.deepEqual(order, want);
  assert.ok(schnorr.verify(orderSig, want.digest, orderer.sheet.ownerKey as Uint8Array));
  const digest = K.acceptDigest({
    worldId: world.worldId, serial: acceptor.serial, seq: acceptor.state.seq as bigint, orderDigest: want.digest,
    acceptTerms: new Uint8Array(32), ordererSheet: orderer.sheet, ordererState: orderer.state, acceptNotAfter: NOT_AFTER,
  });
  for (const [o, a] of [[orderer, acceptor], [idle(0, ownerPriv, bags(6)), idle(1, acceptorPriv, bags(6))]] as const) {
    const acceptance = await accept({ ...order, orderSig }, o, a);
    assert.deepEqual([acceptance.acceptTerms, acceptance.acceptNotAfter], [new Uint8Array(32), NOT_AFTER]);
    assert.ok(schnorr.verify(acceptance.acceptSig, digest, acceptor.sheet.ownerKey as Uint8Array));
  }
});

test("an acceptance refuses what it did not check: a foreign digest, a bad signature, energy, no death, another module, seven bag kinds", async () => {
  const good = signedOrder(deathTerms);
  const foreign = signedOrder({ ...deathTerms, stake: 501n });
  await assert.rejects(accept({ ...good, digest: foreign.digest, orderSig: foreign.orderSig }), /the orderer's owner did not sign this order/);
  await assert.rejects(accept({ ...good, orderSig: schnorr.sign(good.digest, acceptorPriv) }), /the orderer's owner did not sign this order/);
  await assert.rejects(accept({ ...good, orderSig: new Uint8Array(64) }), /the orderer's owner did not sign this order/);
  await assert.rejects(accept(signedOrder({ ...deathTerms, energy: 1n })), /spends no energy/);
  await assert.rejects(accept(signedOrder({ ...deathTerms, death: 0n })), /not an order for a module of this world/);
  await assert.rejects(accept(signedOrder({ ...deathTerms, module: world.duel.pkScript.slice(2) })), /not a death match of this world/);
  await assert.rejects(accept(good, idle(0, ownerPriv, bags(7))), /holds more than 6 bag kinds/);
  await assert.rejects(accept(good, orderer, idle(1, acceptorPriv, bags(7))), /holds more than 6 bag kinds/);
  for (const stake of [1n, K.CARRIER - 1n]) await assert.rejects(accept(signedOrder({ ...deathTerms, stake })), /stake is neither 0 nor at least the carrier/);
  for (const length of [MIN_LENGTH - 1, MAX_DUEL + 1]) await assert.rejects(accept(signedOrder({ ...deathTerms, length: BigInt(length) })), /session length is outside the module's range/);
  const r = rating(block(acceptor.sheet.genome as Uint8Array, levelOf(120n)));
  await assert.rejects(accept(signedOrder({ ...deathTerms, terms: duelTerms(r + 1, r + 9) })), /deathMatch\.1: the acceptor is outside the challenger's band/);
});

test("a death match order and acceptance declare an item kind at a duel's bytes, only one the hero's coin holds", async () => {
  const gear = { txid: "ab".repeat(32) };
  const geared = { ...world, manifest: { renewWindow: 43_200, gear } } as unknown as World;
  const armed = idle(0, ownerPriv, { [kindId(gear, 3)]: 1n }), charmed = idle(1, acceptorPriv, { [kindId(gear, 4)]: 1n });
  const unheld = (h: Hero, kind: number) => new RegExp(`hero ${h.serial} holds no item of kind ${kind}, so it cannot declare one$`);
  const order = (o: Hero) => DM.orderDeathMatch(geared, orderEntry(geared, geared.deathMatch.pkScript.slice(2))!, o, { stake: 500n, length: MIN_LENGTH, low: 0, high: 0xffff_ffff, expiry: EXPIRY, item: 3 }, sign(ownerPriv));
  await assert.rejects(order(orderer), unheld(orderer, 3));
  const o = await order(armed);
  assert.equal(o.terms.terms[8], 3);
  const accept = (a: Hero, kind: number) => DM.acceptDeathMatch(geared, orderEntry(geared, geared.deathMatch.pkScript.slice(2))!, o, armed, a, NOT_AFTER, sign(acceptorPriv), EXPIRY - 1n, kind);
  await assert.rejects(accept(acceptor, 4), unheld(acceptor, 4));
  await assert.rejects(accept(idle(1, acceptorPriv, { [kindId(gear, 3)]: 1n }), 4), unheld(acceptor, 4));
  assert.deepEqual((await accept(charmed, 4)).acceptTerms, Uint8Array.of(4, ...new Uint8Array(31)));
});

test("an acceptance refuses what checkOrder refuses, an orderer not idle, a nonce other than its next, an order at its expiry, and a valid Duel order", async () => {
  const good = signedOrder(deathTerms);
  const duelOrder = signedOrder({ ...deathTerms, module: world.duel.pkScript.slice(2), death: 0n });
  await assert.rejects(accept(good, { ...orderer, state: { ...orderer.state, mode: Mode.SESSION } }), /the orderer is not idle/);
  await assert.rejects(accept(good, { ...orderer, state: { ...orderer.state, sessionNonce: 4n } }), /nonce is not the orderer's next session nonce/);
  await assert.rejects(accept(good, orderer, acceptor, EXPIRY), /the order expired/);
  await assert.rejects(accept(duelOrder), /not a death match of this world/);
  assert.deepEqual((await accept(good)).acceptNotAfter, NOT_AFTER);
});

test("an order and an acceptance refuse a hero whose coin ends before the latest deadline plus MAX_SESSION and the renewal window", async () => {
  const bound = Number(EXPIRY + deathTerms.length + K.MAX_SESSION) + 43_200;
  const at = (h: Hero, expiresAt: number): Hero => ({ ...h, coin: { ...h.coin, expiresAt } });
  const refused = (h: Hero) => (e: unknown) => e instanceof RenewFirst && e.serial === h.serial;
  const order = (o: Hero) => DM.orderDeathMatch(world, orderEntry(world, world.deathMatch.pkScript.slice(2))!, o, { stake: 500n, length: MIN_LENGTH, low: 0, high: 0xffff_ffff, expiry: EXPIRY }, sign(ownerPriv));
  await assert.rejects(order(at(orderer, bound - 1)), refused(orderer));
  await order(at(orderer, bound));
  const good = signedOrder(deathTerms);
  await assert.rejects(accept(good, at(orderer, bound - 1)), refused(orderer));
  await assert.rejects(accept(good, orderer, at(acceptor, bound - 1)), refused(acceptor));
  await accept(good, at(orderer, bound), at(acceptor, bound));
});

test("the manifest requires a death match pool window covering the renewal window and the longest match", () => {
  const m: Manifest = { network: "regtest", operator: "o", signer: "02" + "e3".repeat(32), genesis: "41".repeat(32), publisher: "aa".repeat(32), renewWindow: 43_200, lanes: [],
    wilds: { trophy: "ab".repeat(32) + "0000", stockWindow: 43_200 + 2 * MAX_HUNT }, duel: { poolWindow: 43_200 + MAX_DUEL, roundCap: FIRST_DUEL_ROUND_CAP }, deathMatch: { poolWindow: 43_200 + MAX_DUEL } };
  const json = JSON.parse(serializeManifest(m));
  assert.deepEqual(parseManifest(json), m);
  assert.throws(() => parseManifest({ ...json, deathMatch: { poolWindow: 43_199 + MAX_DUEL } }), /manifest.deathMatch.poolWindow/);
  assert.throws(() => parseManifest({ ...json, deathMatch: {} }), /manifest.deathMatch: missing field poolWindow/);
  const { deathMatch: _, ...rest } = json;
  assert.throws(() => parseManifest(rest), /missing field deathMatch/);
});
