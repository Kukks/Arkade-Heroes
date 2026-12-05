import { test } from "node:test";
import assert from "node:assert/strict";
import { schnorr } from "@noble/curves/secp256k1.js";
import { hex } from "@scure/base";
import { NOW, hero, key, owner, signedStud, world as base } from "../../test/board-items.ts";
import { breedDigest, studDigest } from "./kernel.ts";
import type { Hero } from "./ledger.ts";
import { checkStud, decodeStud, encodeStud, offerStud, signBreed } from "./stud.ts";
import type { World } from "./world.ts";

const LANE = new Uint8Array(34).fill(7);
const world = { ...base, manifest: { lanes: [{ id: 0n, breedPrice: 5_000n }] }, lane: () => ({ pkScript: LANE }) } as unknown as World;
const lane = { script: hex.encode(LANE) };
const other = key(6);
const o = { t: NOW, round: 9_000_000, notAfter: NOW + 40n };

function signer(priv: Uint8Array) {
  const asked: Uint8Array[] = [];
  return Object.assign(async (d: Uint8Array) => {
    asked.push(d);
    return schnorr.sign(d, priv);
  }, { asked });
}

const digest = (dam: Hero, sire: Hero, studFee: bigint) => breedDigest({
  worldId: world.worldId, dam: dam.serial, seq: dam.state.seq as bigint, sire: sire.serial, sireSheet: sire.sheet,
  round: BigInt(o.round), fee: 5_000n, studFee, notAfter: o.notAfter,
});

test("offerStud signs the sire's epoch, fee and expiry, and the text a page posts checks out until the epoch moves", async () => {
  const sire = hero(1n, { epoch: 3n });
  const sign = signer(owner);
  const s = await offerStud(world, sire, { studFee: 330n, expiry: NOW + 600n }, sign);
  assert.deepEqual(sign.asked, [studDigest({ worldId: world.worldId, serial: sire.serial, epoch: 3n, studFee: 330n, expiry: NOW + 600n })]);
  assert.doesNotThrow(() => checkStud(world, decodeStud(encodeStud(s)), sire, NOW));
  assert.throws(() => checkStud(world, s, hero(1n, { epoch: 4n }), NOW), /the sire's epoch moved/);
});

test("signBreed signs the breed digest at the lane's price: no stud fee for one owner's pair, the stud's fee and offer for another owner's sire", async () => {
  const dam = hero(1n), own = hero(2n), stranger = hero(3n, {}, other);
  let sign = signer(owner);
  const same = await signBreed(world, dam, own, lane, o, sign);
  assert.deepEqual(sign.asked, [digest(dam, own, 0n)]);
  assert.deepEqual({ ...same, sig: null }, { ...o, fee: 5_000n, studFee: 0n, sig: null });
  assert.ok(schnorr.verify(same.sig, digest(dam, own, 0n), dam.sheet.ownerKey as Uint8Array));

  const stud = signedStud(stranger, {}, other);
  sign = signer(owner);
  const bred = await signBreed(world, dam, stranger, lane, { ...o, stud }, sign);
  assert.deepEqual(sign.asked, [digest(dam, stranger, 330n)]);
  assert.deepEqual({ ...bred, sig: null }, { ...o, fee: 5_000n, studFee: 330n, sig: null, stud: { expiry: stud.expiry, sig: stud.sig } });
});

test("signBreed signs nothing for a stale or expired stud offer, a missing one, one between one owner's heroes, or another lane", async () => {
  const dam = hero(1n), stranger = hero(3n, {}, other);
  const stud = signedStud(stranger, {}, other);
  const sign = signer(owner);
  await assert.rejects(signBreed(world, dam, hero(3n, { epoch: 1n }, other), lane, { ...o, stud }, sign), /the sire's epoch moved/);
  await assert.rejects(signBreed(world, dam, stranger, lane, { ...o, t: stud.expiry, stud }, sign), /the offer expired/);
  await assert.rejects(signBreed(world, dam, stranger, lane, o, sign), /breeds only on its owner's stud offer/);
  await assert.rejects(signBreed(world, dam, hero(2n), lane, { ...o, stud: signedStud(hero(2n)) }, sign), /no stud offer between one owner's heroes/);
  await assert.rejects(signBreed(world, dam, hero(2n), { script: "00" }, o, sign), /is not a lane of this world/);
  assert.equal(sign.asked.length, 0);
});
