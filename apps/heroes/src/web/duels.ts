import { hex } from "@scure/base";
import { EVMNET, fetchRound, timeOfRound, verifyBeacon } from "@arkade/beacon";
import { Mode, Roll, encode, type RecordData } from "@arkade/packet-state";
import { duelRound, duelSeed, rating } from "../engine/duel.ts";
import { block, equip, fight, levelOf } from "../engine/fight.ts";
import { dueForRenewal, latestDeadline, type Spend } from "../world/actions.ts";
import { acceptDuel, challengerOf, concede, concessionDigest, engageDuel, fightRoundCap, inBand, orderDuel, ran, revealed, usableDuelCoin, wielded, type DuelOrder, type Pair } from "../world/duel.ts";
import { kindId } from "../world/forge.ts";
import { itemIn } from "../world/graves.ts";
import { CARRIER, entered } from "../world/kernel.ts";
import { coinAt, readHero, unitsAt, virtualTx, type Hero } from "../world/ledger.ts";
import { checkOrder, orderEntry, orderRules, type OrderEntry, type PostedOrder } from "../world/orders.ts";
import { MARGIN, nextStep, type Seen, type Step } from "../world/sessions.ts";
import type { Signer } from "../world/tx.ts";
import { duelCap, moduleAt, type Derived, type World } from "../world/world.ts";
import { fightPath, type HeroSide } from "./fight-link.ts";
import type { Game } from "./game.ts";
import { winChance } from "./odds.ts";
import { anyClaimed, purseOf } from "./panels/purse.ts";
import { plain } from "./plain.ts";
import { sats } from "./state.ts";

const BEACON_DELAY = 2;
/** How long the world's server holds a step before taking it; a winning page waits as long, so the loser's page concedes first. */
export const GRACE = 5;
export const ANY = { low: 0, high: 0xffff_ffff } as const;
export const RENEW_FIRST = "This hero is getting ready.";
export const REFUSED = "This challenge changed before it started. Nothing was spent.";
export const ITEM_GONE = "This hero no longer holds that item. Choose another, or none.";

const bytes = (v: unknown) => v as Uint8Array;
const said = (e: unknown) => (e instanceof Error ? e.message : String(e));
const store = () => globalThis.localStorage as Storage | undefined;

export const when = (unix: bigint | number) => new Date(Number(unix) * 1000).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" });
export const blockOf = (h: Hero) => block(bytes(h.sheet.genome), levelOf(h.state.xp as bigint));
export const ratingOf = (h: Hero, item = 0) => rating(equip(blockOf(h), item));
export const itemName = (world: World, kind: number) => world.manifest.gear?.kinds[kind - 1]?.name ?? `Item ${kind}`;
export const fightRule = (entry: OrderEntry) => `Up to ${orderRules(entry).roundCap} rounds, then the judges decide.`;

/** A challenger's terms as a rating range: low and high, little-endian, ahead of its item byte and 23 zero bytes. */
export function rangeOf(terms: Uint8Array): { low: number; high: number } {
  const v = new DataView(terms.buffer, terms.byteOffset, 8);
  return { low: v.getUint32(0, true), high: v.getUint32(4, true) };
}
export const rangeText = (r: { low: number; high: number }) => (r.low === ANY.low && r.high === ANY.high ? "any" : `${r.low}–${r.high}`);

const termsOf = (roll: RecordData) => bytes(roll.data).subarray(1, 33);
const raw = (records: readonly RecordData[]) => records.map((r) => encode(Roll, r)) as [Uint8Array, Uint8Array];
const rollsIn = (pair: Pair) => raw(pair.map((h) => h.roll!));
const sideOf = (h: Hero): HeroSide => ({ genome: bytes(h.sheet.genome), level: levelOf(h.state.xp as bigint) });

export function fightEntryOf(world: World, pair: Pair): Derived | undefined {
  const entry = moduleAt(world, bytes(pair[0].state.sessionModule));
  if (entry?.contract && entry.kind !== "wilds" && moduleAt(world, bytes(pair[1].state.sessionModule)) === entry) return entry;
}

const sessionCap = (world: World, pair: Pair) =>
  fightEntryOf(world, pair) && fightRoundCap(world, bytes(pair[0].state.sessionModule));

/** Each side's item as the module applies it: declared and held before the reveal, read from the equipped blocks after it. */
export function itemsOf(world: World, pair: Pair): [number, number] {
  const rolls = rollsIn(pair);
  return rolls[0][8] === 0 ? wielded(world, pair, rolls) : [itemIn(sideOf(pair[0]), rolls[0]), itemIn(sideOf(pair[1]), rolls[1])];
}

