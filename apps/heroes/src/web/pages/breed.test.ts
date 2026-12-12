import { test } from "node:test";
import assert from "node:assert/strict";
import { schnorr } from "@noble/curves/secp256k1.js";
import { hex } from "@scure/base";
import { CSVMultisigTapscript } from "@arkade-os/sdk";
import { Mode, Roll, Sheet, State, decode, type Schema } from "@arkade/packet-state";
import { NOW, hero, key, signedStud, world as base } from "../../../test/board-items.ts";
import { breed } from "../../world/actions.ts";
import { CARRIER } from "../../world/kernel.ts";
import type { Coin, Hero } from "../../world/ledger.ts";
import { instantiate, type Deps } from "../../world/world.ts";
import { breedPreset, breedRefusal, builderRefusal, offerRefusal, previewOf, studProblem, when, type Pair } from "./breed.ts";

const FEE = 5_000n;
const now = Number(NOW);
const op = schnorr.getPublicKey(key(2));
const deps: Deps = {
  operator: { getInfo: async () => ({
    signerPubkey: "02" + hex.encode(op), network: "regtest", unilateralExitDelay: 10n,
    checkpointTapscript: hex.encode(CSVMultisigTapscript.encode({ timelock: { type: "blocks", value: 10n }, pubkeys: [op] }).script),
  }) } as Deps["operator"],
  indexer: {} as Deps["indexer"],
};
const world = await instantiate({
  network: "regtest", operator: "http://localhost:7070", signer: "02" + hex.encode(op), genesis: hex.encode(base.worldId), publisher: hex.encode(op),
  renewWindow: 43_200, lanes: [{ id: 0n, seqSupply: 1000n, treasury: "bb".repeat(32), price: 10_000n, script: "", breedPrice: FEE }],
  wilds: { trophy: "ab".repeat(32) + "0000", stockWindow: 50_400 }, duel: { poolWindow: 68_400, roundCap: 20 }, deathMatch: { poolWindow: 68_400 },
}, deps);
const lane: Coin = {
  txid: "00".repeat(32), vout: 0, value: 1_000, script: hex.encode(world.lane(0n).pkScript), isSpent: false, isUnrolled: false, arkTxId: "", expiresAt: now + 86_400, commitmentTxids: [],
  assets: [[world.assets.heroCtrl, "1"], [world.assets.seq, "990"], [world.assets.gen0, "40"]].map(([assetId, amount]) => ({ assetId: assetId!, amount: amount! })),
};
const name = (s: bigint) => `#${s & 0xffffffffn}`;
const other = key(6);
const valued = (h: Hero, value: number, expiresAt = now + 86_400): Hero => ({ ...h, coin: { ...h.coin, value, expiresAt } });
const withState = (h: Hero, state: Record<string, bigint>): Hero => ({ ...h, state: { ...h.state, ...state } });

const dam = valued(hero(1n), 6_330);
const own: Pair = { dam, sire: valued(hero(2n), 330) };
const kinSire = valued({ ...hero(3n, {}, other), sheet: { ...hero(3n, {}, other).sheet, generation: 1n, dam: dam.serial } }, 330);
const stud: Pair = { dam, sire: kinSire, stud: signedStud(kinSire, {}, other) };
const terms = (p: Pair) => ({
  t: NOW, round: 9_000_000, fee: FEE, studFee: p.stud?.studFee ?? 0n, notAfter: NOW + 40n, sig: new Uint8Array(64),
  ...(p.stud && { stud: { expiry: p.stud.expiry, sig: p.stud.sig } }),
});

function built(p: Pair) {
  const { outputs, packets } = breed(world, p.dam, p.sire, lane, terms(p)).spec;
  const record = (s: Schema, i: number) => decode(s, packets![s.type]!.subarray(i * s.size, (i + 1) * s.size));
  return {
    generation: Number(record(Sheet, 2).generation), kin: (record(Roll, 0).data as Uint8Array)[0] === 1,
    fee: outputs[4]!.amount, studFee: outputs[5]?.amount ?? 0n, purse: BigInt(p.dam.coin.value) - CARRIER, after: outputs[0]!.amount - CARRIER,
    damRest: Number((record(State, 0).fertileAt as bigint) - NOW), sireRest: Number((record(State, 1).fertileAt as bigint) - NOW),
  };
}

