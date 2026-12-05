import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test, type TestContext } from "node:test";
import { schnorr } from "@noble/curves/secp256k1.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { concatBytes } from "@noble/hashes/utils.js";
import { hex } from "@scure/base";
import { EVMNET, timeOfRound } from "@arkade/beacon";
import { Mode, Roll, Sheet, State, decode } from "@arkade/packet-state";
import { resolveDuel } from "../engine/duel.ts";
import { gen0Genome } from "../engine/genome.ts";
import { MIN_LENGTH, duelTerms, orderDuel, type Pair } from "../world/duel.ts";
import * as K from "../world/kernel.ts";
import type { Coin, Hero } from "../world/ledger.ts";
import { postedOf } from "../world/orders.ts";
import { MARGIN } from "../world/sessions.ts";
import type { World } from "../world/world.ts";
import { GRACE, RENEW_FIRST, challenge, concession, decided, entryRefusal, freedNow, liveOf, openUntil, postRefusal, ratingOf, rememberDuel, settledOf } from "./duels.ts";

const f = JSON.parse(readFileSync(new URL("../../test/vm/testdata/duel.json", import.meta.url), "utf8"));
const OP = "http://operator.test";
const world = {
  worldId: hex.decode(f.worldId), duel: { pkScript: concatBytes(Uint8Array.of(0x51, 0x20), hex.decode(f.module)) },
  deathMatch: { pkScript: new Uint8Array(34).fill(4) }, wilds: { pkScript: new Uint8Array(34).fill(5) }, manifest: { renewWindow: f.renewWindow, operator: OP },
  assets: { hero: "hero" }, hero: () => ({}), heroScript: (serial: bigint) => Uint8Array.of(Number(serial & 0xffn)),
} as unknown as World;
const coin = (over: Partial<Coin> = {}): Coin => ({
  txid: "00".repeat(32), vout: 0, value: f.value, script: "", isSpent: false, isUnrolled: false, arkTxId: "", expiresAt: undefined, assets: [], commitmentTxids: [], ...over,
});

interface Kind { readonly states: string[]; readonly rolls: string[] }
const pairOf = (k: Kind, values: readonly number[] = [f.value, f.value]): Pair => f.heroes.map((h: { serial: string; sheet: string }, slot: number): Hero => ({
  serial: BigInt(h.serial), slot, coin: coin({ vout: slot + 1, value: values[slot]! }),
  sheet: decode(Sheet, hex.decode(h.sheet)), state: decode(State, hex.decode(k.states[slot]!)), roll: decode(Roll, hex.decode(k.rolls[slot]!)),
}));
const rollsOf = (p: Pair) => [p[0].roll!, p[1].roll!] as const;
const idleAs = (h: Hero, value: number): Hero => ({ ...h, coin: { ...h.coin, txid: "ab".repeat(32), value }, state: K.cleared(h.state) });

const round = f.friendly.round as number;
const drawn = timeOfRound(round, EVMNET);
const sig = hex.decode(f.friendly.signature);
const deadline = f.t + f.length;

function beacon(t: TestContext, signature: string = f.friendly.signature) {
  const urls: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string) => {
    urls.push(String(url));
    return new Response(JSON.stringify({ round, signature }));
  });
  return urls;
}

const staked = pairOf(f.staked);
const seen = { heroes: staked, rolls: f.staked.rolls.map((r: string) => hex.decode(r)), stock: [], pool: [coin({ expiresAt: deadline + f.renewWindow })] };
const step = { fn: "beacon", round } as const;
const beaconLoser = (p: Pair) => {
  const w = resolveDuel({ genome: p[0].sheet.genome as Uint8Array, xp: p[0].state.xp as bigint, terms: duelTerms(0, 0xffff_ffff), sessionId: p[0].state.sessionId as Uint8Array },
    { genome: p[1].sheet.genome as Uint8Array, xp: p[1].state.xp as bigint }, sig).winner;
  return w === 0 ? 1 : 0;
};
const loser = beaconLoser(staked);
const signs = () => {
  const signed: string[] = [];
  return { signed, sign: async (d: Uint8Array) => { signed.push(hex.encode(d)); return new Uint8Array(64); } };
};

