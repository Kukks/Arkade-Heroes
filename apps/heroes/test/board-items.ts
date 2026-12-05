import { schnorr } from "@noble/curves/secp256k1.js";
import { Mode } from "@arkade/packet-state";
import { listing } from "./listing.ts";
import { MIN_LENGTH, duelTerms } from "../src/world/duel.ts";
import * as K from "../src/world/kernel.ts";
import type { Hero } from "../src/world/ledger.ts";
import type { SignedListing } from "../src/world/listings.ts";
import type { PostedOrder } from "../src/world/orders.ts";
import type { SignedStud } from "../src/world/stud.ts";
import type { World } from "../src/world/world.ts";

export const NOW = 1_850_000_000n;
export const key = (n: number) => new Uint8Array(32).fill(n);
export const owner = key(5);
export const world = listing({ worldId: key(1), duel: { pkScript: new Uint8Array(34).fill(2) }, deathMatch: { pkScript: new Uint8Array(34).fill(4) } });

/** An idle first-generation hero, owned by `priv`'s key, with `state` written over its records. */
export function hero(minted: bigint, state: Readonly<Record<string, bigint>> = {}, priv = owner): Hero {
  const serial = K.serialOf(0n, minted);
  return {
    serial, slot: 0, sheet: K.eggSheet(serial, schnorr.getPublicKey(priv), key(9)), state: { ...K.eggState(serial, 0n), mode: Mode.IDLE, ...state },
    coin: { txid: "00".repeat(32), vout: 0, value: 5_330, script: "", isSpent: false, isUnrolled: false, arkTxId: "", expiresAt: 0, assets: [], commitmentTxids: [] },
  };
}

/** A duel order for `h`'s next session, `over` written before `priv` signs it. */
export function signedOrder(h: Hero, over: Partial<PostedOrder> = {}, priv = owner): PostedOrder {
  const o: PostedOrder = {
    module: world.duel.pkScript.slice(2), serial: h.serial, epoch: h.state.epoch as bigint, nonce: (h.state.sessionNonce as bigint) + 1n,
    stake: 330n, death: 0n, length: BigInt(MIN_LENGTH), low: 0, high: 0xffff_ffff, item: 0, expiry: NOW + 600n, orderSig: new Uint8Array(64), ...over,
  };
  return { ...o, orderSig: schnorr.sign(K.orderDigest({ ...o, energy: 0n, terms: duelTerms(o.low, o.high, o.item), worldId: world.worldId }), priv) };
}

export function signedStud(h: Hero, over: Partial<SignedStud> = {}, priv = owner): SignedStud {
  const s: SignedStud = { serial: h.serial, epoch: h.state.epoch as bigint, studFee: 330n, expiry: NOW + 600n, sig: new Uint8Array(64), ...over };
  return { ...s, sig: schnorr.sign(K.studDigest({ ...s, worldId: world.worldId }), priv) };
}

export function signedListing(h: Hero, over: Partial<SignedListing> = {}, priv = owner): SignedListing {
  const l: SignedListing = { serial: h.serial, epoch: h.state.epoch as bigint, price: 40_000n, notAfter: NOW + 600n, sig: new Uint8Array(64), ...over };
  return { ...l, sig: schnorr.sign(K.listingDigest({ ...l, worldId: world.worldId }), priv) };
}