test("a pair link selects distinct hatched heroes owned by the player and leaves offers manual", () => {
  const a = String(dam.serial), b = String(own.sire.serial);
  const pick = (query: string, heroes = [dam, own.sire]) => breedPreset(new URLSearchParams(query), heroes, dam.sheet.ownerKey as Uint8Array);
  const link = `hero=${a}&sire=${b}`;
  const first = { preset: a, partner: "" }, empty = { preset: "", partner: "" };
  assert.deepEqual(pick(link, []), empty);
  assert.deepEqual(pick(`${link}&form=3`), { preset: a, partner: b });
  assert.deepEqual(pick(`hero=${b}&sire=${a}`), { preset: b, partner: a });
  assert.deepEqual(pick(`hero=${a}`), first);
  assert.deepEqual(pick(`${link}&tab=stud`), first);
  assert.deepEqual(pick(`${link}&sire=${b}`), first);
  assert.deepEqual(pick(`${link}&hero=${a}`), empty);
  assert.deepEqual(pick(`sire=${b}`), empty);
  for (const id of ["", "0", "00" + b, a, "1e2", "stud:" + b, b + " ", String(kinSire.serial)]) {
    assert.deepEqual(pick(`hero=${a}&sire=${id}`, [dam, own.sire, kinSire]), first);
  }
  assert.deepEqual(pick(link, [withState(dam, { mode: Mode.EGG }), own.sire]), empty);
  assert.deepEqual(pick(link, [dam, withState(own.sire, { mode: Mode.EGG })]), first);
  assert.deepEqual(pick(`hero=${kinSire.serial}&sire=${b}`, [kinSire, own.sire]), empty);
});

test("the preview's numbers are the builder's, for a same-owner pair and a kin stud pair", () => {
  assert.deepEqual(previewOf(FEE, own), { generation: 1, kin: false, fee: 5_000n, studFee: 0n, purse: 6_000n, after: 670n, damRest: 21_600, sireRest: 21_600 });
  assert.deepEqual(previewOf(FEE, stud), { generation: 2, kin: true, fee: 5_000n, studFee: 330n, purse: 6_000n, after: 340n, damRest: 21_600, sireRest: 28_800 });
  for (const p of [own, stud]) assert.deepEqual(previewOf(FEE, p), built(p));
});

test("a short purse is refused exactly where the builder refuses it, by the sats it lacks", () => {
  const at = (value: number): Pair => ({ ...stud, dam: valued(dam, value) });
  assert.equal(breedRefusal(world, at(5_989), FEE, now, name), "#1's purse is short by 1 sat.");
  assert.throws(() => breed(world, at(5_989).dam, kinSire, lane, terms(stud)), /purse pays the breeding/);
  assert.equal(builderRefusal(world, at(5_989), lane, terms(stud)), "This pair cannot breed now.");
  assert.equal(breedRefusal(world, at(5_990), FEE, now, name), null);
  assert.equal(builderRefusal(world, at(5_990), lane, terms(stud)), null);
});

test("a stale epoch, an expired offer and another key's signature each stop a stud pair before anything is signed", () => {
  assert.equal(breedRefusal(world, stud, FEE, now, name), null);
  assert.equal(breedRefusal(world, { ...stud, sire: withState(kinSire, { epoch: 1n }) }, FEE, now, name), "#3's stud offer was withdrawn.");
  assert.equal(breedRefusal(world, stud, FEE, Number(stud.stud!.expiry), name), "#3's stud offer expired.");
  assert.equal(studProblem(world, signedStud(kinSire, {}, key(7)), kinSire, NOW, name), "#3's stud offer does not check out.");
  assert.equal(offerRefusal(kinSire, 329n, NOW + 600n, NOW, name), "A stud fee is 0 or at least 330 sat.");
  assert.equal(offerRefusal(kinSire, 0n, NOW + 600n, NOW, name), null);
});

test("a parent resting, out of breeds, unhatched or due for renewal is named in the refusal", () => {
  const sire = (state: Record<string, bigint>) => ({ ...stud, sire: withState(kinSire, state) });
  assert.equal(breedRefusal(world, sire({ fertileAt: NOW + 3_600n }), FEE, now, name), `#3 is resting until ${when(NOW + 3_600n)}.`);
  assert.equal(breedRefusal(world, sire({ breedsLeft: 0n }), FEE, now, name), "#3 has no breeds left.");
  assert.equal(breedRefusal(world, { ...own, sire: withState(own.sire, { mode: 1n }) }, FEE, now, name), "#2 has not hatched yet.");
  assert.equal(breedRefusal(world, { ...own, dam: valued(dam, 6_330, now + 600) }, FEE, now, name), "#1 is temporarily unavailable for breeding.");
  assert.equal(breedRefusal(world, { ...stud, sire: valued(kinSire, 330, now + 600) }, FEE, now, name), "#3 is temporarily unavailable for breeding.");
});