test("the page concedes for its own loser when the player agreed to, signing the concession digest and nothing else", async (t) => {
  beacon(t);
  const { signed, sign } = signs();
  const turn = await concession(world, seen, step, drawn + 2, (h) => h === staked[loser], sign, () => true);
  assert.ok(Array.isArray(turn));
  assert.deepEqual(turn.map((s) => [s.legs[0]!.fn, s.legs[0]!.args?.at(-2)]), [["concede", BigInt(loser + 1)]]);
  assert.deepEqual(signed, [f.staked.concessions[loser]]);
});

test("without the player's agreement the loser's page reveals at once, and the winner's page waits out the server's grace first", async (t) => {
  beacon(t);
  const { signed, sign } = signs();
  const fns = (turn: Awaited<ReturnType<typeof concession>>) => (Array.isArray(turn) ? turn.map((s) => s.legs[0]!.fn) : turn);
  assert.deepEqual(fns(await concession(world, seen, step, drawn + 2, (h) => h === staked[loser], sign, () => false)), ["reveal"]);
  const winner = (h: Hero) => h === staked[1 - loser];
  assert.equal(await concession(world, seen, step, drawn + 2 + GRACE - 1, winner, sign, () => true), "wait");
  assert.deepEqual(fns(await concession(world, seen, step, drawn + 2 + GRACE, winner, sign, () => true)), ["reveal"]);
  assert.deepEqual(signed, []);
});

test("a round whose signature does not verify concedes nothing, and any other step or module is left to the keeper without a read", async (t) => {
  const urls = beacon(t, f.friendly.signature.replace(/^../, "00"));
  const { signed, sign } = signs();
  await assert.rejects(concession(world, seen, step, drawn + 2, () => true, sign, () => true));
  assert.deepEqual(signed, []);
  urls.length = 0;
  const run = { fn: "run", heroes: staked, spends: () => [] } as const;
  assert.equal(await concession(world, seen, run, drawn + 2, () => true, sign, () => true), undefined);
  const elsewhere = staked.map((h) => ({ ...h, state: { ...h.state, sessionModule: world.deathMatch.pkScript.slice(2) } }));
  assert.equal(await concession(world, { ...seen, heroes: elsewhere }, step, drawn + 2, () => true, sign, () => true), undefined);
  assert.deepEqual(urls, []);
});

test("a duel waits for its round, then is drawn; one past its deadline of at least 3,600 s is freed, and the page knows it was", async (t) => {
  assert.ok(f.length >= MIN_LENGTH && MIN_LENGTH === 3_600);
  assert.deepEqual(liveOf(staked, rollsOf(staked), f.t), { kind: "waiting", round, at: drawn });
  assert.deepEqual(liveOf(staked, rollsOf(staked), drawn), { kind: "drawn", round });
  assert.equal(liveOf(staked, rollsOf(staked), deadline - MARGIN - 1).kind, "drawn");
  assert.deepEqual(liveOf(staked, rollsOf(staked), deadline - MARGIN), { kind: "deadline" });

  const kept = new Map<string, string>();
  Object.assign(globalThis, { localStorage: { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => kept.set(k, v), removeItem: (k: string) => kept.delete(k) } });
  t.after(() => { delete (globalThis as { localStorage?: unknown }).localStorage; });
  const inDuel = { ...staked[1], coin: { ...staked[1].coin, txid: "cd".repeat(32) } };
  const freed = idleAs(inDuel, f.value);
  t.mock.method(globalThis, "fetch", async (url: string) => new Response(JSON.stringify({
    vtxos: String(url).includes(`outpoints=${inDuel.coin.txid}:${inDuel.coin.vout}`) ? [{ outpoint: { txid: inDuel.coin.txid, vout: inDuel.coin.vout }, amount: "5330", script: "", isSpent: true, arkTxid: freed.coin.txid }] : [],
  })));
  assert.equal(await freedNow(world, freed), false, "nothing remembered");
  rememberDuel(inDuel);
  assert.equal(await freedNow(world, freed), true);
  assert.equal(await freedNow(world, { ...freed, coin: { ...freed.coin, txid: "ef".repeat(32) } }), false, "a later coin");
});

