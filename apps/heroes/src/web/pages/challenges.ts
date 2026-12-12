import { hex } from "@scure/base";
import { heldKind, inBand, type DuelOrder } from "../../world/duel.ts";
import { itemsOf } from "../../world/forge.ts";
import { heroBySerial } from "../../world/heroes.ts";
import { acceptDigest } from "../../world/kernel.ts";
import type { Hero } from "../../world/ledger.ts";
import { decodeOrder, orderRules, type OrderEntry, type OrderKind, type PostedOrder } from "../../world/orders.ts";
import { moduleAt, type World } from "../../world/world.ts";
import { listOrders } from "../boards.ts";
import { ANY, acceptorChance, challenge, itemName, kindOf, ratingOf } from "../duels.ts";
import { nowSeconds } from "../game.ts";
import { plain } from "../plain.ts";
import { effectOf } from "./forge.ts";

export const ACCEPT_WINDOW = 60n;
export const WITHDRAW_WINDOW = 600n;
export const READ_EVERY_MS = 10_000;
export function lengthsOf(entry: OrderEntry): number[] {
  const { minLength, maxLength } = orderRules(entry);
  return Array.from({ length: (maxLength - minLength) / 3_600 + 1 }, (_, i) => minLength + i * 3_600);
}

export const clock = (unix: bigint | number) => new Date(Number(unix) * 1000).toLocaleTimeString("en-GB");
export const hours = (seconds: bigint | number) => `${Number(seconds) / 3_600} h`;
export const pct = (share: number) => `${Math.round(share * 100)}%`;
export function matchedRange(rating: number) {
  const delta = Math.floor(rating / 10);
  return { low: Math.max(ANY.low, rating - delta), high: Math.min(ANY.high, rating + delta) };
}
export const ownedBy = (h: Hero | undefined, key: Uint8Array) => h !== undefined && hex.encode(h.sheet.ownerKey as Uint8Array) === hex.encode(key);

export type Kind = OrderKind;
/** The route a challenge link opens: the tab of the challenge's own kind. */
export const acceptRoute = (kind: Kind, text: string) => `/arena/accept?${kind === "deathMatch" ? "mode=death&" : ""}o=${text}`;
export const linkOf = (kind: Kind, text: string) => `${location.origin}${location.pathname}#${acceptRoute(kind, text)}`;

export interface Row { readonly text: string; readonly posted: PostedOrder; readonly order: DuelOrder; readonly orderer: Hero; readonly entry: OrderEntry }
export type Read = Row | { readonly refused: string } | { readonly elsewhere: Kind };
export type Board = { readonly rows: readonly Row[] } | { readonly error: string };
export interface PostTerms { readonly stake: bigint; readonly length: number; readonly low: number; readonly high: number; readonly expiry: bigint; readonly item: number }
export type EntryRefusal = (world: World, entry: OrderEntry, order: DuelOrder, orderer: Hero, acceptor: Hero, now: bigint) => Promise<string | undefined>;
export type PostRefusal = (world: World, entry: OrderEntry, hero: Hero, terms: PostTerms, now: bigint) => Promise<string | undefined>;
export interface Opponent { readonly rating: number; readonly chance: number }
export interface Accepting {
  readonly row: Row; readonly orderer: Hero; readonly acceptor: Hero; readonly acceptNotAfter: bigint;
  /** The acceptor as the row listed it, and the item it declares, 0 for none, in the acceptance `expected` is the digest of. */
  readonly listed: Hero; readonly item: number; readonly expected: Uint8Array;
  /** The opponent as the row showed it, and as the records `expected` binds, both fought against `item`. */
  readonly shown: Opponent; readonly live: Opponent;
}
export interface Choice { readonly kind: number; readonly text: string; readonly out: boolean }

/** A challenge as the page checks it: the board only carries the text; the ledger gives the hero, and checkOrder the rest. */
export async function readChallenge(world: World, text: string, now: bigint, want: Kind): Promise<Read> {
  let posted: PostedOrder;
  try {
    posted = decodeOrder(text);
  } catch {
    return { refused: "This is not a challenge. Check that you copied all of it." };
  }
  const kind = kindOf(world, posted);
  if (!kind) {
    const entry = moduleAt(world, posted.module);
    return { refused: entry ? `${entry.id}: This challenge cannot be played in this world.` : "This challenge is not for a game of this world." };
  }
  if (kind !== want) return { elsewhere: kind };
  const orderer = await heroBySerial(world, posted.serial);
  const c = challenge(world, posted, orderer, now);
  return "refused" in c ? c : { text, posted, ...c, orderer: orderer! };
}

export async function readBoard(world: World, want: Kind): Promise<Board> {
  const listed = await listOrders();
  if ("error" in listed) return listed;
  try {
    const now = BigInt(nowSeconds());
    const read = await Promise.all(listed.items.map((text) => readChallenge(world, text, now, want)));
    return { rows: read.filter((r): r is Row => "text" in r) };
  } catch (e) {
    return { error: plain("Could not check the open challenges against the ledger", e) };
  }
}

