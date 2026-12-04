import { hex } from "@scure/base";
import { EVMNET, fetchRound, timeOfRound } from "@arkade/beacon";
import { Mode, Roll, decode } from "@arkade/packet-state";
import { bandOf, duelRound, rating } from "../engine/duel.ts";
import { block, levelOf } from "../engine/fight.ts";
import { abort, type Spend } from "./actions.ts";
import { challengerOf, duelCoins, forfeit, reveal, run, usableDuelCoin, type Pair } from "./duel.ts";
import { coinAt, packetsOf, readHero, unitsAt, virtualTx, type Coin, type Hero } from "./ledger.ts";
import { hunt, huntRound, huntTerms, resolveHunt, stockCoins, usableStock, type Stock } from "./wilds.ts";
import type { World } from "./world.ts";

/** Seconds kept clear of each time the operator checks: its clock trails ours by up to a second. */
export const MARGIN = 3;
const BEACON_DELAY = 2;

/** One session: its hero, or a duel's two in slot order, their roll records, and the coins its module leads with. */
export interface Seen {
  readonly heroes: readonly Hero[];
  readonly rolls: readonly (Uint8Array | undefined)[];
  readonly stock: readonly Stock[];
  readonly pool: readonly Coin[];
  readonly beacon?: Uint8Array;
}

export interface Ready {
  readonly fn: "hunt" | "forfeit" | "reveal" | "run" | "abort";
  readonly heroes: readonly Hero[];
  readonly coin?: Coin;
  readonly spends: () => Spend[];
}

/** A `beacon` step is a hunt or a reveal waiting on the signature of `round`. */
export type Step = Ready | { readonly fn: "beacon"; readonly round: number };

const inSession = (h: Hero) => h.state.mode === Mode.SESSION;
const settling = (h: Hero, now: number) => now + MARGIN < Number(h.state.sessionExpiry);
const program = (c: { pkScript: Uint8Array }) => hex.encode(c.pkScript.subarray(2));

function moduleOf(world: World, h: Hero): "wilds" | "duel" | undefined {
  const m = hex.encode(h.state.sessionModule as Uint8Array);
  return m === program(world.wilds) ? "wilds" : m === program(world.duel) ? "duel" : undefined;
}

/** The next step that needs no signature: a settling step while the deadline is ahead, else `abort` once Hero.abort allows it. */
export function nextStep(world: World, s: Seen, now: number): Step | undefined {
  const [h] = s.heroes;
  if (!h || !s.heroes.every(inSession)) return undefined;
  const settle = settling(h, now) ? settled(world, s, now) : undefined;
  if (settle) return settle;
  const due = (at: number) => now >= at + MARGIN;
  const heroes = s.heroes.filter((x) => due(Number(x.state.sessionExpiry)) || (x.coin.expiresAt !== undefined && due(x.coin.expiresAt - world.manifest.renewWindow)));
  return heroes.length ? { fn: "abort", heroes, spends: () => heroes.map((x) => abort(world, x)) } : undefined;
}

function settled(world: World, s: Seen, now: number): Step | undefined {
  try {
    const kind = moduleOf(world, s.heroes[0]!);
    return kind === "wilds" ? hunting(world, s, now) : kind === "duel" ? dueling(world, s, now) : undefined;
  } catch {
    return undefined;
  }
}

function hunting(world: World, s: Seen, now: number): Step | undefined {
  const [h] = s.heroes, [roll] = s.rolls;
  if (!h || h.state.partner !== 0n || roll?.[8] !== 0 || !usableStock(world, s.stock, h, false, 0n)) return undefined;
  const terms = roll.slice(10, 42);
  if (hex.encode(huntTerms(terms[0]!, terms[1]!)) !== hex.encode(terms)) return undefined;
  const round = huntRound(h.state.sessionStart as bigint);
  if (now < timeOfRound(round, EVMNET) + BEACON_DELAY) return undefined;
  const sig = s.beacon;
  if (!sig) return { fn: "beacon", round };
  const hunter = { ...h, terms };
  const r = resolveHunt(hunter, sig);
  const stock = usableStock(world, s.stock, h, r.won, r.reward);
  return stock && { fn: "hunt", heroes: s.heroes, coin: stock, spends: () => [hunt(world, stock, hunter, sig)] };
}

