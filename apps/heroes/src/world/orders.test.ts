import { test } from "node:test";
import assert from "node:assert/strict";
import { schnorr } from "@noble/curves/secp256k1.js";
import { Mode } from "@arkade/packet-state";
import { NOW, hero, key, owner, signedOrder, world } from "../../test/board-items.ts";
import { orderDeathMatch } from "./death-match.ts";
import { MAX_DUEL, MIN_LENGTH, acceptDuel, orderDuel } from "./duel.ts";
import type { Hero } from "./ledger.ts";
import { orderEntry, checkOrder, decodeOrder, encodeOrder, postedOf, type PostedOrder } from "./orders.ts";
import { moduleAt, moduleMap, type Contract, type Derived, type World } from "./world.ts";

const unsigned = /the orderer's owner did not sign this order$/;
const entering = { ...world, manifest: { renewWindow: 43_200 } } as unknown as World;
const lasting = (h: Hero): Hero => ({ ...h, coin: { ...h.coin, expiresAt: Number(NOW) + 100_000 } });
const flip = (b: Uint8Array) => Uint8Array.from(b, (x, i) => (i === 0 ? x ^ 1 : x));

test("an expired listed order is refused with its module id", () => {
  const h = hero(1n);
  assert.throws(() => checkOrder(world, signedOrder(h, { expiry: NOW }), h, NOW), /^Error: duel\.1: the order expired$/);
});

test("a closing duel version accepts a previously signed order and refuses a new order", async () => {
  const first = moduleAt(world, world.duel.pkScript.slice(2)) as Derived;
  const pkScript = Uint8Array.of(...first.contract.pkScript.subarray(0, 2), ...key(3));
  const entry: Derived = { ...first, id: "duel.2", status: "closing", args: { roundCap: 4 },
    script: Buffer.from(pkScript).toString("hex"), contract: { pkScript } as Contract };
  const closing = { ...entering, modules: moduleMap([...world.modules.values(), entry]) };
  const orderer = lasting(hero(1n)), acceptor = lasting(hero(2n));
  const o = signedOrder(orderer, { module: pkScript.slice(2) });
  const order = checkOrder(closing, o, orderer, NOW);
  const sign = async (digest: Uint8Array) => schnorr.sign(digest, owner);
  assert.equal((await acceptDuel(closing, entry, order, orderer, acceptor, NOW + 60n, sign, NOW)).acceptSig.length, 64);
  await assert.rejects(orderDuel(closing, entry, orderer, { ...o, length: Number(o.length) }, sign), /duel\.2: .*closing/);
});

test("an order's text round-trips at every field's widest value, uses only link-safe characters, and malformed text is refused unquoted", () => {
  const widest: PostedOrder = {
    module: new Uint8Array(32).fill(0xff), serial: 2n ** 64n - 1n, epoch: 0xffffn, nonce: 0xffff_ffffn, stake: 2n ** 64n - 1n, death: 1n,
    length: 0xffff_ffffn, low: 0xffff_ffff, high: 0xffff_ffff, item: 0xff, expiry: 2n ** 40n - 1n, orderSig: new Uint8Array(64).fill(0xee),
  };
  for (const o of [signedOrder(hero(1n)), widest]) {
    const text = encodeOrder(o);
    assert.match(text, /^[A-Za-z0-9_-]{183}$/);
    assert.deepEqual(decodeOrder(text), o);
  }
  assert.throws(() => encodeOrder({ ...widest, epoch: 0x1_0000n }), /overflows 2 bytes/);
  const text = encodeOrder(signedOrder(hero(1n)));
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  const loose = text.slice(0, -1) + alphabet[alphabet.indexOf(text.at(-1)!) ^ 1];
  for (const bad of ["", text.slice(4), text + "AAAA", text + "==", text.slice(0, -1) + "!", ` ${text}`, loose]) {
    assert.throws(() => decodeOrder(bad), (e: Error) => e.message === "not an encoded order", JSON.stringify(bad));
  }
});

test("postedOf carries an order orderDuel signed through its text to checkOrder, which returns it in acceptDuel's shape", async () => {
  const h = hero(1n, { epoch: 3n, sessionNonce: 7n });
  const order = await orderDuel(entering, orderEntry(entering, entering.duel.pkScript.slice(2))!, lasting(h), { stake: 330n, length: MIN_LENGTH, low: 10, high: 20, expiry: NOW + 600n }, async (d) => schnorr.sign(d, owner));
  const posted = postedOf(order, h);
  assert.deepEqual([posted.epoch, posted.nonce, posted.low, posted.high], [3n, 8n, 10, 20]);
  assert.deepEqual(checkOrder(world, decodeOrder(encodeOrder(posted)), h, NOW), order);
  const terms = Uint8Array.from(order.terms.terms);
  terms[31] = 1;
  assert.throws(() => postedOf({ ...order, terms: { ...order.terms, terms } }, h), /not a rating range/);
  assert.throws(() => postedOf({ ...order, terms: { ...order.terms, energy: 1n } }, h), /spends no energy/);
});