export interface Declared { readonly kind: number; readonly held: boolean }

/** Each side's declared item in slot order, and whether it counts: while its coin holds one before the reveal, as the module applied it after. */
export function declaredOf(world: World, pair: Pair): [Declared, Declared] {
  const rolls = rollsIn(pair), c = challengerOf(pair), applied = itemsOf(world, pair);
  const at = (i: 0 | 1): Declared => {
    const kind = rolls[0][8] === 0 ? rolls[i][i === c ? 18 : 10]! : applied[i];
    return { kind, held: applied[i] === kind };
  };
  return [at(0), at(1)];
}

export const itemLine = (world: World, d: Declared) => (d.held ? `${itemName(world, d.kind)}, held` : `${itemName(world, d.kind)} declared, no longer held: fights with none`);

/** The fight link for a pair once `sig` is drawn, side A the challenger, each side with its item. */
export function replayOf(world: World, pair: Pair, sig: Uint8Array): string | undefined {
  const roundCap = sessionCap(world, pair);
  if (roundCap === undefined) return undefined;
  const c = challengerOf(pair), items = itemsOf(world, pair);
  const side = (i: 0 | 1) => ({ ...sideOf(pair[i]), item: items[i] });
  return `#${fightPath({ seed: duelSeed(sig, bytes(pair[0].state.sessionId)), a: side(c), b: side((1 - c) as 0 | 1), rounds: roundCap })}`;
}

const autoKey = (sid: Uint8Array) => `heroes.autoConcede.${hex.encode(sid)}`;
/** Whether every sheet this browser signed for session `sid` agreed to concede it without asking again; unknown is no. */
export const autoConcede = (sid: Uint8Array): boolean => /^1+$/.test(store()?.getItem(autoKey(sid)) ?? "");
/** Adds one sheet's choice for `sid`: all of a hero's open orders share the next session id, so no choice replaces another. */
export function setAutoConcede(sid: Uint8Array, on: boolean): void {
  store()?.setItem(autoKey(sid), `${store()?.getItem(autoKey(sid)) ?? ""}${on ? "1" : "0"}`);
}

export const kindOf = (world: World, o: PostedOrder): "duel" | "deathMatch" | undefined => {
  const entry = orderEntry(world, o.module);
  return entry && o.death === orderRules(entry).death ? entry.kind : undefined;
};

/** The loser's index in slot order as the module settles a pair once `sig` is drawn: from the records past the reveal, else from the items each side holds. */
export function decided(world: World, pair: Pair, sig: Uint8Array): { loser: 0 | 1 } | undefined {
  const roundCap = sessionCap(world, pair);
  if (roundCap !== undefined) return predict(world, pair, sig, roundCap);
}

function predict(world: World, pair: Pair, sig: Uint8Array, roundCap: number): { loser: 0 | 1 } {
  const c = challengerOf(pair);
  let rolls = rollsIn(pair);
  if (rolls[0][8] === 0) {
    const kinds = wielded(world, pair, rolls);
    if (!inBand(rolls[c].subarray(10, 42), pair[1 - c]!, kinds[1 - c])) return { loser: (1 - c) as 0 | 1 };
    rolls = raw(revealed(pair, sig, kinds));
  }
  let o = ran(pair, rolls, roundCap);
  while (!o.over) o = ran(pair, raw(o.next), roundCap);
  return { loser: (o.winner === 0 ? 1 - c : c) as 0 | 1 };
}

/** The acceptor's share of local fights won, fighting with item `mine` against the challenger fighting with item `item`. */
export function acceptorChance(orderer: Hero, acceptor: Hero, roundCap: number, item = 0, mine = 0): number {
  const a = equip(blockOf(orderer), item), b = equip(blockOf(acceptor), mine);
  return winChance((seed) => fight(seed, a, b, roundCap).winner === 1);
}

/**
 * The page's one decision once a duel's round is drawn: its own loser concedes when the player agreed to, its winner
 * waits out the server's grace, and anything else reveals. Undefined for every step that is not a duel's beacon.
 */
