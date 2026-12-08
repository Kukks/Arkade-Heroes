import { sha256 } from "@noble/hashes/sha2.js";
import { concatBytes } from "@noble/hashes/utils.js";
import { hex } from "@scure/base";
import { EVMNET, fetchRound, timeOfRound } from "@arkade/beacon";
import { Mode, Roll, type RecordData } from "@arkade/packet-state";
import { DOMAIN, Kind } from "@arkade/signed-actions";
import { DEATH_MATCH_ROUND_CAP } from "../engine/death-match.ts";
import { bandOf, duelRound, duelSeed, matchup, rating, type Band } from "../engine/duel.ts";
import { block, decodeBlock, decodeState, encodeBlock, encodeState, equip, fight, initialState, levelOf, type Side } from "../engine/fight.ts";
import { checkEntryLife, engage, moduleStep, type Renewal, type Spend } from "./actions.ts";
import { p2tr } from "./address.ts";
import { kindId } from "./forge.ts";
import { CARRIER, MAX_SESSION, acceptDigest, orderDigest, type SessionTerms } from "./kernel.ts";
import { coin, coinsAt, held, packetsOf, readHero, type Coin, type Hero } from "./ledger.ts";
import { checkOrder, orderChecks, orderRules, postedOf, requireOrderEntry } from "./orders.ts";
import { spend, type Sent, type Signer } from "./tx.ts";
import { duelCap, moduleAt, type Contract, type Derived, type World } from "./world.ts";

export { DUEL_LEAD } from "../engine/duel.ts";
export const CONCEDE = 0x40;
export const MIN_LENGTH = 3_600;
/** The longest duel session the client offers, in seconds. */
export const MAX_DUEL = 21_600;
export const RUN_ROUNDS = 4;
export const POOL_COINS = 2;
export const POOL_SATS = CARRIER;
/** The packet a reveal and a continuing run write the heroes' life to, 4 bytes little-endian. */
export const BOUND = 75;

export type Pair = readonly [Hero, Hero];

const le = (v: bigint, n: number) => Uint8Array.from({ length: n }, (_, i) => Number((v >> BigInt(8 * i)) & 0xffn));
const bytes = (v: unknown) => v as Uint8Array;

export function fightRoundCap(world: World, program: Uint8Array): number {
  const entry = moduleAt(world, program);
  if (entry?.contract && entry.kind === "duel") return duelCap(entry);
  if (entry?.contract && entry.kind === "deathMatch") return DEATH_MATCH_ROUND_CAP;
  throw new Error(`no derived fight module at ${hex.encode(program)}`);
}

export function duelTerms(low: number, high: number, item = 0): Uint8Array {
  if (!Number.isSafeInteger(low) || !Number.isSafeInteger(high) || low < 0 || low > high || high > 0xffff_ffff) throw new RangeError("band well-formed");
  if (!Number.isInteger(item) || item < 0 || item > 0xff) throw new RangeError("an item kind is one byte");
  return concatBytes(le(BigInt(low), 4), le(BigInt(high), 4), Uint8Array.of(item), new Uint8Array(23));
}

/** `bandOf` refuses any byte past the band, so the item at byte 8 is cleared first. */
export const bandOfTerms = (terms: Uint8Array): Band => bandOf(Uint8Array.from(terms, (b, i) => (i === 8 ? 0 : b)));

export function checkItem(world: World, hero: Hero, kind: number) {
  const gear = world.manifest.gear;
  if (kind !== 0 && !(Number.isInteger(kind) && kind > 0 && kind <= 0xff && gear && held(hero.coin, kindId(gear, kind)) >= 1n)) {
    throw new Error(`hero ${hero.serial} holds no item of kind ${kind}, so it cannot declare one`);
  }
}

/** `kind` while `hero`'s own coin holds a unit of it, else 0. */
export function heldKind(world: World, hero: Hero, kind: number): number {
  const gear = world.manifest.gear;
  return gear && held(hero.coin, kindId(gear, kind)) >= 1n ? kind : 0;
}

