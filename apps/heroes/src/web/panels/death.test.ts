import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { schnorr } from "@noble/curves/secp256k1.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { concatBytes } from "@noble/hashes/utils.js";
import { hex } from "@scure/base";
import { BEACON, timeOfRound } from "../../beacon.ts";
import { Mode, Roll, Sheet, State, decode } from "@arkade/packet-state";
import { listing } from "../../../test/listing.ts";
import { orderEntry } from "../../world/orders.ts";
import { ABSORB_CHANCE } from "../../engine/death-match.ts";
import { expressed, gen0Genome, tierOf } from "../../engine/genome.ts";
import { orderDeathMatch } from "../../world/death-match.ts";
import { MIN_LENGTH, type Pair } from "../../world/duel.ts";
import type { Outing } from "../../world/graves.ts";
import * as K from "../../world/kernel.ts";
import type { Coin, Hero } from "../../world/ledger.ts";
import { MARGIN } from "../../world/sessions.ts";
import type { World } from "../../world/world.ts";
import { ITEM_GONE, RENEW_FIRST, ratingOf, when } from "../duels.ts";
import { sats } from "../state.ts";
import { afterOf, dangerLines, deathEntryRefusal, deathLive, deathPostRefusal, tookOf } from "./death.ts";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const duel = JSON.parse(read("../../../test/vm/testdata/duel.json"));
const dm = JSON.parse(read("../../../test/vm/testdata/death-match.json"));
const HERO = "aa".repeat(32) + "0003";
const world = listing({
  worldId: hex.decode(duel.worldId), duel: { pkScript: concatBytes(Uint8Array.of(0x51, 0x20), hex.decode(duel.module)) },
  deathMatch: { pkScript: new Uint8Array(34).fill(4) }, wilds: { pkScript: new Uint8Array(34).fill(5) },
  manifest: { renewWindow: dm.renewWindow, operator: "http://operator.test" },
  assets: { hero: HERO }, hero: () => ({}), heroScript: (serial: bigint) => Uint8Array.of(Number(serial & 0xffn)),
});

const NOW = 1_850_000_000n;
const ownerPriv = (n: number) => sha256(Uint8Array.of(0x6b, n));
function idleHero(minted: number): Hero {
  const serial = K.serialOf(0n, BigInt(minted));
  const sheet = { ...K.eggSheet(serial, schnorr.getPublicKey(ownerPriv(minted)), new Uint8Array(32).fill(minted)), genome: gen0Genome(sha256(Uint8Array.of(minted))) };
  const coin: Coin = {
    txid: "00".repeat(32), vout: 0, value: 5_330, script: "", isSpent: false, isUnrolled: false, arkTxId: "", expiresAt: Number(NOW) + 2 * dm.renewWindow,
    assets: [{ assetId: HERO, amount: "1" }], commitmentTxids: [],
  };
  return { serial, slot: 0, coin, sheet, state: { ...K.eggState(serial, 0n), mode: Mode.IDLE } };
}
const withCoin = (h: Hero, over: Partial<Coin>): Hero => ({ ...h, coin: { ...h.coin, ...over } });
const bagged = (h: Hero, kinds: number) =>
  withCoin(h, { assets: [...h.coin.assets, ...Array.from({ length: kinds }, (_, i) => ({ assetId: "cd".repeat(32) + i.toString(16).padStart(4, "0"), amount: "10" }))] });
const TERMS = { stake: 500n, length: MIN_LENGTH, low: 0, high: 0xffff_ffff, expiry: NOW + 600n };
const order = (minted: number, h: Hero, o: Partial<typeof TERMS> = {}) =>
  orderDeathMatch(world, orderEntry(world, world.deathMatch.pkScript.slice(2))!, h, { ...TERMS, ...o }, async (d) => schnorr.sign(d, ownerPriv(minted)));

test("more than six bag kinds besides HERO refuse a death match in a sentence, for the poster, the acceptor and the challenger; six do not", async () => {
  const a = idleHero(1), b = idleHero(2);
  assert.equal(await deathPostRefusal(world, orderEntry(world, world.deathMatch.pkScript.slice(2))!, bagged(a, 6), TERMS, NOW), undefined);
  const seven = "This hero's bag holds 7 kinds besides HERO, and a death match takes a hero with at most 6. Unstash one kind first.";
  assert.equal(await deathPostRefusal(world, orderEntry(world, world.deathMatch.pkScript.slice(2))!, bagged(a, 7), TERMS, NOW), seven);
  assert.match((await deathPostRefusal(world, orderEntry(world, world.deathMatch.pkScript.slice(2))!, bagged(a, 8), TERMS, NOW))!, /holds 8 kinds .* Unstash 2 kinds first\.$/);
  const o = await order(1, a);
  assert.equal(await deathEntryRefusal(world, orderEntry(world, world.deathMatch.pkScript.slice(2))!, o, a, bagged(b, 6), NOW), undefined);
  assert.equal(await deathEntryRefusal(world, orderEntry(world, world.deathMatch.pkScript.slice(2))!, o, a, bagged(b, 7), NOW), seven);
  assert.equal(await deathEntryRefusal(world, orderEntry(world, world.deathMatch.pkScript.slice(2))!, o, bagged(a, 7), b, NOW), "The challenger's bag holds more kinds than a death match takes.");
});

