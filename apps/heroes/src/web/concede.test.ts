import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test, type TestContext } from "node:test";
import { schnorr } from "@noble/curves/secp256k1.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { concatBytes } from "@noble/hashes/utils.js";
import { hex } from "@scure/base";
import { EVMNET, timeOfRound } from "@arkade/beacon";
import { Mode, Roll, Sheet, State, decode } from "@arkade/packet-state";
import { listing } from "../../test/listing.ts";
import { gen0Genome } from "../engine/genome.ts";
import { autoConcede, concession, decided, setAutoConcede } from "./duels.ts";
import { MIN_LENGTH, orderDuel, type Pair } from "../world/duel.ts";
import * as K from "../world/kernel.ts";
import type { Coin, Hero } from "../world/ledger.ts";
import { checkOrder, orderEntry, postedOf } from "../world/orders.ts";
import type { Signer } from "../world/tx.ts";
import type { World } from "../world/world.ts";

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
const ANY = { low: 0, high: 0xffff_ffff };

function storage(t: TestContext) {
  const kept = new Map<string, string>();
  Object.assign(globalThis, { localStorage: { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => kept.set(k, v), removeItem: (k: string) => kept.delete(k) } });
  t.after(() => { delete (globalThis as { localStorage?: unknown }).localStorage; });
}

// Arena's `post` once the sheet is signed: the order, then the sheet's choice stored under that order's session id.
async function post(hero: Hero, terms: { stake: bigint; length: number; low: number; high: number; expiry: bigint }, auto: boolean, sign: Signer) {
  const order = await orderDuel(world, orderEntry(world, world.duel.pkScript.slice(2))!, hero, terms, sign);
  setAutoConcede(K.sessionId(hero.serial, order.nonce), auto);
  return order;
}

const ownerPriv = (n: number) => sha256(Uint8Array.of(0x6b, n));

test("a challenge posted without auto-concede keeps that choice when its hero posts a second challenge with it", async (t) => {
  storage(t);
  const now = 1_850_000_000n;
  const serial = K.serialOf(0n, 1n);
  const sheet = { ...K.eggSheet(serial, schnorr.getPublicKey(ownerPriv(1)), new Uint8Array(32).fill(1)), genome: gen0Genome(sha256(Uint8Array.of(1))) };
  const hero: Hero = { serial, slot: 0, coin: coin({ value: 5_330, expiresAt: Number(now) + 2 * f.renewWindow }), sheet, state: { ...K.eggState(serial, 0n), mode: Mode.IDLE } };
  const sign = async (d: Uint8Array) => schnorr.sign(d, ownerPriv(1));
  const a = await post(hero, { stake: 500n, length: MIN_LENGTH, ...ANY, expiry: now + 600n }, false, sign);
  await post(hero, { stake: 0n, length: MIN_LENGTH, ...ANY, expiry: now + 600n }, true, sign);
  assert.equal(checkOrder(world, postedOf(a, hero), hero, now).nonce, a.nonce, "the first challenge can still start");
  assert.equal(autoConcede(K.sessionId(hero.serial, a.nonce)), false, "the sheet that posted the first challenge had no auto-concede line");
});

test("so when that first challenge is the one accepted and its hero loses, the page does not sign the concession unasked", async (t) => {
  storage(t);
  const staked = f.heroes.map((h: { serial: string; sheet: string }, slot: number): Hero => ({
    serial: BigInt(h.serial), slot, coin: coin({ vout: slot + 1 }),
    sheet: decode(Sheet, hex.decode(h.sheet)), state: decode(State, hex.decode(f.staked.states[slot])), roll: decode(Roll, hex.decode(f.staked.rolls[slot])),
  }));
  const pair = [staked[0], { ...staked[1], state: { ...staked[1].state, xp: 5_000n } }] as unknown as Pair;
  const challenger = pair[0];
  assert.equal(decided(world, pair, hex.decode(f.friendly.signature))?.loser, 0, "the challenger loses this pair's fight");

  const before: Hero = {
    ...challenger, coin: { ...challenger.coin, expiresAt: f.t + f.length + 600 + 2 * f.renewWindow },
    state: { ...challenger.state, mode: Mode.IDLE, sessionNonce: (challenger.state.sessionNonce as bigint) - 1n },
  };
  const terms = { stake: 500n, length: MIN_LENGTH, ...ANY, expiry: BigInt(f.t) + 600n };
  const unsigned = async () => new Uint8Array(64);
  const a = await post(before, terms, false, unsigned);
  await post(before, { ...terms, stake: 0n }, true, unsigned);
  assert.deepEqual(K.sessionId(challenger.serial, a.nonce), challenger.state.sessionId, "the pair's session is the one the first challenge starts");

  t.mock.method(globalThis, "fetch", async () => new Response(JSON.stringify({ round: f.friendly.round, signature: f.friendly.signature })));
  const signed: string[] = [];
  const seen = { heroes: pair, rolls: f.staked.rolls.map((r: string) => hex.decode(r)), stock: [], pool: [coin({ script: hex.encode(world.duel.pkScript), expiresAt: f.t + f.length + f.renewWindow })] };
  await concession(world, seen, { fn: "beacon", round: f.friendly.round }, timeOfRound(f.friendly.round, EVMNET) + 2,
    (h) => h === challenger, async (d) => { signed.push(hex.encode(d)); return new Uint8Array(64); });
  assert.deepEqual(signed, [], `the fixture's concession digest for the challenger is ${f.staked.concessions[0]}`);
});