export function wielded(world: World, heroes: Pair, rolls: readonly [Uint8Array, Uint8Array]): [number, number] {
  const c = challengerOf(heroes);
  const kind = (i: 0 | 1) => heldKind(world, heroes[i], rolls[i][i === c ? 18 : 10]!);
  return [kind(0), kind(1)];
}

export interface DuelOrder {
  readonly terms: SessionTerms;
  readonly nonce: bigint;
  readonly expiry: bigint;
  readonly digest: Uint8Array;
  readonly orderSig: Uint8Array;
}

export interface DuelAcceptance {
  readonly acceptTerms: Uint8Array;
  readonly acceptNotAfter: bigint;
  readonly acceptSig: Uint8Array;
}

export async function orderDuel(world: World, chosen: Derived, orderer: Hero, o: { stake: bigint; length: number; low: number; high: number; expiry: bigint; item?: number }, sign: Signer): Promise<DuelOrder> {
  const entry = requireOrderEntry(world, chosen, "duel", "post");
  const order = orderChecks(entry, () => {
    const { program, death, minLength, maxLength } = orderRules(entry);
    if (!Number.isSafeInteger(o.length) || o.length < minLength || o.length > maxLength) throw new RangeError(`a duel lasts ${minLength}..${maxLength} s`);
    // A stake below the dust limit could never be paid out, so no step would settle the duel.
    if (o.stake < 0n || (o.stake > 0n && o.stake < CARRIER)) throw new RangeError(`a stake is 0 or at least ${CARRIER} sats`);
    checkEntryLife(world, orderer, o.expiry + BigInt(o.length));
    checkItem(world, orderer, o.item ?? 0);
    const terms = { module: program, stake: o.stake, death, energy: 0n, length: BigInt(o.length), terms: duelTerms(o.low, o.high, o.item) };
    const nonce = (orderer.state.sessionNonce as bigint) + 1n;
    const digest = orderDigest({ ...terms, worldId: world.worldId, serial: orderer.serial, epoch: orderer.state.epoch as bigint, nonce, expiry: o.expiry });
    return { terms, nonce, expiry: o.expiry, digest };
  });
  return { ...order, orderSig: await sign(order.digest) };
}

export async function acceptDuel(world: World, chosen: Derived, order: DuelOrder, orderer: Hero, acceptor: Hero, acceptNotAfter: bigint, sign: Signer, now = BigInt(Math.floor(Date.now() / 1000)), item = 0): Promise<DuelAcceptance> {
  const entry = requireOrderEntry(world, chosen, "duel", "accept");
  const acceptTerms = new Uint8Array(32);
  acceptTerms[0] = item;
  const digest = orderChecks(entry, () => {
    const t = order.terms;
    if (moduleAt(world, t.module) !== entry || t.death !== 0n) throw new Error("not a duel of this world for this version");
    // `order.digest` is the orderer's word; the acceptance commits to the digest checkOrder rebuilds from the terms.
    const od = checkOrder(world, postedOf(order, orderer), orderer, now).digest;
    checkItem(world, acceptor, item);
    // An acceptor outside the band could only forfeit its stake.
    if (!inBand(t.terms, acceptor, item)) throw new Error("the acceptor is outside the challenger's band");
    const latest = order.expiry < acceptNotAfter ? order.expiry : acceptNotAfter;
    for (const h of [acceptor, orderer]) checkEntryLife(world, h, latest + t.length);
    return acceptDigest({
      worldId: world.worldId, serial: acceptor.serial, seq: acceptor.state.seq as bigint, orderDigest: od,
      acceptTerms, ordererSheet: orderer.sheet, ordererState: orderer.state, acceptNotAfter,
    });
  });
  return { acceptTerms, acceptNotAfter, acceptSig: await sign(digest) };
}

/** Both heroes enter the duel at `t`, which must lie within the kernel's entry slack before now. */
export const engageDuel = (world: World, orderer: Hero, acceptor: Hero, order: DuelOrder, acceptance: DuelAcceptance, t: bigint): Spend =>
  engage(world, orderer, acceptor, { ...order.terms, t, nonce: order.nonce, expiry: order.expiry, orderSig: order.orderSig, ...acceptance });