test("entry and post refusals are sentences: busy, a purse short of the stake, outside the rating range, the hero itself, the stake, the range", async () => {
  const a = idleHero(1), b = idleHero(2);
  const r = ratingOf(b), o = await order(1, a);
  const purse = "This hero's purse holds 100 sat, less than the 500 sat stake. Deposit into its purse first.";
  assert.equal(await deathEntryRefusal(world, orderEntry(world, world.deathMatch.pkScript.slice(2))!, o, a, { ...b, state: { ...b.state, mode: Mode.SESSION } }, NOW), "This hero is in another session. It can enter a death match once that ends.");
  assert.equal(await deathEntryRefusal(world, orderEntry(world, world.deathMatch.pkScript.slice(2))!, o, a, withCoin(b, { value: 430 }), NOW), purse);
  assert.equal(await deathEntryRefusal(world, orderEntry(world, world.deathMatch.pkScript.slice(2))!, await order(1, a, { low: r + 1, high: r + 9 }), a, b, NOW), `This hero rates ${r}, outside the rating range ${r + 1}–${r + 9}.`);
  assert.equal(await deathEntryRefusal(world, orderEntry(world, world.deathMatch.pkScript.slice(2))!, o, a, a, NOW), "A hero cannot fight itself.");
  assert.equal(await deathPostRefusal(world, orderEntry(world, world.deathMatch.pkScript.slice(2))!, withCoin(a, { value: 430 }), TERMS, NOW), purse);
  assert.equal(await deathPostRefusal(world, orderEntry(world, world.deathMatch.pkScript.slice(2))!, a, { ...TERMS, stake: 329n }, NOW), "A stake is 0, or at least 330 sat.");
  assert.equal(await deathPostRefusal(world, orderEntry(world, world.deathMatch.pkScript.slice(2))!, a, { ...TERMS, low: 9, high: 8 }, NOW), "The lowest rating is above the highest.");
});

test("a death match declaring an item its hero no longer holds is refused in a sentence", async () => {
  assert.equal(await deathPostRefusal(world, orderEntry(world, world.deathMatch.pkScript.slice(2))!, idleHero(1), { ...TERMS, item: 3 }, NOW), ITEM_GONE);
});

test("a hero that must renew first is told when its renewal opens, as poster, acceptor or challenger; once open, only to renew", async () => {
  const a = idleHero(1), b = idleHero(2), o = await order(1, a);
  const early = { expiresAt: Number(NOW) + 50_000 }, open = { expiresAt: Number(NOW) + dm.renewWindow - 1 };
  const opens = `${RENEW_FIRST} Its renewal opens at ${when(NOW + 50_000n - BigInt(dm.renewWindow))}.`;
  assert.equal(await deathPostRefusal(world, orderEntry(world, world.deathMatch.pkScript.slice(2))!, withCoin(a, early), TERMS, NOW), opens);
  assert.equal(await deathPostRefusal(world, orderEntry(world, world.deathMatch.pkScript.slice(2))!, withCoin(a, open), TERMS, NOW), RENEW_FIRST);
  assert.equal(await deathEntryRefusal(world, orderEntry(world, world.deathMatch.pkScript.slice(2))!, o, a, withCoin(b, early), NOW), opens);
  assert.equal(await deathEntryRefusal(world, orderEntry(world, world.deathMatch.pkScript.slice(2))!, o, a, withCoin(b, open), NOW), RENEW_FIRST);
  assert.equal(await deathEntryRefusal(world, orderEntry(world, world.deathMatch.pkScript.slice(2))!, o, withCoin(a, early), b, NOW), "The challenger's hero must be renewed before it can enter a death match.");
});

