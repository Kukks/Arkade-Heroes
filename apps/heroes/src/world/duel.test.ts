import { test } from "node:test";
import assert from "node:assert/strict";
import { sha256 } from "@noble/hashes/sha2.js";
import { Mode, Roll, encode } from "@arkade/packet-state";
import { bandOf, rating, resolveDuel } from "../engine/duel.ts";
import { block, levelOf } from "../engine/fight.ts";
import { gen0Genome } from "../engine/genome.ts";
import { p2tr } from "./address.ts";
import { MAX_DUEL, MIN_LENGTH, RUN_ROUNDS, acceptDuel, concede, duelTerms, forfeit, orderDuel, ran, revealed, usableDuelCoin, type Pair } from "./duel.ts";
import * as K from "./kernel.ts";
import type { Coin, Hero } from "./ledger.ts";
import { parseManifest, serializeManifest, type Manifest } from "./manifest.ts";
import { MAX_HUNT } from "./wilds.ts";
import type { World } from "./world.ts";

const world = { worldId: new Uint8Array(32).fill(1), duel: { pkScript: new Uint8Array(34).fill(2) }, manifest: { renewWindow: 43_200 } } as unknown as World;
const coin = (over: Partial<Coin> = {}): Coin => ({
  txid: "00".repeat(32), vout: 0, value: 330, script: "", isSpent: false, arkTxId: "", expiresAt: 0, assets: [], commitmentTxids: [], ...over,
});
const sid = K.sessionId(K.serialOf(0n, 1n), 4n);

function hero(minted: bigint, genome: number, xp: bigint, slot: number, stake = 0n, value = 330n): Hero {
  const serial = K.serialOf(0n, minted);
  const idle = { ...K.eggState(serial, 0n), mode: Mode.IDLE, xp };
  const terms = duelTerms(0, 0xffff_ffff);
  const state = K.entered(idle, {
    module: world.duel.pkScript.slice(2), stake, death: 0n, energy: 0n, length: 3_600n, terms,
    t: 1_850_000_000n, value, seq: 1n, sessionNonce: 4n, sessionId: sid, partner: K.serialOf(0n, 3n - minted),
  });
  return { serial, slot, coin: coin({ value: Number(value) }), sheet: { ...K.eggSheet(serial, new Uint8Array(32), new Uint8Array(32).fill(Number(minted))), genome: gen0Genome(sha256(Uint8Array.of(genome))) }, state };
}

test("running a revealed duel reaches the engine's winner in one step per RUN_ROUNDS rounds, in either input order", () => {
  for (let g = 0; g < 12; g++) {
    const challenger = hero(1n, g, BigInt(g * 400), 0);
    const acceptor = hero(2n, g + 100, 0n, 1);
    const sig = sha256(Uint8Array.of(g, 7));
    const want = resolveDuel({ genome: challenger.sheet.genome as Uint8Array, xp: challenger.state.xp as bigint, terms: duelTerms(0, 0xffff_ffff), sessionId: sid },
      { genome: acceptor.sheet.genome as Uint8Array, xp: acceptor.state.xp as bigint }, sig);
    for (const pair of [[challenger, acceptor], [acceptor, challenger]] as Pair[]) {
      let rolls = revealed(pair, sig).map((r) => encode(Roll, r)) as [Uint8Array, Uint8Array];
      assert.deepEqual(rolls.map((r) => [r[8], r[9], r[40]]), pair.map((h) => [1, h === challenger ? 0 : 1, 0]));
      let steps = 0;
      for (;;) {
        steps++;
        const o = ran(pair, rolls);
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

test("an order refuses a stake below the dust limit and a length outside the offered range", async () => {
  const orderer = hero(1n, 0, 0n, 0);
  const order = (stake: bigint, length: number) => orderDuel(world, orderer, { stake, length, low: 0, high: 9, expiry: 1n }, async () => new Uint8Array(64));
  for (const stake of [1n, K.CARRIER - 1n, -1n]) await assert.rejects(order(stake, MIN_LENGTH), /a stake is 0 or at least 330/);
  for (const length of [MIN_LENGTH - 1, MAX_DUEL + 1]) await assert.rejects(order(0n, length), /a duel lasts/);
  const o = await order(K.CARRIER, MAX_DUEL);
  assert.deepEqual([o.terms.death, o.terms.length, o.nonce], [0n, BigInt(MAX_DUEL), 5n]);
  assert.deepEqual(o.terms.module, world.duel.pkScript.slice(2));
});

test("an acceptance refuses an acceptor outside the challenger's band", async () => {
  const orderer = hero(1n, 0, 0n, 0), acceptor = hero(2n, 1, 0n, 1);
  const r = rating(block(acceptor.sheet.genome as Uint8Array, levelOf(0n)));
  const sign = async () => new Uint8Array(64);
  const accept = async (low: number, high: number) =>
    acceptDuel(world, await orderDuel(world, orderer, { stake: 0n, length: MIN_LENGTH, low, high, expiry: 1n }, sign), orderer, acceptor, 1n, sign);
  await assert.rejects(accept(r + 1, r + 1), /outside the challenger's band/);
  await assert.rejects(accept(0, r - 1), /outside the challenger's band/);
  assert.deepEqual((await accept(r, r)).acceptTerms, new Uint8Array(32));
});

test("a usable pool coin outlives the session by the renewal window and carries no asset", () => {
  const deadline = 1_850_003_600n;
  const enough = Number(deadline) + 43_200;
  const coins = [coin({ vout: 0, expiresAt: enough - 1 }), coin({ vout: 1, expiresAt: enough, assets: [{ assetId: "aa", amount: "1" }] }), coin({ vout: 2, expiresAt: enough })];
  assert.equal(usableDuelCoin(world, coins, deadline)?.vout, 2);
  assert.equal(usableDuelCoin(world, coins.slice(0, 2), deadline), undefined);
  assert.equal(usableDuelCoin(world, [coin({ vout: 3, expiresAt: undefined })], deadline), undefined);
});

test("the manifest requires a duel pool window covering the renewal window and the longest duel", () => {
  const m: Manifest = { network: "regtest", operator: "o", signer: "02" + "e3".repeat(32), genesis: "41".repeat(32), publisher: "aa".repeat(32), renewWindow: 100, lanes: [],
    wilds: { trophy: "ab".repeat(32) + "0000", stockWindow: 100 + 2 * MAX_HUNT }, duel: { poolWindow: 100 + MAX_DUEL } };
  const json = JSON.parse(serializeManifest(m));
  assert.deepEqual(parseManifest(json), m);
  assert.throws(() => parseManifest({ ...json, duel: { poolWindow: 99 + MAX_DUEL } }), /manifest.duel.poolWindow/);
  assert.throws(() => parseManifest({ ...json, duel: {} }), /manifest.duel: missing field poolWindow/);
  const { duel: _, ...rest } = json;
  assert.throws(() => parseManifest(rest), /missing field duel/);
});