export const concessionDigest = (c: { worldId: Uint8Array; program: Uint8Array; sessionId: Uint8Array; serial: bigint }): Uint8Array =>
  sha256(concatBytes(DOMAIN, Uint8Array.of(Kind.ACTION), c.worldId, Uint8Array.of(CONCEDE), c.program, c.sessionId, le(c.serial, 8)));

/** The input index, 0 or 1 within the pair, of the hero whose serial opens the session id. */
export function challengerOf(heroes: Pair): 0 | 1 {
  const sid = hex.encode(bytes(heroes[0].state.sessionId).subarray(0, 8));
  if (sid === hex.encode(le(heroes[0].serial, 8))) return 0;
  if (sid === hex.encode(le(heroes[1].serial, 8))) return 1;
  throw new Error("neither hero opened the session");
}

const blockOf = (h: Hero) => block(bytes(h.sheet.genome), levelOf(h.state.xp as bigint));

const record = (serial: bigint, stage: number, role: number, fighter: Uint8Array, side: Uint8Array, round: number, seed: Uint8Array, odds: Uint8Array): RecordData =>
  ({ serial, stage: BigInt(stage), data: concatBytes(Uint8Array.of(role), fighter, side, Uint8Array.of(round), seed, odds, new Uint8Array(20)) });

/** The stage-1 records `reveal` writes, in input order. */
export function revealed(heroes: Pair, sig: Uint8Array, kinds: readonly [number, number] = [0, 0]): [RecordData, RecordData] {
  const c = challengerOf(heroes);
  const a = equip(blockOf(heroes[c]!), kinds[c]), b = equip(blockOf(heroes[1 - c]!), kinds[1 - c]!);
  const state = encodeState(initialState(a, b));
  const odds = matchup(a, b);
  const seed = duelSeed(sig, bytes(heroes[0].state.sessionId));
  const at = (i: 0 | 1) => {
    const role = i === c ? 0 : 1;
    return record(heroes[i].serial, 1, role, encodeBlock(role === 0 ? a : b), state.subarray(5 * role, 5 * role + 5), 0, seed, odds.subarray(3 * role, 3 * role + 3));
  };
  return [at(0), at(1)];
}

export type Outcome = { readonly over: false; readonly next: [RecordData, RecordData] } | { readonly over: true; readonly winner: Side };

/** What `run` does with these stage records (raw, in input order): the next records, or the settled winner (0 the challenger). */
export function ran(heroes: Pair, rolls: readonly [Uint8Array, Uint8Array], roundCap: number): Outcome {
  const c = challengerOf(heroes);
  const rc = rolls[c]!, ra = rolls[1 - c]!;
  const a = decodeBlock(rc.subarray(10, 35)), b = decodeBlock(ra.subarray(10, 35));
  const round = rc[40]!;
  const seed = rc.subarray(41, 73);
  const f = fight(seed, a, b, Math.min(RUN_ROUNDS, roundCap - round), decodeState(concatBytes(rc.subarray(35, 40), ra.subarray(35, 40))), round);
  if (f.over || round + RUN_ROUNDS >= roundCap) return { over: true, winner: f.winner };
  const state = encodeState(f.state);
  const at = (i: 0 | 1): RecordData => {
    const r = rolls[i]!;
    const role = i === c ? 0 : 1;
    return record(heroes[i].serial, r[8]! + 1, role, r.subarray(10, 35), state.subarray(5 * role, 5 * role + 5), round + RUN_ROUNDS, seed, r.subarray(73, 76));
  };
  return { over: false, next: [at(0), at(1)] };
}

const lead = (contract: Contract, pool: Coin, fn: string, args: readonly unknown[]) => ({ coin: pool, contract, fn, args });
const continued = (contract: Contract, pool: Coin) => ({ script: contract.pkScript, amount: BigInt(pool.value) });
const slots = (heroes: Pair) => [BigInt(heroes[0].slot), BigInt(heroes[1].slot)];
const least = (...v: bigint[]) => v.reduce((x, y) => (y < x ? y : x));

