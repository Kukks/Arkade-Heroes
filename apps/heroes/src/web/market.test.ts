import assert from "node:assert/strict";
import { test } from "node:test";
import { schnorr } from "@noble/curves/secp256k1.js";
import { Mode } from "@arkade/packet-state";
import { NOW, hero, key, owner, signedListing, world } from "../../test/board-items.ts";
import type { Coin } from "../world/ledger.ts";
import { bidEnd, canBid, cancelOnRenewal, listingRow, takeRecovery } from "./market.ts";

const now = Number(NOW);
const day = 86_400n;
const signerKey = schnorr.getPublicKey(owner);
const otherKey = schnorr.getPublicKey(key(6));
const h = hero(1n);
const listing = signedListing(h);

test("a listing ending within 24 hours gives the bid its earlier end", () => {
  assert.equal(bidEnd(NOW + 3_600n, now), NOW + 3_600n);
});

test("a listing lasting a day or longer gives the bid a 24-hour end", () => {
  for (const end of [NOW + day, NOW + 2n * day]) assert.equal(bidEnd(end, now), NOW + day);
});

test("a valid listing has a Bid button only for a different owner", () => {
  const row = listingRow(world, listing, h, NOW);
  assert.ok(row);
  assert.equal(canBid(row, signerKey), false);
  assert.equal(canBid(row, otherKey), true);
});

test("an expired, missing, busy, moved, underpriced or wrongly signed listing is hidden", () => {
  assert.equal(listingRow(world, listing, h, listing.notAfter), undefined);
  assert.equal(listingRow(world, listing, undefined, NOW), undefined);
  assert.equal(listingRow(world, listing, hero(1n, { mode: Mode.SESSION }), NOW), undefined);
  assert.equal(listingRow(world, listing, hero(1n, { epoch: 1n }), NOW), undefined);
  assert.equal(listingRow(world, listing, hero(2n), NOW), undefined);
  assert.equal(listingRow(world, signedListing(h, { price: 329n }), h, NOW), undefined);
  assert.equal(listingRow(world, signedListing(h, {}, key(6)), h, NOW), undefined);
});

const atRenewal = { manifest: { renewWindow: 43_200 } };
const open = (changes: Partial<Coin> = {}): Coin => ({ ...h.coin, isSpent: false, arkTxId: "", expiresAt: now + 43_200, ...changes });

test("an idle market coin inside the hero renewal window or with no known expiry is cancelled", () => {
  assert.equal(cancelOnRenewal(atRenewal, open({ expiresAt: now + 43_199 }), now), true);
  assert.equal(cancelOnRenewal(atRenewal, open({ expiresAt: undefined }), now), true);
});

test("a market coin at the renewal boundary, already spent or in use is left alone", () => {
  assert.equal(cancelOnRenewal(atRenewal, open(), now), false);
  assert.equal(cancelOnRenewal(atRenewal, open({ isSpent: true, expiresAt: now }), now), false);
  assert.equal(cancelOnRenewal(atRenewal, open({ arkTxId: "match", expiresAt: now }), now), false);
});

test("a recovered funded take asks for confirmation until the player approves the fill", () => {
  assert.equal(takeRecovery(undefined, open(), false), "wait");
  assert.equal(takeRecovery(open(), open(), false), "confirm");
  assert.equal(takeRecovery(open(), open(), true), "fill");
  assert.equal(takeRecovery(open(), open({ isSpent: true }), true), "wait");
});

test("a recovered accepted take finishes only its saved transaction even when the input is marked spent", () => {
  for (const isSpent of [false, true]) assert.equal(takeRecovery(open({ arkTxId: "fill", isSpent }), undefined, true, "fill"), "finish");
  assert.equal(takeRecovery(open({ arkTxId: "other" }), open(), true, "fill"), "wait");
  assert.equal(takeRecovery(open({ arkTxId: "other", isSpent: true }), open(), true, "fill"), "closed");
});