test("a death match order travels and checks like a duel order, and the Death Match module takes death 1 only", async () => {
  const h = hero(1n, { sessionNonce: 2n });
  const order = await orderDeathMatch(entering, orderEntry(entering, entering.deathMatch.pkScript.slice(2))!, lasting(h), { stake: 330n, length: MAX_DUEL, low: 10, high: 20, expiry: NOW + 600n }, async (d) => schnorr.sign(d, owner));
  assert.deepEqual(checkOrder(world, decodeOrder(encodeOrder(postedOf(order, h))), h, NOW), order);
  const module = world.deathMatch.pkScript.slice(2);
  for (const o of [signedOrder(h, { module }), signedOrder(h, { death: 1n })]) assert.throws(() => checkOrder(world, o, h, NOW), /not an order for a module of this world$/);
  assert.throws(() => checkOrder(world, signedOrder(h, { module, death: 1n, stake: 329n }), h, NOW), /stake is neither 0 nor at least the carrier/);
});

test("checkOrder refuses every rewritten field, and an old signature carried onto a new epoch, a new nonce or the owner's other hero", () => {
  const h = hero(1n);
  const o = signedOrder(h);
  assert.equal(checkOrder(world, o, h, NOW).orderSig, o.orderSig);
  const rewrites: Partial<PostedOrder>[] = [{ stake: 331n }, { stake: 0n }, { length: o.length + 1n }, { low: 1 }, { high: 0xffff_fffe }, { item: 1 }, { expiry: o.expiry + 1n }, { orderSig: flip(o.orderSig) }];
  for (const change of rewrites) assert.throws(() => checkOrder(world, { ...o, ...change }, h, NOW), unsigned, Object.keys(change)[0]);
  for (const change of [{ module: key(3) }, { death: 1n }]) {
    assert.throws(() => checkOrder(world, { ...o, ...change }, h, NOW), /not an order for a module of this world$/);
  }
  assert.throws(() => checkOrder(world, { ...o, epoch: 1n }, hero(1n, { epoch: 1n }), NOW), unsigned);
  assert.throws(() => checkOrder(world, { ...o, nonce: 2n }, hero(1n, { sessionNonce: 1n }), NOW), unsigned);
  const twin = hero(2n);
  assert.throws(() => checkOrder(world, { ...o, serial: twin.serial }, twin, NOW), unsigned);
});

test("checkOrder refuses a wrong signer, a stale nonce or epoch, a passed expiry, a hero in a session, another module and another hero", () => {
  const h = hero(1n);
  const o = signedOrder(h);
  assert.throws(() => checkOrder(world, signedOrder(h, {}, key(6)), h, NOW), unsigned);
  assert.throws(() => checkOrder(world, o, hero(1n, { sessionNonce: 1n }), NOW), /nonce is not the orderer's next session nonce/);
  assert.throws(() => checkOrder(world, o, hero(1n, { epoch: 1n }), NOW), /the orderer's epoch moved/);
  assert.doesNotThrow(() => checkOrder(world, o, h, o.expiry - 1n));
  assert.throws(() => checkOrder(world, o, h, o.expiry), /the order expired/);
  assert.throws(() => checkOrder(world, o, hero(1n, { mode: Mode.SESSION }), NOW), /the orderer is not idle/);
  assert.throws(() => checkOrder(world, o, hero(1n, { mode: Mode.EGG }), NOW), /the orderer is not idle/);
  assert.throws(() => checkOrder(world, signedOrder(h, { module: key(3) }), h, NOW), /not an order for a module of this world/);
  assert.throws(() => checkOrder(world, o, hero(2n), NOW), /the order names another hero/);
});

test("checkOrder refuses what orderDuel never signs: a stake under the carrier, a session length outside the duel's, an empty rating range", () => {
  const h = hero(1n);
  for (const stake of [1n, 329n]) assert.throws(() => checkOrder(world, signedOrder(h, { stake }), h, NOW), /stake is neither 0 nor at least the carrier/);
  for (const stake of [0n, 330n]) assert.doesNotThrow(() => checkOrder(world, signedOrder(h, { stake }), h, NOW));
  for (const length of [MIN_LENGTH - 1, MAX_DUEL + 1]) {
    assert.throws(() => checkOrder(world, signedOrder(h, { length: BigInt(length) }), h, NOW), /session length is outside the module's range/);
  }
  for (const length of [MIN_LENGTH, MAX_DUEL]) assert.doesNotThrow(() => checkOrder(world, signedOrder(h, { length: BigInt(length) }), h, NOW));
  assert.throws(() => checkOrder(world, { ...signedOrder(h), low: 5, high: 4 }, h, NOW), /the rating range is empty/);
});