/** The life the heroes carry in packet BOUND: their coins' expiry where known, at most their deadline plus MAX_SESSION and the renewal window. */
export function lifeOf(world: World, heroes: Pair): bigint {
  const known = heroes.flatMap((h) => (h.coin.expiresAt === undefined ? [] : [BigInt(h.coin.expiresAt)]));
  return least((heroes[0].state.sessionExpiry as bigint) + MAX_SESSION + BigInt(world.manifest.renewWindow), ...known);
}

/** Packet BOUND of a step `pool` leads: the heroes' life, cut to the pool coin's expiry. */
export function carried(world: World, pool: Coin, heroes: Pair): Record<number, Uint8Array> {
  if (pool.expiresAt === undefined) throw new Error("the pool coin's expiry is unknown");
  return { [BOUND]: le(least(BigInt(pool.expiresAt), lifeOf(world, heroes)), 4) };
}

/** `loser` is 0 or 1 in input order; the stake goes to the winner's payout program at output 3. */
function settled(world: World, contract: Contract, pool: Coin, heroes: Pair, fn: string, args: readonly unknown[], loser: 0 | 1): Spend {
  const lost = heroes[loser]!;
  const floor = lost.state.valueFloor as bigint;
  const stake = BigInt(lost.coin.value) - floor;
  const payout = stake > 0n ? [{ script: p2tr(bytes(heroes[1 - loser]!.sheet.ownerProgram)), amount: stake }] : [];
  return moduleStep(world, lead(contract, pool, fn, args), { outputs: [continued(contract, pool), ...payout] },
    heroes.map((hero, i) => ({ hero, amount: i === loser ? floor : BigInt(hero.coin.value), clear: true })));
}

/** `who` is the conceding hero's input, 1 or 2; `sig` is its owner's over `concessionDigest`. */
export const concede = (world: World, pool: Coin, heroes: Pair, who: 1 | 2, sig: Uint8Array, contract = world.duel): Spend =>
  settled(world, contract, pool, heroes, "concede", [...slots(heroes), BigInt(who), sig], who === 1 ? 0 : 1);

export const forfeit = (world: World, pool: Coin, heroes: Pair, contract = world.duel): Spend =>
  settled(world, contract, pool, heroes, "forfeit", slots(heroes), challengerOf(heroes) === 0 ? 1 : 0);

export const reveal = (world: World, pool: Coin, heroes: Pair, sig: Uint8Array, rolls: readonly [Uint8Array, Uint8Array], contract = world.duel): Spend =>
  moduleStep(world, lead(contract, pool, "reveal", [...slots(heroes), sig]), { outputs: [continued(contract, pool)], packets: carried(world, pool, heroes) },
    heroes.map((hero) => ({ hero })), revealed(heroes, sig, wielded(world, heroes, rolls)));

export function run(world: World, pool: Coin, heroes: Pair, rolls: readonly [Uint8Array, Uint8Array], roundCap: number, contract = world.duel): Spend {
  const o = ran(heroes, rolls, roundCap);
  if (!o.over) return moduleStep(world, lead(contract, pool, "run", slots(heroes)), { outputs: [continued(contract, pool)], packets: carried(world, pool, heroes) }, heroes.map((hero) => ({ hero })), o.next);
  const c = challengerOf(heroes);
  return settled(world, contract, pool, heroes, "run", slots(heroes), (o.winner === 0 ? 1 - c : c) as 0 | 1);
}

export async function rollsOf(world: World, heroes: Pair): Promise<[Uint8Array, Uint8Array]> {
  const at = async (h: Hero) => {
    const r = (await packetsOf(world.manifest.operator, h.coin.txid))[Roll.type]?.subarray(h.slot * Roll.size, (h.slot + 1) * Roll.size);
    if (r?.length !== Roll.size || hex.encode(r.subarray(0, 8)) !== hex.encode(le(h.serial, 8))) throw new Error(`${h.coin.txid}: no roll record for ${h.serial}`);
    return r;
  };
  return [await at(heroes[0]), await at(heroes[1])];
}

export async function duelCoins(world: World, contract = world.duel): Promise<Coin[]> {
  const script = hex.encode(contract.pkScript);
  return (await coinsAt(world.manifest.operator, [script])).filter((c) => c.script === script && !c.isSpent);
}