export async function concession(world: World, seen: Seen, step: Step, now: number, mine: (h: Hero) => boolean, sign: Signer,
  auto: (sid: Uint8Array) => boolean = autoConcede): Promise<Spend[] | "wait" | undefined> {
  if (step.fn !== "beacon" || seen.heroes.length !== 2) return undefined;
  const pair = seen.heroes as unknown as Pair;
  const entry = fightEntryOf(world, pair);
  if (entry?.kind !== "duel") return undefined;
  const sig = hex.decode((await fetchRound(step.round)).signature);
  if (!verifyBeacon(EVMNET.publicKey, BigInt(step.round), sig)) throw new Error(`round ${step.round} does not verify`);
  const { loser } = predict(world, pair, sig, duelCap(entry));
  const sid = bytes(pair[0].state.sessionId);
  if (mine(pair[loser]) && auto(sid)) {
    // nextStep asks for the beacon only once a pool coin can lead the step.
    const pool = usableDuelCoin(world, seen.pool.filter((c) => c.script === entry.script), pair[0].state.sessionExpiry as bigint);
    if (!pool) return undefined;
    const digest = concessionDigest({ worldId: world.worldId, program: entry.contract.pkScript.slice(2), sessionId: sid, serial: pair[loser].serial });
    return [concede(world, pool, pair, loser === 0 ? 1 : 2, await sign(digest), entry.contract)];
  }
  if (mine(pair[1 - loser]!) && now < timeOfRound(step.round, EVMNET) + BEACON_DELAY + GRACE) return "wait";
  const next = nextStep(world, { ...seen, beacon: sig }, now);
  if (!next || next.fn === "beacon") throw new Error(`no coin can lead the step round ${step.round} decides`);
  return next.spends();
}

const ORDER_REFUSALS: readonly (readonly [RegExp, string])[] = [
  [/the order expired/, "This challenge has expired."],
  [/the orderer is not idle/, "The challenger's hero is in a session now."],
  [/epoch moved|nonce is not/, "This challenge was withdrawn, or its hero has entered a session since."],
  [/did not sign/, "This challenge was not signed by its hero's owner."],
];
const orderSentence = (m: string) => ORDER_REFUSALS.find(([re]) => re.test(m))?.[1] ?? "This challenge cannot be played in this world.";

/** The order a posted challenge names once the page's own checks pass, or why it cannot be played. */
export function challenge(world: World, o: PostedOrder, orderer: Hero | undefined, now: bigint): { order: DuelOrder; entry: OrderEntry } | { refused: string } {
  const entry = orderEntry(world, o.module);
  const refuse = (why: string) => ({ refused: entry ? `${entry.id}: ${why}` : why });
  if (!entry) return refuse("This challenge is not for a game of this world.");
  if (entry.status === "closed") return refuse("This module is closed.");
  if (!orderer) return refuse("The challenger's hero is no longer on the ledger.");
  try {
    return { order: checkOrder(world, o, orderer, now), entry };
  } catch (e) {
    return refuse(orderSentence(said(e)));
  }
}

const sign64: Signer = async () => new Uint8Array(64);

/** The kernel's entry check for one hero, or the sentence its error becomes. */
function entryCheck(h: Hero, terms: DuelOrder["terms"], t: bigint): string | undefined {
  try {
    entered(h.state, { ...terms, t, value: BigInt(h.coin.value), seq: 0n, sessionNonce: 0n, sessionId: new Uint8Array(12), partner: 0n });
    return undefined;
  } catch (e) {
    const m = said(e);
    if (/renew/i.test(m)) return RENEW_FIRST;
    if (m === "hero idle") return "This hero is in another session. It can duel once that ends.";
    if (m === "purse holds the stake") return `This hero's purse holds ${sats(purseOf(h))}, less than the ${sats(terms.stake)} stake. Deposit into its purse first.`;
    return plain("This hero cannot enter this duel", e);
  }
}

/** When a challenge posted now closes: a day on, or sooner where the hero's coin admits no later start. */
export function openUntil(world: World, hero: Hero, length: number, now: bigint, day = 86_400n): bigint {
  const last = latestDeadline(world, hero), until = now + day;
  const latest = last === undefined ? undefined : last - BigInt(length);
  return latest !== undefined && latest > now && latest < until ? latest : until;
}

/** Why `hero` cannot post these terms now, from the world layer's own checks and errors; undefined when nothing stops it. */
export async function postRefusal(world: World, entry: OrderEntry, hero: Hero, o: { stake: bigint; length: number; low: number; high: number; expiry: bigint; item?: number }, now: bigint): Promise<string | undefined> {
  if (dueForRenewal(world, hero.coin, Number(now))) return RENEW_FIRST;
  try {
    return entryCheck(hero, (await orderDuel(world, entry, hero, o, sign64)).terms, now);
  } catch (e) {
    const m = said(e);
    if (/holds no item of kind/.test(m)) return ITEM_GONE;
    if (/a stake is/.test(m)) return `A stake is 0, or at least ${sats(CARRIER)}.`;
    if (/a duel lasts/.test(m)) {
      const { minLength, maxLength } = orderRules(entry);
      return `A duel lasts ${minLength / 3_600} to ${maxLength / 3_600} hours.`;
    }
    if (/well-formed/.test(m)) return "The lowest rating is above the highest.";
    return /renew/i.test(m) ? RENEW_FIRST : plain("This challenge cannot be posted", e);
  }
}

