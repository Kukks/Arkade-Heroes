import { test } from "node:test";
import assert from "node:assert/strict";
import { schnorr } from "@noble/curves/secp256k1.js";
import { Mode } from "@arkade/packet-state";
import { NOW, hero, key, owner, signedListing, signedOrder, signedStud, world } from "../../test/board-items.ts";
import { checkListing, decodeListing, encodeListing, signListing, type SignedListing } from "./listings.ts";
import { encodeOrder } from "./orders.ts";
import { encodeStud } from "./stud.ts";

const unsigned = /the hero's owner did not sign this listing$/;

test("a listing's text round-trips at every field's widest value, uses only link-safe characters, and malformed text is refused unquoted", () => {
  const widest: SignedListing = { serial: 2n ** 64n - 1n, epoch: 0xffffn, price: 2n ** 64n - 1n, notAfter: 2n ** 40n - 1n, sig: new Uint8Array(64).fill(0xee) };
  for (const l of [signedListing(hero(1n)), widest]) {
    const text = encodeListing(l);
    assert.match(text, /^[A-Za-z0-9_-]{116}$/);
    assert.deepEqual(decodeListing(text), l);
  }
  const text = encodeListing(signedListing(hero(1n)));
  for (const bad of ["", text.slice(4), text + "AAAA", text + "=", text.slice(0, -1) + "!", ` ${text}`, encodeOrder(signedOrder(hero(1n)))]) {
    assert.throws(() => decodeListing(bad), (e: Error) => e.message === "not an encoded listing", JSON.stringify(bad));
  }
});

test("checkListing accepts the owner's listing and refuses every rewritten field, an old signature on a new epoch or the owner's other hero, and a stud offer read as a listing", () => {
  const h = hero(1n);
  const l = signedListing(h);
  assert.doesNotThrow(() => checkListing(world, l, h, NOW));
  for (const change of [{ price: 40_001n }, { price: 39_999n }, { notAfter: l.notAfter + 1n }, { sig: Uint8Array.from(l.sig, (x, i) => (i === 0 ? x ^ 1 : x)) }]) {
    assert.throws(() => checkListing(world, { ...l, ...change }, h, NOW), unsigned, Object.keys(change)[0]);
  }
  assert.throws(() => checkListing(world, { ...l, epoch: 1n }, hero(1n, { epoch: 1n }), NOW), unsigned);
  const twin = hero(2n);
  assert.throws(() => checkListing(world, { ...l, serial: twin.serial }, twin, NOW), unsigned);
  const stud = encodeStud(signedStud(h));
  assert.equal(stud.length, encodeListing(l).length);
  assert.throws(() => checkListing(world, decodeListing(stud), h, NOW), unsigned);
});

test("checkListing refuses a wrong signer, a moved epoch, a passed expiry, another hero, a hero not idle and a price under the carrier", () => {
  const h = hero(1n);
  const l = signedListing(h);
  assert.throws(() => checkListing(world, signedListing(h, {}, key(6)), h, NOW), unsigned);
  assert.throws(() => checkListing(world, l, hero(1n, { epoch: 1n }), NOW), /the hero's epoch moved$/);
  assert.doesNotThrow(() => checkListing(world, l, h, l.notAfter - 1n));
  assert.throws(() => checkListing(world, l, h, l.notAfter), /the listing expired$/);
  assert.throws(() => checkListing(world, l, hero(2n), NOW), /the listing names another hero$/);
  for (const mode of [Mode.EGG, Mode.SESSION]) assert.throws(() => checkListing(world, l, hero(1n, { mode }), NOW), /the hero is not idle$/);
  assert.throws(() => checkListing(world, signedListing(h, { price: 329n }), h, NOW), /the price is below the carrier$/);
  assert.doesNotThrow(() => checkListing(world, signedListing(h, { price: 330n }), h, NOW));
});

test("signListing signs the hero's current epoch, and its listing passes checkListing", async () => {
  const h = hero(1n, { epoch: 3n });
  const l = await signListing(world, h, { price: 50_000n, notAfter: NOW + 60n }, async (digest) => schnorr.sign(digest, owner));
  assert.equal(l.epoch, 3n);
  assert.doesNotThrow(() => checkListing(world, l, h, NOW));
});
