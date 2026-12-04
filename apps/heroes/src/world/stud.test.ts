import { test } from "node:test";
import assert from "node:assert/strict";
import { Mode } from "@arkade/packet-state";
import { NOW, hero, key, signedOrder, signedStud, world } from "../../test/board-items.ts";
import { encodeOrder } from "./orders.ts";
import { checkStud, decodeStud, encodeStud, type SignedStud } from "./stud.ts";

const unsigned = /the sire's owner did not sign this offer$/;

test("a stud offer's text round-trips at every field's widest value, uses only link-safe characters, and malformed text is refused unquoted", () => {
  const widest: SignedStud = { serial: 2n ** 64n - 1n, epoch: 0xffffn, studFee: 2n ** 64n - 1n, expiry: 2n ** 40n - 1n, sig: new Uint8Array(64).fill(0xee) };
  for (const s of [signedStud(hero(1n)), widest]) {
    const text = encodeStud(s);
    assert.match(text, /^[A-Za-z0-9_-]{116}$/);
    assert.deepEqual(decodeStud(text), s);
  }
  const text = encodeStud(signedStud(hero(1n)));
  for (const bad of ["", text.slice(4), text + "AAAA", text + "=", text.slice(0, -1) + "!", ` ${text}`, encodeOrder(signedOrder(hero(1n)))]) {
    assert.throws(() => decodeStud(bad), (e: Error) => e.message === "not an encoded stud offer", JSON.stringify(bad));
  }
});

test("checkStud accepts the sire owner's offer and refuses every rewritten field, and an old signature carried onto a new epoch or the owner's other hero", () => {
  const h = hero(1n);
  const s = signedStud(h);
  assert.doesNotThrow(() => checkStud(world, s, h, NOW));
  for (const change of [{ studFee: 331n }, { studFee: 0n }, { expiry: s.expiry + 1n }, { sig: Uint8Array.from(s.sig, (x, i) => (i === 0 ? x ^ 1 : x)) }]) {
    assert.throws(() => checkStud(world, { ...s, ...change }, h, NOW), unsigned, Object.keys(change)[0]);
  }
  assert.throws(() => checkStud(world, { ...s, epoch: 1n }, hero(1n, { epoch: 1n }), NOW), unsigned);
  const twin = hero(2n);
  assert.throws(() => checkStud(world, { ...s, serial: twin.serial }, twin, NOW), unsigned);
});

test("checkStud refuses a wrong signer, a stale epoch, a passed expiry, another hero, a spent sire and a fee under the carrier", () => {
  const h = hero(1n);
  const s = signedStud(h);
  assert.throws(() => checkStud(world, signedStud(h, {}, key(6)), h, NOW), unsigned);
  assert.throws(() => checkStud(world, s, hero(1n, { epoch: 1n }), NOW), /the sire's epoch moved/);
  assert.doesNotThrow(() => checkStud(world, s, h, s.expiry - 1n));
  assert.throws(() => checkStud(world, s, h, s.expiry), /the offer expired/);
  assert.throws(() => checkStud(world, s, hero(2n), NOW), /the offer names another hero/);
  assert.throws(() => checkStud(world, s, hero(1n, { breedsLeft: 0n }), NOW), /the sire has no breeds left/);
  assert.doesNotThrow(() => checkStud(world, s, hero(1n, { breedsLeft: 0n, mode: Mode.EGG }), NOW));
  assert.doesNotThrow(() => checkStud(world, s, hero(1n, { mode: Mode.SESSION }), NOW));
  for (const studFee of [1n, 329n]) assert.throws(() => checkStud(world, signedStud(h, { studFee }), h, NOW), /stud fee is neither 0 nor at least the carrier/);
  assert.doesNotThrow(() => checkStud(world, signedStud(h, { studFee: 0n }), h, NOW));
});