/** Why `acceptor` cannot start `order` now, from the world layer's own checks and errors; undefined when nothing stops it. */
export async function entryRefusal(world: World, entry: OrderEntry, order: DuelOrder, orderer: Hero, acceptor: Hero, now: bigint): Promise<string | undefined> {
  if (dueForRenewal(world, acceptor.coin, Number(now))) return RENEW_FIRST;
  const own = entryCheck(acceptor, order.terms, now);
  if (own) return own;
  try {
    const acceptance = await acceptDuel(world, entry, order, orderer, acceptor, now + 60n, sign64, now);
    engageDuel(world, orderer, acceptor, order, acceptance, now - 2n);
    return undefined;
  } catch (e) {
    const m = said(e);
    if (/renew/i.test(m)) return RENEW_FIRST;
    if (/outside the challenger/.test(m)) return `This hero rates ${ratingOf(acceptor)}, outside the rating range ${rangeText(rangeOf(order.terms.terms))}.`;
    if (m === "distinct heroes") return "A hero cannot duel itself.";
    if (m === "purse holds the stake") return "The challenger's purse no longer holds its stake.";
    return orderSentence(m);
  }
}

export type Live =
  | { readonly kind: "deadline" }
  | { readonly kind: "forfeit"; readonly rating: number; readonly low: number; readonly high: number }
  | { readonly kind: "waiting"; readonly round: number; readonly at: number }
  | { readonly kind: "drawn"; readonly round: number }
  | { readonly kind: "running"; readonly stage: number };

/** Where a duel stands for a pair in slot order, read from its records and the items its heroes hold; `now` is in unix seconds. */
export function liveOf(world: World, pair: Pair, rolls: readonly [RecordData, RecordData], now: number): Live {
  if (now + MARGIN >= Number(pair[0].state.sessionExpiry)) return { kind: "deadline" };
  const stage = Number(rolls[0].stage);
  if (stage > 0) return { kind: "running", stage };
  const c = challengerOf(pair);
  const terms = termsOf(rolls[c]), item = wielded(world, pair, raw(rolls))[1 - c]!;
  if (!inBand(terms, pair[1 - c]!, item)) return { kind: "forfeit", rating: rating(equip(blockOf(pair[1 - c]!), item)), ...rangeOf(terms) };
  const round = duelRound(pair[0].state.sessionStart as bigint);
  const at = timeOfRound(round, EVMNET);
  return now < at ? { kind: "waiting", round, at } : { kind: "drawn", round };
}

export interface Settled {
  readonly how: "conceded" | "forfeited" | "fought";
  /** The pair, in slot order, as it entered the step that settled it. */
  readonly pair: Pair;
  readonly stake: bigint;
  /** The loser's index in `pair`; unknown for a concession with nothing staked until the beacon is read. */
  readonly loser: 0 | 1 | undefined;
  /** For a fought duel, the run steps after the reveal. */
  readonly runs: number;
}

/** How a duel ended, from the pair before its last step and `mine` after it; `sig` decides a concession that moved no sats. */
export function settledOf(world: World, pair: Pair, mine: Hero, sig?: Uint8Array): Settled {
  const rolls = pair.map((h) => h.roll!) as unknown as [RecordData, RecordData];
  const stage = Number(rolls[0].stage);
  const c = challengerOf(pair);
  const stake = BigInt(pair[0].coin.value) - (pair[0].state.valueFloor as bigint);
  const i = pair[0].serial === mine.serial ? 0 : 1;
  const byValue = stake > 0n ? ((BigInt(mine.coin.value) < BigInt(pair[i].coin.value) ? i : 1 - i) as 0 | 1) : undefined;
  const roundCap = fightRoundCap(world, bytes(pair[0].state.sessionModule));
  if (stage > 0) {
    const o = ran(pair, raw(rolls), roundCap);
    const loser = o.over ? ((o.winner === 0 ? 1 - c : c) as 0 | 1) : byValue;
    return { how: "fought", pair, stake, loser, runs: stage };
  }
  if (!inBand(termsOf(rolls[c]), pair[1 - c]!, wielded(world, pair, raw(rolls))[1 - c])) return { how: "forfeited", pair, stake, loser: (1 - c) as 0 | 1, runs: 0 };
  return { how: "conceded", pair, stake, loser: byValue ?? (sig && predict(world, pair, sig, roundCap).loser), runs: 0 };
}

