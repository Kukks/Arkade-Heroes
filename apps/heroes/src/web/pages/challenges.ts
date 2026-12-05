import { hex } from "@scure/base";
import { MAX_DUEL, MIN_LENGTH, heldKind, type DuelOrder } from "../../world/duel.ts";
import { heroBySerial } from "../../world/heroes.ts";
import { acceptDigest } from "../../world/kernel.ts";
import type { Hero } from "../../world/ledger.ts";
import { decodeOrder, type PostedOrder } from "../../world/orders.ts";
import type { World } from "../../world/world.ts";
import { listOrders } from "../boards.ts";
import { acceptorChance, challenge, kindOf, ratingOf } from "../duels.ts";
import { nowSeconds } from "../game.ts";
import { plain } from "../plain.ts";

export const ACCEPT_WINDOW = 60n;
export const WITHDRAW_WINDOW = 600n;
export const READ_EVERY_MS = 10_000;
export const LENGTHS = Array.from({ length: MAX_DUEL / MIN_LENGTH }, (_, i) => (i + 1) * MIN_LENGTH);

export const clock = (unix: bigint | number) => new Date(Number(unix) * 1000).toLocaleTimeString("en-GB");
export const hours = (seconds: bigint | number) => `${Number(seconds) / 3_600} h`;
export const pct = (share: number) => `${Math.round(share * 100)}%`;
export const ownedBy = (h: Hero | undefined, key: Uint8Array) => h !== undefined && hex.encode(h.sheet.ownerKey as Uint8Array) === hex.encode(key);

export type Kind = "duel" | "deathMatch";
/** The route a challenge link opens: the tab of the challenge's own kind. */
export const acceptRoute = (kind: Kind, text: string) => `/arena/accept?${kind === "deathMatch" ? "mode=death&" : ""}o=${text}`;
export const linkOf = (kind: Kind, text: string) => `${location.origin}${location.pathname}#${acceptRoute(kind, text)}`;

export interface Row { readonly text: string; readonly posted: PostedOrder; readonly order: DuelOrder; readonly orderer: Hero }
export type Read = Row | { readonly refused: string } | { readonly elsewhere: Kind };
export type Board = { readonly rows: readonly Row[] } | { readonly error: string };
export interface PostTerms { readonly stake: bigint; readonly length: number; readonly low: number; readonly high: number; readonly expiry: bigint }
export type EntryRefusal = (world: World, order: DuelOrder, orderer: Hero, acceptor: Hero, now: bigint) => Promise<string | undefined>;
export type PostRefusal = (world: World, hero: Hero, terms: PostTerms, now: bigint) => Promise<string | undefined>;
export interface Opponent { readonly rating: number; readonly chance: number }
export interface Accepting {
  readonly row: Row; readonly orderer: Hero; readonly acceptor: Hero; readonly acceptNotAfter: bigint; readonly expected: Uint8Array;
  /** The opponent as the row showed it, and as the records `expected` binds. */
  readonly shown: Opponent; readonly live: Opponent;
}

/** A challenge as the page checks it: the board only carries the text; the ledger gives the hero, and checkOrder the rest. */
export async function readChallenge(world: World, text: string, now: bigint, want: Kind): Promise<Read> {
  let posted: PostedOrder;
  try {
    posted = decodeOrder(text);
  } catch {
    return { refused: "This is not a challenge. Check that you copied all of it." };
  }
  const kind = kindOf(world, posted);
  if (!kind) return { refused: "This challenge is not for a game of this world." };
  if (kind !== want) return { elsewhere: kind };
  const orderer = await heroBySerial(world, posted.serial);
  const c = challenge(world, posted, orderer, now);
  return "refused" in c ? c : { text, posted, order: c.order, orderer: orderer! };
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
export function chanceOf(orderer: Hero, acceptor: Hero, item = 0): number {
  const key = [orderer, acceptor].map((h) => `${hex.encode(h.sheet.genome as Uint8Array)}.${h.state.xp}`).join(" ") + ` ${item}`;
  let c = chances.get(key);
  if (c === undefined) chances.set(key, (c = acceptorChance(orderer, acceptor, item)));
  return c;
}

const opponent = (orderer: Hero, acceptor: Hero, item: number): Opponent => ({ rating: ratingOf(orderer), chance: chanceOf(orderer, acceptor, item) });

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
  if (!acceptor || !ownedBy(acceptor, key)) return { refused: "This hero is no longer in your wallet." };
  const now = at();
  const c = challenge(world, row.posted, orderer, now);
  if ("refused" in c) return c;
  const refused = await refusal(world, c.order, orderer!, acceptor, now);
  if (refused) return { refused };
  const acceptNotAfter = now + ACCEPT_WINDOW;
  const expected = acceptDigest({
    worldId: world.worldId, serial: acceptor.serial, seq: acceptor.state.seq as bigint, orderDigest: c.order.digest, acceptTerms: new Uint8Array(32),
    ordererSheet: orderer!.sheet, ordererState: orderer!.state, acceptNotAfter,
  });
  const item = (h: Hero) => heldKind(world, h, row.posted.item);
  return {
    row: { ...row, order: c.order }, orderer: orderer!, acceptor, acceptNotAfter, expected,
    shown: opponent(row.orderer, hero, item(row.orderer)), live: opponent(orderer!, acceptor, item(orderer!)),
  };
}
