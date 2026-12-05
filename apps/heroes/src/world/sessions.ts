import { hex } from "@scure/base";
import { EVMNET, fetchRound, timeOfRound } from "@arkade/beacon";
import { Mode, Roll, decode } from "@arkade/packet-state";
import { duelRound } from "../engine/duel.ts";
import { abort, type Spend } from "./actions.ts";
import * as DM from "./death-match.ts";
import { challengerOf, forfeit, inBand, lifeOf, reveal, run, usableDuelCoin, wielded, type Pair } from "./duel.ts";
import { MAX_SESSION } from "./kernel.ts";
import { coinAt, coinsAt, packetsOf, readHero, unitsAt, virtualTx, type Coin, type Hero } from "./ledger.ts";
import { hunt, huntRound, huntTerms, resolveHunt, stockCoins, usableStock, type Stock } from "./wilds.ts";
import { duelCap, moduleAt, type Derived, type World } from "./world.ts";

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
  readonly fn: "hunt" | "forfeit" | "reveal" | "run" | "bury" | "abort";
  readonly heroes: readonly Hero[];
  readonly coin?: Coin;
  readonly spends: () => Spend[];
}

/** A `beacon` step is a hunt or a reveal waiting on the signature of `round`. */
export type Step = Ready | { readonly fn: "beacon"; readonly round: number };

const inSession = (h: Hero) => h.state.mode === Mode.SESSION;
const settling = (h: Hero, now: number) => now + MARGIN < Number(h.state.sessionExpiry);
function moduleOf(world: World, h: Hero): Derived | undefined {
  const entry = moduleAt(world, h.state.sessionModule as Uint8Array);
  return entry?.contract ? entry : undefined;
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
    const entry = moduleOf(world, s.heroes[0]!);
    if (!entry) return undefined;
    return entry.kind === "wilds" ? hunting(world, s, now, entry) : dueling(world, s, now, entry);
  } catch {
    return undefined;
  }
}

function hunting(world: World, s: Seen, now: number, entry: Derived): Step | undefined {
  const [h] = s.heroes, [roll] = s.rolls;
  if (!h || h.state.partner !== 0n || roll?.[8] !== 0) return undefined;
  const coins = s.stock.filter((c) => c.script === entry.script);
  if (!usableStock(world, coins, h, false, 0n)) return undefined;
  const terms = roll.slice(10, 42);
  if (hex.encode(huntTerms(terms[0]!, terms[1]!)) !== hex.encode(terms)) return undefined;
  const round = huntRound(h.state.sessionStart as bigint);
  if (now < timeOfRound(round, EVMNET) + BEACON_DELAY) return undefined;
  const sig = s.beacon;
  if (!sig) return { fn: "beacon", round };
  const hunter = { ...h, terms };
  const r = resolveHunt(hunter, sig);
  const stock = usableStock(world, coins, h, r.won, r.reward);
  return stock && { fn: "hunt", heroes: s.heroes, coin: stock, spends: () => [hunt(world, stock, hunter, sig, entry)] };
}

function dueling(world: World, s: Seen, now: number, entry: Derived): Step | undefined {
  const [a, b] = s.heroes, [ra, rb] = s.rolls;
  if (!a || !b || !ra || !rb || ra[8] !== rb[8] || moduleOf(world, b) !== entry) return undefined;
  const pair: Pair = [a, b], rolls = [ra, rb] as const;
  const { contract, kind, script } = entry;
  const coins = s.pool.filter((c) => c.script === script);
  const pool = usableDuelCoin(world, coins, a.state.sessionExpiry as bigint, ra[8] === 0 ? undefined : lifeOf(world, pair), BigInt(Math.floor(now) + MARGIN));
  if (!pool) return undefined;
  const m = kind === "duel" ? { forfeit, reveal } : DM;
  const kinds = wielded(world, pair, rolls);
  const roundCap = kind === "duel" ? duelCap(entry) : undefined;
  const fn = roundCap !== undefined ? duelNext(pair, rolls, kinds, roundCap) : DM.nextStep(pair, rolls, kinds).fn;
  if (!fn) return undefined;
  const step = (spend: () => Spend): Ready => ({ fn, heroes: pair, coin: pool, spends: () => [spend()] });
  if (fn === "forfeit") return step(() => m.forfeit(world, pool, pair, contract));
  if (fn === "run") return step(() => roundCap !== undefined ? run(world, pool, pair, rolls, roundCap, contract) : DM.run(world, pool, pair, rolls, contract));
  if (fn === "bury") return step(() => DM.bury(world, pool, pair, rolls, contract));
  const round = duelRound(a.state.sessionStart as bigint);
  if (now < timeOfRound(round, EVMNET) + BEACON_DELAY) return undefined;
  const sig = s.beacon;
  return sig ? step(() => m.reveal(world, pool, pair, sig, rolls, contract)) : { fn: "beacon", round };
}