test("the danger sheet's numbers come from the code: V − S is the floor the kernel keeps, and the share is the absorb chance of engine and contract", async () => {
  const contract = /const int ABSORB_CHANCE = (\d+);/.exec(read("../../../contracts/modules/death_match.ark"))?.[1];
  assert.deepEqual([ABSORB_CHANCE, ABSORB_CHANCE], [Number(contract), dm.absorbChance]);
  const a = idleHero(1), o = await order(1, a, { stake: 330n });
  const floor = K.entered(a.state, { ...o.terms, t: NOW, value: BigInt(a.coin.value), seq: 1n, sessionNonce: o.nonce, sessionId: new Uint8Array(12), partner: 2n }).valueFloor as bigint;
  const endsBy = NOW + 4_200n, sheet = { n: "#1", value: BigInt(a.coin.value), stake: 330n, endsBy, served: true };
  assert.deepEqual(dangerLines(sheet), [
    `Most you can lose: #1, burned for good, plus stake 330 sat. You get back ${sats(floor)} and its bag.`,
    "#1 CAN DIE.",
    "Energy: none.",
    `Ends by ${when(endsBy)}.`,
    `If #1 wins: +330 sat, and each expressed trait of the loser that outranks #1's carried trait at its locus has a ${(ABSORB_CHANCE * 100) / 256}% chance to become #1's carried trait.`,
    "There is no concession. Your page finishes the match whether #1 is winning or losing, and so does the server.",
  ]);
  assert.match(dangerLines(sheet, 128)[4]!, / a 50% chance /);
  const free = dangerLines({ ...sheet, stake: 0n, served: false });
  assert.equal(free[0], "Most you can lose: #1, burned for good. You get back 5,330 sat and its bag.");
  assert.match(free[4]!, /^If #1 wins: each expressed trait/);
  assert.equal(free[5], "There is no concession. Your page finishes the match whether #1 is winning or losing.");
});

const fighters = (s: { states: string[] }, rolls: string[]): Pair => [0, 1].map((i) => ({
  serial: BigInt(dm.heroes[i].serial), slot: i, coin: idleHero(1).coin,
  sheet: decode(Sheet, hex.decode(dm.heroes[i].sheet)), state: decode(State, hex.decode(s.states[i]!)), roll: decode(Roll, hex.decode(rolls[i]!)),
})) as unknown as Pair;
interface Burial { states: string[]; before: string[]; decided: string[]; winner: 0 | 1; changed: number; absorbed: string }

test("in session a death match forfeits an acceptor outside the range, waits for its round, runs, is burying once decided, and is freed at its deadline", () => {
  assert.deepEqual(deathLive(world, fighters(dm.forfeit, dm.forfeit.rolls), dm.t), { kind: "forfeit", rating: dm.acceptorRating, ...dm.forfeit.band });
  const reveal = fighters(dm.reveal, dm.reveal.rolls);
  assert.deepEqual(deathLive(world, reveal, dm.t), { kind: "waiting", round: dm.round, at: timeOfRound(dm.round, BEACON) });
  assert.deepEqual(deathLive(world, reveal, dm.t + dm.length - MARGIN), { kind: "deadline" });
  for (const [kind, b] of Object.entries(dm.burials) as [string, Burial][]) {
    assert.equal(deathLive(world, fighters(b, b.before), dm.t).kind, "running", kind);
    assert.deepEqual(deathLive(world, fighters(b, b.decided), dm.t), { kind: "burying", loser: 1 - b.winner }, kind);
  }
});

test("how a death match ended comes from the hero's newest outing: forfeited, freed or buried; a duel's or an older outing is none", () => {
  const fight = { seed: new Uint8Array(32), a: { genome: new Uint8Array(32), level: 1 }, b: { genome: new Uint8Array(32).fill(1), level: 1 }, rounds: 9 };
  const outing = (o: object) => ({ txid: "aa", at: 1, ...o }) as unknown as Outing;
  const match = { kind: "deathMatch", against: 7n, stake: 330n, won: true };
  assert.deepEqual(afterOf(outing({ ...match, how: "forfeit", fight: undefined }), "aa"), { kind: "forfeited", against: 7n, stake: 330n, won: true });
  assert.deepEqual(afterOf(outing({ ...match, how: "fight", fight }), "aa"), { kind: "buried", dead: 7n, stake: 330n, fight });
  assert.deepEqual(afterOf(outing({ kind: "freed", session: "deathMatch" }), "aa"), { kind: "freed" });
  for (const other of [outing({ kind: "freed", session: "duel" }), outing({ ...match, kind: "duel", how: "fight", fight }), undefined]) assert.deepEqual(afterOf(other, "aa"), { kind: "none" });
  assert.deepEqual(afterOf(outing({ kind: "freed", session: "deathMatch" }), "bb"), { kind: "none" }, "an outing that did not make the hero's coin");
});

test("what the winner took is each carried trait the burial changed, now the loser's expressed trait of a higher tier", () => {
  const sheets = dm.heroes.map((h: { sheet: string }) => decode(Sheet, hex.decode(h.sheet)));
  for (const [kind, b] of Object.entries(dm.burials) as [string, Burial][]) {
    const loser = sheets[1 - b.winner].genome as Uint8Array;
    const took = tookOf(sheets[b.winner].genome as Uint8Array, decode(Sheet, hex.decode(b.absorbed)).genome as Uint8Array);
    assert.equal(took.length, b.changed, kind);
    for (const t of took) assert.ok(t.after === expressed(loser, t.locus) && tierOf(t.after) > tierOf(t.before), `${kind} locus ${t.locus}`);
  }
});