function dueling(world: World, s: Seen, now: number): Step | undefined {
  const [a, b] = s.heroes, [ra, rb] = s.rolls;
  if (!a || !b || !ra || !rb || ra[8] !== rb[8]) return undefined;
  const pair: Pair = [a, b];
  const pool = usableDuelCoin(world, s.pool, a.state.sessionExpiry as bigint);
  if (!pool) return undefined;
  const step = (fn: Ready["fn"], spends: () => Spend[]): Ready => ({ fn, heroes: pair, coin: pool, spends });
  if (ra[8] !== 0) return step("run", () => [run(world, pool, pair, [ra, rb])]);
  const c = challengerOf(pair);
  const acceptor = pair[1 - c]!;
  const { low, high } = bandOf((c === 0 ? ra : rb).slice(10, 42));
  const r = rating(block(acceptor.sheet.genome as Uint8Array, levelOf(acceptor.state.xp as bigint)));
  if (r < low || r > high) return step("forfeit", () => [forfeit(world, pool, pair)]);
  const round = duelRound(a.state.sessionStart as bigint);
  if (now < timeOfRound(round, EVMNET) + BEACON_DELAY) return undefined;
  const sig = s.beacon;
  return sig ? step("reveal", () => [reveal(world, pool, pair, sig)]) : { fn: "beacon", round };
}

/** `step`, or for a `beacon` step the step that round's signature decides. */
export async function withBeacon(world: World, s: Seen, step: Step, now: number): Promise<Ready> {
  if (step.fn !== "beacon") return step;
  const next = nextStep(world, { ...s, beacon: hex.decode((await fetchRound(step.round)).signature) }, now);
  if (!next || next.fn === "beacon") throw new Error(`no coin can lead the step round ${step.round} decides`);
  return next;
}

export interface Coins {
  readonly stock: () => Promise<Stock[]>;
  readonly pool: () => Promise<Coin[]>;
}

/** The Wilds stock and the Duel pool, each listed on first use only. */
export function coinLists(world: World): Coins {
  let stock: Promise<Stock[]> | undefined, pool: Promise<Coin[]> | undefined;
  return { stock: () => (stock ??= stockCoins(world)), pool: () => (pool ??= duelCoins(world)) };
}

async function rollAt(world: World, h: Hero): Promise<Uint8Array | undefined> {
  const r = (await packetsOf(world.manifest.operator, h.coin.txid))[Roll.type]?.slice(h.slot * Roll.size, (h.slot + 1) * Roll.size);
  return r?.length === Roll.size && decode(Roll, r).serial === h.serial ? r : undefined;
}

/** What `nextStep` reads for one session: nothing once it is past settling or its module is not the world's Wilds or Duel. */
export async function look(world: World, heroes: readonly Hero[], now: number, coins: Coins): Promise<Seen> {
  const [h] = heroes;
  const kind = h && settling(h, now) ? moduleOf(world, h) : undefined;
  return {
    heroes,
    rolls: kind ? await Promise.all(heroes.map((x) => rollAt(world, x))) : [],
    stock: kind === "wilds" ? await coins.stock() : [],
    pool: kind === "duel" ? await coins.pool() : [],
  };
}

const sameSession = (a: Hero, b: Hero) =>
  inSession(b) && b.state.partner === a.serial && hex.encode(b.state.sessionId as Uint8Array) === hex.encode(a.state.sessionId as Uint8Array);

async function partnerOf(world: World, h: Hero): Promise<Hero | undefined> {
  const url = world.manifest.operator;
  const tx = await virtualTx(url, h.coin.txid);
  for (let vout = 0; vout < tx.outputsLength; vout++) {
    if (unitsAt(tx, world.assets.hero, vout) !== h.state.partner) continue;
    const c = await coinAt(url, h.coin.txid, vout);
    return c && !c.isSpent ? readHero(world, c) : undefined;
  }
  return undefined;
}

/** `h`, with the partner sharing its session: from `known` when there, else from the transaction that holds both. */
export async function withPartner(world: World, h: Hero, known: (serial: bigint) => Hero | undefined): Promise<Hero[]> {
  const serial = h.state.partner as bigint;
  if (serial === 0n) return [h];
  const p = known(serial) ?? await partnerOf(world, h);
  return p && sameSession(h, p) ? [h, p].sort((x, y) => x.slot - y.slot) : [h];
}
