import { test } from "node:test";
import assert from "node:assert/strict";
import { bech32m } from "@scure/base";
import { schnorr } from "@noble/curves/secp256k1.js";
import { decodeDestination, encodeDestination, signCard, verifyCard } from "./card.ts";

const world = { worldId: new Uint8Array(32).fill(7) };
const key = (b: number) => {
  const priv = new Uint8Array(32).fill(b);
  return { priv, pub: schnorr.getPublicKey(priv), sign: async (m: Uint8Array) => schnorr.sign(m, priv) };
};
const owner = key(1);
const program = new Uint8Array(32).fill(9);

test("a destination round-trips through its hero1 text form", async () => {
  const d = { key: owner.pub, program, card: await signCard(world.worldId, program, owner.sign) };
  const text = encodeDestination(d);
  assert.match(text, /^hero1/);
  assert.deepEqual(decodeDestination(world, text), d);
  assert.equal(verifyCard(world.worldId, d), true);
});

test("a card signed by another key is refused", async () => {
  const d = { key: owner.pub, program, card: await signCard(world.worldId, program, key(2).sign) };
  assert.equal(verifyCard(world.worldId, d), false);
  assert.throws(() => decodeDestination(world, encodeDestination(d)), /payout card/);
});

test("a card for another world is refused", async () => {
  const d = { key: owner.pub, program, card: await signCard(new Uint8Array(32).fill(8), program, owner.sign) };
  assert.throws(() => decodeDestination(world, encodeDestination(d)), /payout card/);
});

test("a wrong prefix is refused", async () => {
  const d = { key: owner.pub, program, card: await signCard(world.worldId, program, owner.sign) };
  const words = bech32m.toWords(new Uint8Array([...d.key, ...d.program, ...d.card]));
  assert.throws(() => decodeDestination(world, bech32m.encode("bark", words, false)), /prefix bark/);
});