test("an acceptor outside the rating range forfeits: the page says so in session, and the stake goes to the challenger", () => {
  const pair = pairOf(f.forfeit);
  assert.deepEqual(liveOf(pair, rollsOf(pair), f.t), { kind: "forfeit", rating: f.acceptorRating, low: 310, high: 409 });
  const after = idleAs(pair[1], f.value - f.forfeit.stake);
  assert.deepEqual({ ...settledOf(pair, after), pair: undefined }, { how: "forfeited", pair: undefined, stake: 500n, loser: 1, runs: 0 });
});

test("a settled duel reads conceded or fought from the records before its last step, and won or lost from the coin's value", () => {
  const short = (s: ReturnType<typeof settledOf>) => [s.how, s.stake, s.loser, s.runs];
  assert.deepEqual(short(settledOf(staked, idleAs(staked[1], f.value - 500))), ["conceded", 500n, 1, 0]);
  assert.deepEqual(short(settledOf(staked, idleAs(staked[0], f.value - 500))), ["conceded", 500n, 0, 0]);
  const friendly = pairOf(f.friendly);
  assert.deepEqual(short(settledOf(friendly, idleAs(friendly[0], f.value))), ["conceded", 0n, undefined, 0], "no stake and no beacon read");
  assert.deepEqual(short(settledOf(friendly, idleAs(friendly[0], f.value), sig)), ["conceded", 0n, beaconLoser(friendly), 0]);
  const knockout = pairOf(f.runs.knockout);
  assert.deepEqual(short(settledOf(knockout, idleAs(knockout[0], f.value))), ["fought", 500n, f.runs.knockout.winner === 0 ? 1 : 0, f.runs.knockout.stage]);
});

test("the beacon's verdict reads the same once revealed, when the rolls hold the fight where the terms were, and names the ledger's loser", () => {
  const revealed = pairOf({ states: f.friendly.states, rolls: f.friendly.revealed });
  assert.equal(decided(revealed, sig).loser, decided(pairOf(f.friendly), sig).loser);
  for (const k of ["knockout", "cap", "tie"]) assert.equal(decided(pairOf(f.runs[k]), sig).loser, f.runs[k].winner === 0 ? 1 : 0, k);
});

const ownerPriv = (n: number) => sha256(Uint8Array.of(0x6b, n));
function idleHero(minted: bigint, value: bigint, now: bigint): Hero {
  const serial = K.serialOf(0n, minted);
  const sheet = { ...K.eggSheet(serial, schnorr.getPublicKey(ownerPriv(Number(minted))), new Uint8Array(32).fill(Number(minted))), genome: gen0Genome(sha256(Uint8Array.of(Number(minted)))) };
  return { serial, slot: 0, coin: coin({ value: Number(value), expiresAt: Number(now) + 2 * f.renewWindow }), sheet, state: { ...K.eggState(serial, 0n), mode: Mode.IDLE } };
}

test("entry refusals are sentences: busy, a purse short of the stake, outside the rating range, renewal due; a ready hero gets none", async () => {
  const now = 1_850_000_000n;
  const orderer = idleHero(1n, 5_330n, now), acceptor = idleHero(2n, 5_330n, now);
  const r = ratingOf(acceptor);
  const order = (low = 0, high = 0xffff_ffff) => orderDuel(world, orderer, { stake: 500n, length: MIN_LENGTH, low, high, expiry: now + 600n }, async (d) => schnorr.sign(d, ownerPriv(1)));
  const refused = async (a: Hero, o = order()) => entryRefusal(world, await o, orderer, a, now);
  assert.equal(await refused(acceptor), undefined);
  const busy = { ...acceptor, state: { ...acceptor.state, mode: Mode.SESSION } };
  assert.equal(await refused(busy), "This hero is in another session. It can duel once that ends.");
  assert.equal(await refused({ ...acceptor, coin: { ...acceptor.coin, value: 430 } }), "This hero's purse holds 100 sat, less than the 500 sat stake. Deposit into its purse first.");
  assert.equal(await refused(acceptor, order(r + 1, r + 9)), `This hero rates ${r}, outside the rating range ${r + 1}–${r + 9}.`);
  assert.equal(await refused({ ...acceptor, coin: { ...acceptor.coin, expiresAt: Number(now) + f.renewWindow - 1 } }), RENEW_FIRST);
  assert.equal(await refused(orderer), "A hero cannot duel itself.");
});