/** The Duel's step at these records: it has no bury, as its run settles a decided fight. */
function duelNext(pair: Pair, rolls: readonly [Uint8Array, Uint8Array], kinds: readonly [number, number], roundCap: number): "forfeit" | "reveal" | "run" | undefined {
  if (rolls[0][8] !== 0) return rolls.every((r) => r[40]! < roundCap) ? "run" : undefined;
  const c = challengerOf(pair);
  return inBand(rolls[c].subarray(10, 42), pair[1 - c]!, kinds[1 - c]) ? "reveal" : "forfeit";
}

export interface Need {
  readonly script: string;
  readonly from: number;
  readonly to: number;
}

/** For a duel past its reveal whose life ends before its deadline plus MAX_SESSION and the renewal window, the pool coins it leads
 * with once the clock nears that life: those expiring from its deadline plus the renewal window to the life, which a renewal would lengthen past it. */
export function needs(world: World, s: Seen): Need | undefined {
  const [a, b] = s.heroes, entry = a && moduleOf(world, a);
  if (!a || !b || !s.rolls[0]?.[8] || !entry || entry.kind === "wilds") return undefined;
  const from = (a.state.sessionExpiry as bigint) + BigInt(world.manifest.renewWindow), life = lifeOf(world, [a, b]);
  return life < from + MAX_SESSION ? { script: entry.script, from: Number(from), to: Number(life) } : undefined;
}

/** `step`, or for a `beacon` step the step that round's signature decides. */
export async function withBeacon(world: World, s: Seen, step: Step, now: number): Promise<Ready> {
  if (step.fn !== "beacon") return step;
  const next = nextStep(world, { ...s, beacon: hex.decode((await fetchRound(step.round)).signature) }, now);
  if (!next || next.fn === "beacon") throw new Error(`no coin can lead the step round ${step.round} decides`);
  return next;
}

type Inventory = Pick<Seen, "stock" | "pool">;
export type Coins = (entry: Derived) => Promise<Inventory>;

export function coinLists(world: World, held: ReadonlySet<string> = new Set()): Coins {
  const lists = new Map<string, Promise<Inventory>>();
  return (entry) => {
    const { kind, script } = entry;
    let list = lists.get(script);
    if (!list) {
      const usable = (c: Coin) => c.script === script && !c.isSpent && !held.has(`${c.txid}:${c.vout}`);
      list = kind === "wilds"
        ? stockCoins(world, entry).then((stock) => ({ stock: stock.filter(usable), pool: [] }))
        : coinsAt(world.manifest.operator, [script]).then((pool) => ({ stock: [], pool: pool.filter(usable) }));
      lists.set(script, list);
    }
    return list;
  };
}

async function rollAt(world: World, h: Hero): Promise<Uint8Array | undefined> {
  const r = (await packetsOf(world.manifest.operator, h.coin.txid))[Roll.type]?.slice(h.slot * Roll.size, (h.slot + 1) * Roll.size);
  return r?.length === Roll.size && decode(Roll, r).serial === h.serial ? r : undefined;
}

/** Reads the records and coins for a session while its module can settle. */
export async function look(world: World, heroes: readonly Hero[], now: number, coins: Coins): Promise<Seen> {
  const [h] = heroes;
  const entry = h && settling(h, now) ? moduleOf(world, h) : undefined;
  if (!entry) return { heroes, rolls: [], stock: [], pool: [] };
  return {
    heroes,
    rolls: await Promise.all(heroes.map((x) => rollAt(world, x))),
    ...await coins(entry),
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
