import { schnorr } from "@noble/curves/secp256k1.js";
import { hex } from "@scure/base";
import { Fields as F, Mode, schema } from "@arkade/packet-state";
import type { BreedTerms } from "./actions.ts";
import { CARRIER, breedDigest, studDigest } from "./kernel.ts";
import type { Coin, Hero } from "./ledger.ts";
import { fromWire, toWire } from "./orders.ts";
import type { Signer } from "./tx.ts";
import type { World } from "./world.ts";

/** A sire owner's standing offer, as boards and links carry it: a dam's owner may breed against it until `expiry` while the sire's epoch holds. */
export interface SignedStud {
  readonly serial: bigint;
  readonly epoch: bigint;
  readonly studFee: bigint;
  readonly expiry: bigint;
  readonly sig: Uint8Array;
}

const Wire = schema(0, "stud", [F.int("serial", 8), F.int("epoch", 2), F.int("studFee", 8), F.int("expiry", 5), F.bytes("sig", 64)]);

export const encodeStud = (s: SignedStud): string => toWire(Wire, { ...s });

export function decodeStud(text: string): SignedStud {
  const r = fromWire(Wire, text, "stud offer");
  return { serial: r.serial as bigint, epoch: r.epoch as bigint, studFee: r.studFee as bigint, expiry: r.expiry as bigint, sig: r.sig as Uint8Array };
}

/** Why `s` cannot serve a breeding with `sire` at `now`, its signature unchecked; undefined if nothing else stops it. */
export function studRefusal(s: SignedStud, sire: Hero, now: bigint): string | undefined {
  if (s.serial !== sire.serial) return "the offer names another hero";
  if (s.studFee !== 0n && s.studFee < CARRIER) return "the stud fee is neither 0 nor at least the carrier";
  // Only an egg gains breeds, when it hatches, so a hatched sire with none left can never serve again.
  if (sire.state.mode !== Mode.EGG && (sire.state.breedsLeft as bigint) < 1n) return "the sire has no breeds left";
  if (s.epoch !== sire.state.epoch) return "the sire's epoch moved";
  if (now >= s.expiry) return "the offer expired";
  return undefined;
}

export function checkStud(world: World, s: SignedStud, sire: Hero, now: bigint): void {
  const refused = studRefusal(s, sire, now);
  if (refused) throw new Error(refused);
  const digest = studDigest({ worldId: world.worldId, serial: s.serial, epoch: s.epoch, studFee: s.studFee, expiry: s.expiry });
  if (!schnorr.verify(s.sig, digest, sire.sheet.ownerKey as Uint8Array)) throw new Error("the sire's owner did not sign this offer");
}

/** The sire owner's offer at the sire's current epoch; a page posts `encodeStud` of it. */
export async function offerStud(world: World, sire: Hero, o: { studFee: bigint; expiry: bigint }, sign: Signer): Promise<SignedStud> {
  const s = { serial: sire.serial, epoch: sire.state.epoch as bigint, studFee: o.studFee, expiry: o.expiry };
  return { ...s, sig: await sign(studDigest({ worldId: world.worldId, ...s })) };
}

/** The dam owner's terms for `breed` through `lane`: a sire of another owner breeds only on that owner's `stud`, checked at `t`. */
export async function signBreed(world: World, dam: Hero, sire: Hero, lane: Pick<Coin, "script">,
  o: { t: bigint; round: number; notAfter: bigint; stud?: SignedStud }, sign: Signer): Promise<BreedTerms> {
  const l = world.manifest.lanes.find((x) => hex.encode(world.lane(x.id).pkScript) === lane.script);
  if (!l) throw new Error(`${lane.script} is not a lane of this world`);
  const own = hex.encode(sire.sheet.ownerKey as Uint8Array) === hex.encode(dam.sheet.ownerKey as Uint8Array);
  if (own && o.stud) throw new Error("no stud offer between one owner's heroes");
  if (!own && !o.stud) throw new Error("a sire of another owner breeds only on its owner's stud offer");
  if (o.stud) checkStud(world, o.stud, sire, o.t);
  const studFee = o.stud?.studFee ?? 0n;
  const sig = await sign(breedDigest({
    worldId: world.worldId, dam: dam.serial, seq: dam.state.seq as bigint, sire: sire.serial, sireSheet: sire.sheet,
    round: BigInt(o.round), fee: l.breedPrice, studFee, notAfter: o.notAfter,
  }));
  return { t: o.t, round: o.round, fee: l.breedPrice, studFee, notAfter: o.notAfter, sig, ...(o.stud && { stud: { expiry: o.stud.expiry, sig: o.stud.sig } }) };
}