/** A pool coin that outlives a session ending at `deadline` by the renewal window, as every step requires; once the clock, `at` at
 * the latest, is within MAX_SESSION and the renewal window of the heroes' `life`, only one living no longer than that life. */
export function usableDuelCoin(world: World, coins: readonly Coin[], deadline: bigint, life?: bigint, at = BigInt(Math.floor(Date.now() / 1000))): Coin | undefined {
  const w = BigInt(world.manifest.renewWindow);
  const cap = life !== undefined && at >= life - MAX_SESSION - w ? life : undefined;
  // ponytail: one pool coin leads one step at a time and every client takes the longest-lived usable one, so overlapping duels collide and one is refused; pick at random or retry the next coin.
  return coins.filter((c) => !c.isUnrolled && !c.isSwept && c.assets.length === 0 && c.expiresAt !== undefined && BigInt(c.expiresAt) >= deadline + w && (cap === undefined || BigInt(c.expiresAt) <= cap))
    .toSorted((a, b) => b.expiresAt! - a.expiresAt!)[0];
}

export interface Step extends Sent {
  readonly fn: string;
}

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Waits for `round`; relays publish a round shortly after it is due. */
export async function beaconAt(round: number, tries = 30): Promise<Uint8Array> {
  await pause(Math.max(0, (timeOfRound(round, EVMNET) + 1) * 1000 - Date.now()));
  for (let i = 1; ; i++) {
    try {
      return hex.decode((await fetchRound(round)).signature);
    } catch (e) {
      if (i >= tries) throw e;
      await pause(1_000);
    }
  }
}

/** Drives `forfeit`, or `reveal` and `run`, from the duel's current coins until both heroes are idle. */
export async function settleDuel(world: World, start: Pair, roundCap: number, o: { pool?: Coin; beacon?: (round: number) => Promise<Uint8Array> } = {}) {
  const url = world.manifest.operator;
  const entry = moduleAt(world, bytes(start[0].state.sessionModule));
  if (!entry?.contract || entry.kind !== "duel" || moduleAt(world, bytes(start[1].state.sessionModule)) !== entry) throw new Error("no shared Duel for this session");
  if (roundCap !== duelCap(entry)) throw new Error(`${entry.id}: wrong roundCap for the session`);
  const contract = entry.contract;
  if (o.pool && o.pool.script !== entry.script) throw new Error(`${entry.id}: pool coin is at another script`);
  let heroes = start;
  let pool = o.pool ?? usableDuelCoin(world, await duelCoins(world, contract), heroes[0].state.sessionExpiry as bigint, lifeOf(world, heroes));
  if (!pool) throw new Error("no pool coin lives long enough for this duel");
  const steps: Step[] = [];
  while (heroes[0].state.mode === Mode.SESSION) {
    const c = challengerOf(heroes);
    const rolls = await rollsOf(world, heroes);
    let s: Spend;
    if (rolls[0][8] !== 0) s = run(world, pool, heroes, rolls, roundCap, contract);
    else if (inBand(rolls[c]!.subarray(10, 42), heroes[1 - c]!, wielded(world, heroes, rolls)[1 - c])) s = reveal(world, pool, heroes, await (o.beacon ?? beaconAt)(duelRound(heroes[0].state.sessionStart as bigint)), rolls, contract);
    else s = forfeit(world, pool, heroes, contract);
    const sent = await spend(world, s.legs, s.spec);
    steps.push({ fn: s.legs[0]!.fn, ...sent });
    pool = await coin(url, sent.arkTxid, 0);
    heroes = [await readHero(world, await coin(url, sent.arkTxid, 1)), await readHero(world, await coin(url, sent.arkTxid, 2))];
  }
  return { heroes, steps, pool };
}

export function inBand(terms: Uint8Array, acceptor: Hero, kind = 0): boolean {
  const { low, high } = bandOfTerms(terms);
  const r = rating(equip(blockOf(acceptor), kind));
  return low <= r && r <= high;
}

/** A coin of `pool`, the world's Duel or DeathMatch contract, renewed by the publisher. */
export const renewPool = (pool: Contract, coin: Coin, sign: Signer): Renewal => ({
  legs: [{ coin, contract: pool, fn: "renew", signer: sign }],
});