async function heroesIn(world: World, txid: string): Promise<Hero[]> {
  const tx = await virtualTx(world.manifest.operator, txid);
  const { gear } = world.manifest;
  const ids = [world.assets.hero, ...(gear ? gear.kinds.map((_, k) => kindId(gear, k + 1)) : [])];
  const out: Hero[] = [];
  for (let vout = 0; vout < tx.outputsLength; vout++) {
    const serial = unitsAt(tx, world.assets.hero, vout), o = tx.getOutput(vout);
    if (serial === 0n || !o.script || o.amount === undefined) continue;
    out.push(await readHero(world, {
      txid, vout, value: Number(o.amount), script: hex.encode(o.script), isSpent: true, isUnrolled: false, arkTxId: "", expiresAt: undefined,
      assets: ids.map((assetId) => ({ assetId, amount: String(unitsAt(tx, assetId, vout)) })).filter((a) => a.amount !== "0"), commitmentTxids: [],
    }));
  }
  return out;
}

/** The pair as it entered the duel step that left `hero` idle on its current coin; undefined when no duel step made that coin. */
export async function pairBefore(world: World, hero: Hero): Promise<Pair | undefined> {
  const url = world.manifest.operator;
  if (hero.state.mode !== Mode.IDLE || hero.coin.vout === 0) return undefined;
  const tx = await virtualTx(url, hero.coin.txid);
  const script = tx.getOutput(0).script;
  if (!script) return undefined;
  const entry = moduleAt(world, script.subarray(2));
  if (!entry?.contract || entry.kind !== "duel" || hex.encode(script) !== entry.script) return undefined;
  // Each input of an ark transaction spends a checkpoint, whose one input is the coin itself; a duel step's hero output k spends input k.
  const from = (await virtualTx(url, hex.encode(tx.getInput(hero.coin.vout).txid!))).getInput(0);
  const before = await heroesIn(world, hex.encode(from.txid!));
  const me = before.find((h) => h.serial === hero.serial);
  const partner = me && before.find((h) => h.serial === me.state.partner);
  if (!me?.roll || !partner?.roll) return undefined;
  const pair: Pair = me.slot < partner.slot ? [me, partner] : [partner, me];
  return fightEntryOf(world, pair) === entry ? pair : undefined;
}

const seenKey = (serial: bigint) => `heroes.duelCoin.${serial}`;
/** Notes the coin a hero holds in a duel, so the page can tell afterwards that the session freed it. */
export const rememberDuel = (h: Hero) => store()?.setItem(seenKey(h.serial), `${h.coin.txid}:${h.coin.vout}`);

/** Whether `hero`'s current coin is the one an abort gave it, straight from the last duel coin this browser saw it hold. */
export async function freedNow(world: World, hero: Hero): Promise<boolean> {
  const [txid, vout] = store()?.getItem(seenKey(hero.serial))?.split(":") ?? [];
  if (!txid || vout === undefined || txid === hero.coin.txid) return false;
  return (await coinAt(world.manifest.operator, txid, Number(vout)))?.arkTxId === hero.coin.txid;
}

export type Engagement = { readonly state: "engaging" } | { readonly state: "refused" } | { readonly state: "failed"; readonly text: string };
const engagements = new Map<bigint, Engagement>();
const listeners = new Set<() => void>();
export const engagementOf = (serial: bigint) => engagements.get(serial);
export const onEngagement = (fn: () => void) => {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
};
function setEngagement(serial: bigint, e: Engagement | undefined) {
  if (e) engagements.set(serial, e);
  else engagements.delete(serial);
  for (const fn of listeners) fn();
}
export const forgetEngagement = (serial: bigint) => setEngagement(serial, undefined);

/** Submits a signed engagement while the acceptor's panel follows it: started, refused with nothing spent, or failed. */
export async function engageInBackground(game: Game, s: Spend, orderer: Hero, acceptor: Hero): Promise<void> {
  setEngagement(acceptor.serial, { state: "engaging" });
  try {
    await game.submit(s);
  } catch (e) {
    if (!(await anyClaimed(game.world, [acceptor.coin]))) {
      return setEngagement(acceptor.serial, await anyClaimed(game.world, [orderer.coin], 0) ? { state: "refused" } : { state: "failed", text: plain("The duel did not start", e) });
    }
  }
  await game.refresh();
  setEngagement(acceptor.serial, undefined);
}