const chances = new Map<string, number>();
export function chanceOf(orderer: Hero, acceptor: Hero, roundCap: number, item = 0, mine = 0): number {
  const key = [orderer, acceptor].map((h) => `${hex.encode(h.sheet.genome as Uint8Array)}.${h.state.xp}`).join(" ") + ` ${roundCap} ${item} ${mine}`;
  let c = chances.get(key);
  if (c === undefined) chances.set(key, (c = acceptorChance(orderer, acceptor, roundCap, item, mine)));
  return c;
}

/** The challenger rated with the item it declared while it holds one, and the acceptor's share of practice fights declaring `mine`. */
function opponent(world: World, declared: number, orderer: Hero, acceptor: Hero, roundCap: number, mine: number): Opponent {
  const theirs = heldKind(world, orderer, declared);
  return { rating: ratingOf(orderer, theirs), chance: chanceOf(orderer, acceptor, roundCap, theirs, mine) };
}

/** What `hero` can declare: no item, then each catalog kind its own coin holds now, each out where it would rate `hero` outside `terms`' rating range; undefined in a world without gear. */
export function choicesOf(world: World, hero: Hero, terms?: Uint8Array): Choice[] | undefined {
  const gear = world.manifest.gear;
  if (!gear) return undefined;
  return [{ kind: 0, text: "No item" }, ...itemsOf(gear, hero.coin).map((i) => ({ kind: i.kind, text: `${i.name} (${effectOf(i.kind)})` }))]
    .map((c) => ({ ...c, out: terms !== undefined && !inBand(terms, hero, c.kind) }));
}

/** A sheet's line for hero `n` declaring `kind`; none for no item. */
export const declares = (world: World, n: string, kind: number): string[] =>
  kind ? [`${n} declares ${itemName(world, kind)} (${effectOf(kind)}), which counts only while ${n} still holds one when the fight is revealed.`] : [];

/** A board row's word on the item its challenger declared; undefined for none. */
export const orderItem = (world: World, row: Pick<Row, "posted" | "orderer">): string | undefined =>
  row.posted.item ? `declares ${itemName(world, row.posted.item)}${heldKind(world, row.orderer, row.posted.item) ? "" : ", no longer held: fights with none"}` : undefined;

/** The accept sheet's lines on opponent `n` for acceptor `k`, saying so when the records signed over differ from the shown ones. */
export function opponentLines(n: string, k: string, { shown, live }: Pick<Accepting, "shown" | "live">): string[] {
  const lines = [`${n} rates ${live.rating}, and ${k} won ${pct(live.chance)} of 256 practice fights against it.`];
  if (shown.rating !== live.rating || pct(shown.chance) !== pct(live.chance)) {
    lines.push(`This changed since the challenge was shown: ${n} rated ${shown.rating} there, and ${k} won ${pct(shown.chance)}.`);
  }
  return lines;
}

/** The accept sheet for `hero` against `row`, from both heroes read again; an orderer may train after its row was read and its order still stands. */
export async function acceptOf(world: World, row: Row, hero: Hero, key: Uint8Array, refusal: EntryRefusal,
  at = () => BigInt(nowSeconds()), read = (serial: bigint) => heroBySerial(world, serial)): Promise<Accepting | { readonly refused: string }> {
  const [orderer, acceptor] = await Promise.all([read(row.posted.serial), read(hero.serial)]);
  if (!acceptor || !ownedBy(acceptor, key)) return { refused: `${row.entry.id}: This hero is no longer in your wallet.` };
  const now = at();
  const c = challenge(world, row.posted, orderer, now);
  if ("refused" in c) return c;
  const refused = await refusal(world, c.entry, c.order, orderer!, acceptor, now);
  if (refused) return { refused: `${c.entry.id}: ${refused}` };
  return choosing(world, { row: { ...row, ...c }, orderer: orderer!, acceptor, acceptNotAfter: now + ACCEPT_WINDOW, listed: hero }, 0);
}

/** The accept sheet with its acceptor declaring `item`: the digest `acceptDuel` and `acceptDeathMatch` sign with it, and the odds both ways. */
export function choosing(world: World, a: Omit<Accepting, "item" | "expected" | "shown" | "live">, item: number): Accepting {
  const acceptTerms = new Uint8Array(32);
  acceptTerms[0] = item;
  const expected = acceptDigest({
    worldId: world.worldId, serial: a.acceptor.serial, seq: a.acceptor.state.seq as bigint, orderDigest: a.row.order.digest, acceptTerms,
    ordererSheet: a.orderer.sheet, ordererState: a.orderer.state, acceptNotAfter: a.acceptNotAfter,
  });
  const declared = a.row.posted.item;
  const { roundCap } = orderRules(a.row.entry);
  return { ...a, item, expected, shown: opponent(world, declared, a.row.orderer, a.listed, roundCap, item), live: opponent(world, declared, a.orderer, a.acceptor, roundCap, item) };
}