test("a challenge the page will not post says why: the stake, the length, the rating range, the purse, renewal due", async () => {
  const now = 1_850_000_000n;
  const hero = idleHero(1n, 5_330n, now);
  const terms = { stake: 500n, length: MIN_LENGTH, low: 0, high: 0xffff_ffff, expiry: now + 600n };
  const refused = (o: Partial<typeof terms>, h = hero) => postRefusal(world, h, { ...terms, ...o }, now);
  assert.equal(await refused({}), undefined);
  assert.equal(await refused({ stake: 329n }), "A stake is 0, or at least 330 sat.");
  assert.equal(await refused({ length: MIN_LENGTH - 1 }), "A duel lasts 1 to 6 hours.");
  assert.equal(await refused({ low: 9, high: 8 }), "The lowest rating is above the highest.");
  assert.equal(await refused({}, { ...hero, coin: { ...hero.coin, value: 430 } }), "This hero's purse holds 100 sat, less than the 500 sat stake. Deposit into its purse first.");
  assert.equal(await refused({}, { ...hero, coin: { ...hero.coin, expiresAt: Number(now) + f.renewWindow - 1 } }), RENEW_FIRST);
});

test("a challenge stays open a day, or only until the latest start its hero's coin allows, so a fresh hero can post one", async () => {
  const now = 1_850_000_000n;
  const hero = idleHero(1n, 5_330n, now);
  const terms = { stake: 500n, length: MIN_LENGTH, low: 0, high: 0xffff_ffff };
  assert.equal(await postRefusal(world, hero, { ...terms, expiry: now + 86_400n }, now), RENEW_FIRST);
  const until = openUntil(world, hero, MIN_LENGTH, now);
  assert.equal(until, BigInt(hero.coin.expiresAt!) - K.MAX_SESSION - BigInt(f.renewWindow) - BigInt(MIN_LENGTH));
  assert.equal(await postRefusal(world, hero, { ...terms, expiry: until }, now), undefined);
  assert.equal(openUntil(world, { ...hero, coin: { ...hero.coin, expiresAt: Number(now) + 200_000 } }, MIN_LENGTH, now), now + 86_400n);
  const late = { ...hero, coin: { ...hero.coin, expiresAt: Number(now + K.MAX_SESSION) + f.renewWindow + MIN_LENGTH } };
  assert.equal(await postRefusal(world, late, { ...terms, expiry: openUntil(world, late, MIN_LENGTH, now) }, now), RENEW_FIRST);
});

test("the page's own check of a posted challenge: a withdrawn, expired or forged one says why, and a good one gives its order", async () => {
  const now = 1_850_000_000n;
  const orderer = idleHero(1n, 5_330n, now);
  const o = postedOf(await orderDuel(world, orderer, { stake: 0n, length: MIN_LENGTH, low: 0, high: 0xffff_ffff, expiry: now + 600n }, async (d) => schnorr.sign(d, ownerPriv(1))), orderer);
  assert.ok("order" in challenge(world, o, orderer, now));
  const bumped = { ...orderer, state: { ...orderer.state, epoch: (orderer.state.epoch as bigint) + 1n } };
  assert.deepEqual(challenge(world, o, bumped, now), { refused: "This challenge was withdrawn, or its hero has entered a session since." });
  assert.deepEqual(challenge(world, o, orderer, now + 600n), { refused: "This challenge has expired." });
  assert.deepEqual(challenge(world, { ...o, orderSig: new Uint8Array(64) }, orderer, now), { refused: "This challenge was not signed by its hero's owner." });
  assert.deepEqual(challenge(world, o, undefined, now), { refused: "The challenger's hero is no longer on the ledger." });
});
