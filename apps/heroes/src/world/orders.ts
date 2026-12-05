import { schnorr } from "@noble/curves/secp256k1.js";
import { base64urlnopad, hex } from "@scure/base";
import { Fields as F, Mode, decode, encode, schema, type RecordData, type Schema } from "@arkade/packet-state";
import { MAX_DUEL, MIN_LENGTH, duelTerms, type DuelOrder } from "./duel.ts";
import { CARRIER, orderDigest } from "./kernel.ts";
import type { Hero } from "./ledger.ts";
import type { World } from "./world.ts";

/** An order as boards and links carry it: every field `orderDigest` covers, energy aside, which a posted order never spends. */
export interface PostedOrder {
  readonly module: Uint8Array;
  readonly serial: bigint;
  readonly epoch: bigint;
  readonly nonce: bigint;
  readonly stake: bigint;
  readonly death: bigint;
  readonly length: bigint;
  readonly low: number;
  readonly high: number;
  readonly item: number;
  readonly expiry: bigint;
  readonly orderSig: Uint8Array;
}

/** A record's fixed-width little-endian bytes as unpadded base64url. */
export const toWire = (s: Schema, rec: RecordData): string => base64urlnopad.encode(encode(s, rec));

/** The decoder refuses padding and non-zero spare bits, so each record has one text; a refusal never quotes the text. */
export function fromWire(s: Schema, text: string, what: string): RecordData {
  let bytes: Uint8Array | undefined;
  try {
    bytes = base64urlnopad.decode(text);
  } catch {}
  if (bytes?.length !== s.size) throw new Error(`not an encoded ${what}`);
  return decode(s, bytes);
}

// Each width is the digest's, so a decoded order always fits its digest.
const Wire = schema(0, "order", [
  F.bytes("module", 32), F.int("serial", 8), F.int("epoch", 2), F.int("nonce", 4), F.int("stake", 8), F.int("death", 1),
  F.int("length", 4), F.int("low", 4), F.int("high", 4), F.int("item", 1), F.int("expiry", 5), F.bytes("orderSig", 64),
]);

// Read inside functions only: duel.ts will import this file, and a top-level read would run before duel.ts has evaluated.
const modules = (world: World) => [
  { program: world.duel.pkScript.slice(2), death: 0n, minLength: BigInt(MIN_LENGTH), maxLength: BigInt(MAX_DUEL) },
  { program: world.deathMatch.pkScript.slice(2), death: 1n, minLength: BigInt(MIN_LENGTH), maxLength: BigInt(MAX_DUEL) },
];

export const encodeOrder = (o: PostedOrder): string => toWire(Wire, { ...o, low: BigInt(o.low), high: BigInt(o.high), item: BigInt(o.item) });

export function decodeOrder(text: string): PostedOrder {
  const r = fromWire(Wire, text, "order");
  const n = (k: string) => r[k] as bigint;
  return {
    module: r.module as Uint8Array, serial: n("serial"), epoch: n("epoch"), nonce: n("nonce"), stake: n("stake"), death: n("death"),
    length: n("length"), low: Number(r.low), high: Number(r.high), item: Number(r.item), expiry: n("expiry"), orderSig: r.orderSig as Uint8Array,
  };
}

export function postedOf(order: DuelOrder, orderer: Hero): PostedOrder {
  const t = order.terms.terms;
  if (t.length !== 32 || t.subarray(9).some((b) => b !== 0)) throw new Error("the order's terms are not a rating range");
  if (order.terms.energy !== 0n) throw new Error("a posted order spends no energy");
  const view = new DataView(t.buffer, t.byteOffset, 8);
  return {
    module: order.terms.module, serial: orderer.serial, epoch: orderer.state.epoch as bigint, nonce: order.nonce,
    stake: order.terms.stake, death: order.terms.death, length: order.terms.length, low: view.getUint32(0, true), high: view.getUint32(4, true),
    item: t[8]!, expiry: order.expiry, orderSig: order.orderSig,
  };
}

/** Why `o` cannot open a session with `orderer` at `now`, its signature unchecked; undefined if nothing else stops it. */
export function orderRefusal(world: World, o: PostedOrder, orderer: Hero, now: bigint): string | undefined {
  const m = modules(world).find((x) => hex.encode(x.program) === hex.encode(o.module) && x.death === o.death);
  if (!m) return "not an order for a module of this world";
  if (o.serial !== orderer.serial) return "the order names another hero";
  // A stake below the dust limit could never be paid out, and a session outside the module's lengths may never settle.
  if (o.stake !== 0n && o.stake < CARRIER) return "the stake is neither 0 nor at least the carrier";
  if (o.length < m.minLength || o.length > m.maxLength) return "the session length is outside the module's range";
  if (o.low > o.high) return "the rating range is empty";
  if (orderer.state.mode !== Mode.IDLE) return "the orderer is not idle";
  if (o.epoch !== orderer.state.epoch) return "the orderer's epoch moved";
  if (o.nonce !== (orderer.state.sessionNonce as bigint) + 1n) return "the nonce is not the orderer's next session nonce";
  if (now >= o.expiry) return "the order expired";
  return undefined;
}

/** The order `acceptDuel` takes, once its digest, recomputed from the posted fields, verifies against the orderer's owner key. */
export function checkOrder(world: World, o: PostedOrder, orderer: Hero, now: bigint): DuelOrder {
  const refused = orderRefusal(world, o, orderer, now);
  if (refused) throw new Error(refused);
  const terms = { module: o.module, stake: o.stake, death: o.death, energy: 0n, length: o.length, terms: duelTerms(o.low, o.high, o.item) };
  const digest = orderDigest({ ...terms, worldId: world.worldId, serial: o.serial, epoch: o.epoch, nonce: o.nonce, expiry: o.expiry });
  if (!schnorr.verify(o.orderSig, digest, orderer.sheet.ownerKey as Uint8Array)) throw new Error("the orderer's owner did not sign this order");
  return { terms, nonce: o.nonce, expiry: o.expiry, digest, orderSig: o.orderSig };
}
