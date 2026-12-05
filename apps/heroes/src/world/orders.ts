import { schnorr } from "@noble/curves/secp256k1.js";
import { base64urlnopad } from "@scure/base";
import { Fields as F, Mode, decode, encode, schema, type RecordData, type Schema } from "@arkade/packet-state";
import { DEATH_MATCH_ROUND_CAP } from "../engine/death-match.ts";
import { MAX_DUEL, MIN_LENGTH, duelTerms, type DuelOrder } from "./duel.ts";
import { CARRIER, orderDigest } from "./kernel.ts";
import type { Hero } from "./ledger.ts";
import { derivedModules, duelCap, moduleAt, type Derived, type Module, type World } from "./world.ts";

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

export type OrderKind = "duel" | "deathMatch";
export type OrderEntry = Derived & { readonly kind: OrderKind };
type OrderAction = "post" | "accept";

const isOrderEntry = (entry: Module | undefined): entry is OrderEntry =>
  entry?.contract !== undefined && (entry.kind === "duel" || entry.kind === "deathMatch");

export function orderEntry(world: World, program: Uint8Array): OrderEntry | undefined {
  const entry = moduleAt(world, program);
  return isOrderEntry(entry) ? entry : undefined;
}

export const openOrderEntries = (world: World, kind: OrderKind): OrderEntry[] =>
  derivedModules(world).filter((entry): entry is OrderEntry => entry.kind === kind && entry.status === "open");

const deathFlag = (entry: OrderEntry) => entry.kind === "duel" ? 0n : 1n;
export const orderRules = (entry: OrderEntry) => ({
  program: entry.contract.pkScript.slice(2), death: deathFlag(entry),
  minLength: MIN_LENGTH, maxLength: MAX_DUEL,
  roundCap: entry.kind === "duel" ? duelCap(entry) : DEATH_MATCH_ROUND_CAP,
});

const statusRefusal = (entry: OrderEntry, action: OrderAction): string | undefined => {
  if (entry.status === "closed") return "the module is closed";
  if (entry.status === "closing" && action === "post") return "closing modules take no new orders";
  return undefined;
};

export function requireOrderEntry(world: World, chosen: Derived, kind: OrderKind, action: OrderAction): OrderEntry {
  const entry = orderEntry(world, chosen.contract.pkScript.slice(2));
  if (!entry || entry.kind !== kind || entry.id !== chosen.id) throw new Error(`${chosen.id}: the module is unavailable for this order`);
  const refusal = statusRefusal(entry, action);
  if (refusal) throw new Error(`${entry.id}: ${refusal}`);
  return entry;
}

export function orderChecks<T>(entry: OrderEntry, checks: () => T): T {
  try {
    return checks();
  } catch (e) {
    const prefix = `${entry.id}: `;
    if (!(e instanceof Error)) throw new Error(prefix + String(e));
    if (!e.message.startsWith(prefix)) e.message = prefix + e.message;
    throw e;
  }
}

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
export function orderRefusal(world: World, o: PostedOrder, orderer: Hero, now: bigint, action: OrderAction = "accept"): string | undefined {
  const entry = moduleAt(world, o.module);
  const refuse = (why: string) => entry ? `${entry.id}: ${why}` : why;
  if (!isOrderEntry(entry) || o.death !== deathFlag(entry)) return refuse("not an order for a module of this world");
  const status = statusRefusal(entry, action);
  if (status) return refuse(status);
  if (o.serial !== orderer.serial) return refuse("the order names another hero");
  // A stake below the dust limit could never be paid out, and a session outside the module's lengths may never settle.
  if (o.stake !== 0n && o.stake < CARRIER) return refuse("the stake is neither 0 nor at least the carrier");
  const { minLength, maxLength } = orderRules(entry);
  if (o.length < BigInt(minLength) || o.length > BigInt(maxLength)) return refuse("the session length is outside the module's range");
  if (o.low > o.high) return refuse("the rating range is empty");
  if (orderer.state.mode !== Mode.IDLE) return refuse("the orderer is not idle");
  if (o.epoch !== orderer.state.epoch) return refuse("the orderer's epoch moved");
  if (o.nonce !== (orderer.state.sessionNonce as bigint) + 1n) return refuse("the nonce is not the orderer's next session nonce");
  if (now >= o.expiry) return refuse("the order expired");
  return undefined;
}

/** The order `acceptDuel` takes, once its digest, recomputed from the posted fields, verifies against the orderer's owner key. */
export function checkOrder(world: World, o: PostedOrder, orderer: Hero, now: bigint, action: OrderAction = "accept"): DuelOrder {
  const refused = orderRefusal(world, o, orderer, now, action);
  if (refused) throw new Error(refused);
  return orderChecks(orderEntry(world, o.module)!, () => {
    const terms = { module: o.module, stake: o.stake, death: o.death, energy: 0n, length: o.length, terms: duelTerms(o.low, o.high, o.item) };
    const digest = orderDigest({ ...terms, worldId: world.worldId, serial: o.serial, epoch: o.epoch, nonce: o.nonce, expiry: o.expiry });
    if (!schnorr.verify(o.orderSig, digest, orderer.sheet.ownerKey as Uint8Array)) throw new Error("the orderer's owner did not sign this order");
    return { terms, nonce: o.nonce, expiry: o.expiry, digest, orderSig: o.orderSig };
  });
}
