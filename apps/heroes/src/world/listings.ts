import { schnorr } from "@noble/curves/secp256k1.js";
import { Fields as F, Mode, schema } from "@arkade/packet-state";
import { CARRIER, listingDigest } from "./kernel.ts";
import type { Hero } from "./ledger.ts";
import { fromWire, toWire } from "./orders.ts";
import type { Signer } from "./tx.ts";
import type { World } from "./world.ts";

/** An owner's offer to sell, as boards carry it: a bid of at least `price` may buy the hero until `notAfter` while its epoch holds. */
export interface SignedListing {
  readonly serial: bigint;
  readonly epoch: bigint;
  readonly price: bigint;
  readonly notAfter: bigint;
  readonly sig: Uint8Array;
}

const Wire = schema(0, "listing", [F.int("serial", 8), F.int("epoch", 2), F.int("price", 8), F.int("notAfter", 5), F.bytes("sig", 64)]);

export const encodeListing = (l: SignedListing): string => toWire(Wire, { ...l });

export function decodeListing(text: string): SignedListing {
  const r = fromWire(Wire, text, "listing");
  return { serial: r.serial as bigint, epoch: r.epoch as bigint, price: r.price as bigint, notAfter: r.notAfter as bigint, sig: r.sig as Uint8Array };
}

/** Why `l` cannot sell `hero` at `now`, its signature unchecked; undefined if nothing else stops it. */
export function listingRefusal(l: SignedListing, hero: Hero, now: bigint): string | undefined {
  if (l.serial !== hero.serial) return "the listing names another hero";
  if (l.price < CARRIER) return "the price is below the carrier";
  if (hero.state.mode !== Mode.IDLE) return "the hero is not idle";
  if (l.epoch !== hero.state.epoch) return "the hero's epoch moved";
  if (now >= l.notAfter) return "the listing expired";
  return undefined;
}

export function checkListing(world: World, l: SignedListing, hero: Hero, now: bigint): void {
  const refused = listingRefusal(l, hero, now);
  if (refused) throw new Error(refused);
  const digest = listingDigest({ worldId: world.worldId, serial: l.serial, epoch: l.epoch, price: l.price, notAfter: l.notAfter });
  if (!schnorr.verify(l.sig, digest, hero.sheet.ownerKey as Uint8Array)) throw new Error("the hero's owner did not sign this listing");
}

/** The owner's listing of `hero` at its current epoch; a page posts `encodeListing` of it. */
export async function signListing(world: World, hero: Hero, o: { price: bigint; notAfter: bigint }, sign: Signer): Promise<SignedListing> {
  const l = { serial: hero.serial, epoch: hero.state.epoch as bigint, price: o.price, notAfter: o.notAfter };
  return { ...l, sig: await sign(listingDigest({ worldId: world.worldId, ...l })) };
}
