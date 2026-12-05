import { concatBytes } from "@noble/hashes/utils.js";
import { hex } from "@scure/base";
import type { RecordData } from "@arkade/packet-state";
import { ABSORB_CHANCE, DEATH_MATCH_ROUND_CAP } from "../engine/death-match.ts";
import { duelRound } from "../engine/duel.ts";
import { decodeBlock, decodeState, encodeState, fight, type Side } from "../engine/fight.ts";
import { checkEntryLife, engage, moduleStep, type Spend } from "./actions.ts";
import { p2tr } from "./address.ts";
import { MAX_DUEL, MIN_LENGTH, RUN_ROUNDS, bandOfTerms, beaconAt, carried, challengerOf, checkItem, duelTerms, inBand, lifeOf, revealed, rollsOf, usableDuelCoin, wielded, type DuelAcceptance, type Pair, type Step } from "./duel.ts";
import { CARRIER, absorbed, acceptDigest, orderDigest, type SessionTerms } from "./kernel.ts";
import { coin, coinsAt, readHero, type Coin, type Hero } from "./ledger.ts";
import { checkOrder, postedOf } from "./orders.ts";
import { spend, type Signer } from "./tx.ts";
import { moduleAt, type Contract, type World } from "./world.ts";

export const BAG_KINDS = 6;

export interface DeathMatchOrder {
  readonly terms: SessionTerms;
  readonly nonce: bigint;
  readonly expiry: bigint;
  readonly digest: Uint8Array;
  readonly orderSig: Uint8Array;
}

const program = (world: World) => world.deathMatch.pkScript.slice(2);
const bytes = (v: unknown) => v as Uint8Array;

function checkTerms(world: World, t: SessionTerms) {
  if (hex.encode(t.module) !== hex.encode(program(world))) throw new Error("not a death match of this world");
  if (t.death !== 1n) throw new Error("a death match is signed with death");
  if (t.energy !== 0n) throw new Error("a death match spends no energy");
  if (t.stake < 0n || (t.stake > 0n && t.stake < CARRIER)) throw new RangeError(`a stake is 0 or at least ${CARRIER} sats`);
  if (t.length < BigInt(MIN_LENGTH) || t.length > BigInt(MAX_DUEL)) throw new RangeError(`a death match lasts ${MIN_LENGTH}..${MAX_DUEL} s`);
  bandOfTerms(t.terms);
}

function buriable(world: World, h: Hero) {
  if (h.coin.assets.filter((a) => a.assetId !== world.assets.hero).length > BAG_KINDS) throw new Error(`hero ${h.serial} holds more than ${BAG_KINDS} bag kinds`);
}

const digestOf = (world: World, orderer: Hero, o: Pick<DeathMatchOrder, "terms" | "nonce" | "expiry">) =>
  orderDigest({ ...o.terms, worldId: world.worldId, serial: orderer.serial, epoch: orderer.state.epoch as bigint, nonce: o.nonce, expiry: o.expiry });

export async function orderDeathMatch(world: World, orderer: Hero, o: { stake: bigint; length: number; low: number; high: number; expiry: bigint; item?: number }, sign: Signer): Promise<DeathMatchOrder> {
  const terms = { module: program(world), stake: o.stake, death: 1n, energy: 0n, length: BigInt(o.length), terms: duelTerms(o.low, o.high, o.item) };
  checkTerms(world, terms);
  buriable(world, orderer);
  checkEntryLife(world, orderer, o.expiry + terms.length);
  checkItem(world, orderer, o.item ?? 0);
  const order = { terms, nonce: (orderer.state.sessionNonce as bigint) + 1n, expiry: o.expiry };
  const digest = digestOf(world, orderer, order);
  return { ...order, digest, orderSig: await sign(digest) };
}

/** Signs only an order it recomputed from the terms it checked and found signed by the orderer's owner. */
export async function acceptDeathMatch(world: World, order: DeathMatchOrder, orderer: Hero, acceptor: Hero, acceptNotAfter: bigint, sign: Signer, now = BigInt(Math.floor(Date.now() / 1000)), item = 0): Promise<DuelAcceptance> {
  // checkOrder takes any module of the world, and a duel is accepted only through acceptDuel.
  if (hex.encode(order.terms.module) !== hex.encode(program(world))) throw new Error("not a death match of this world");
  const digest = checkOrder(world, postedOf(order, orderer), orderer, now).digest;
  buriable(world, orderer);
  buriable(world, acceptor);
  checkItem(world, acceptor, item);
  if (!inBand(order.terms.terms, acceptor, item)) throw new Error("the acceptor is outside the challenger's band");
  const latest = order.expiry < acceptNotAfter ? order.expiry : acceptNotAfter;
  for (const h of [acceptor, orderer]) checkEntryLife(world, h, latest + order.terms.length);
  const acceptTerms = new Uint8Array(32);
  acceptTerms[0] = item;
  const accepted = acceptDigest({
    worldId: world.worldId, serial: acceptor.serial, seq: acceptor.state.seq as bigint, orderDigest: digest,
    acceptTerms, ordererSheet: orderer.sheet, ordererState: orderer.state, acceptNotAfter,
  });
  return { acceptTerms, acceptNotAfter, acceptSig: await sign(accepted) };
}

export const engageDeathMatch = (world: World, orderer: Hero, acceptor: Hero, order: DeathMatchOrder, acceptance: DuelAcceptance, t: bigint): Spend =>
  engage(world, orderer, acceptor, { ...order.terms, t, nonce: order.nonce, expiry: order.expiry, orderSig: order.orderSig, ...acceptance });

const record = (serial: bigint, stage: number, role: number, fighter: Uint8Array, side: Uint8Array, round: number, seed: Uint8Array, odds: Uint8Array): RecordData =>
  ({ serial, stage: BigInt(stage), data: concatBytes(Uint8Array.of(role), fighter, side, Uint8Array.of(round), seed, odds, new Uint8Array(20)) });

export type Next =
  | { readonly fn: "forfeit" | "reveal" }
  | { readonly fn: "run"; readonly next: [RecordData, RecordData] }
  | { readonly fn: "bury"; readonly winner: Side };

/** The one step the DeathMatch accepts at these records (raw, in input order); a winner of 0 is the challenger. */
export function nextStep(heroes: Pair, rolls: readonly [Uint8Array, Uint8Array], kinds: readonly [number, number] = [0, 0]): Next {
  const c = challengerOf(heroes);
  const rc = rolls[c]!, ra = rolls[1 - c]!;
  if (rc[8] === 0) return { fn: inBand(rc.subarray(10, 42), heroes[1 - c]!, kinds[1 - c]) ? "reveal" : "forfeit" };
  const a = decodeBlock(rc.subarray(10, 35)), b = decodeBlock(ra.subarray(10, 35));
  const round = rc[40]!;
  const state = decodeState(concatBytes(rc.subarray(35, 40), ra.subarray(35, 40)));
  const decided = round >= DEATH_MATCH_ROUND_CAP || state.some((s) => s.hp === 0);
  const f = fight(rc.subarray(41, 73), a, b, decided ? 0 : RUN_ROUNDS, state, round);
  if (decided) return { fn: "bury", winner: f.winner };
  const s = encodeState(f.state);
  const at = (i: 0 | 1): RecordData => {
    const r = rolls[i]!, role = i === c ? 0 : 1;
    return record(heroes[i].serial, r[8]! + 1, role, r.subarray(10, 35), s.subarray(5 * role, 5 * role + 5), round + RUN_ROUNDS, r.subarray(41, 73), r.subarray(73, 76));
  };
  return { fn: "run", next: [at(0), at(1)] };
}

const lead = (contract: Contract, pool: Coin, fn: string, args: readonly unknown[]) => ({ coin: pool, contract, fn, args });
const continued = (contract: Contract, pool: Coin) => ({ script: contract.pkScript, amount: BigInt(pool.value) });
const slots = (heroes: Pair) => [BigInt(heroes[0].slot), BigInt(heroes[1].slot)];
const stakeOf = (lost: Hero) => BigInt(lost.coin.value) - (lost.state.valueFloor as bigint);
const paidTo = (winner: Hero, stake: bigint) => (stake > 0n ? [{ script: p2tr(bytes(winner.sheet.ownerProgram)), amount: stake }] : []);

/** The acceptor, outside the challenger's band, pays its stake; nobody dies. */
export function forfeit(world: World, pool: Coin, heroes: Pair, contract: Contract = world.deathMatch): Spend {
  const loser = 1 - challengerOf(heroes);
  const lost = heroes[loser]!;
  return moduleStep(world, lead(contract, pool, "forfeit", slots(heroes)), { outputs: [continued(contract, pool), ...paidTo(heroes[1 - loser]!, stakeOf(lost))] },
    heroes.map((hero, i) => ({ hero, amount: i === loser ? (lost.state.valueFloor as bigint) : BigInt(hero.coin.value), clear: true })));
}

export const reveal = (world: World, pool: Coin, heroes: Pair, sig: Uint8Array, rolls: readonly [Uint8Array, Uint8Array], contract: Contract = world.deathMatch): Spend =>
  moduleStep(world, lead(contract, pool, "reveal", [...slots(heroes), sig]), { outputs: [continued(contract, pool)], packets: carried(world, pool, heroes) }, heroes.map((hero) => ({ hero })),
    revealed(heroes, sig, wielded(world, heroes, rolls)));

export function run(world: World, pool: Coin, heroes: Pair, rolls: readonly [Uint8Array, Uint8Array], contract: Contract = world.deathMatch): Spend {
  const s = nextStep(heroes, rolls);
  if (s.fn !== "run") throw new Error(`the records call for ${s.fn}, not run`);
  return moduleStep(world, lead(contract, pool, "run", slots(heroes)), { outputs: [continued(contract, pool)], packets: carried(world, pool, heroes) }, heroes.map((hero) => ({ hero })), s.next);
}

/** `loser` of a decided fight, in input order. */
export function loserOf(heroes: Pair, rolls: readonly [Uint8Array, Uint8Array]): 0 | 1 {
  const s = nextStep(heroes, rolls);
  if (s.fn !== "bury") throw new Error(`the records call for ${s.fn}, not bury`);
  const c = challengerOf(heroes);
  return (s.winner === 0 ? 1 - c : c) as 0 | 1;
}

/** The loser's HERO units burn and its purse and bag go to its owner; the winner takes the stake and the absorbed genome. */
export function bury(world: World, pool: Coin, heroes: Pair, rolls: readonly [Uint8Array, Uint8Array], contract: Contract = world.deathMatch): Spend {
  const loser = loserOf(heroes, rolls);
  const lost = heroes[loser]!;
  const seed = rolls[0].subarray(41, 73);
  return moduleStep(world, lead(contract, pool, "bury", slots(heroes)), { outputs: [continued(contract, pool), ...paidTo(heroes[1 - loser]!, stakeOf(lost))] },
    heroes.map((hero, i) => (i === loser
      ? { hero, fn: "obeyDeath" as const, amount: lost.state.valueFloor as bigint }
      : { hero, fn: "obeyAbsorb" as const, sheet: absorbed(hero.sheet, lost.sheet, seed, ABSORB_CHANCE), clear: true })));
}

export async function deathMatchCoins(world: World, contract = world.deathMatch): Promise<Coin[]> {
  const script = hex.encode(contract.pkScript);
  return (await coinsAt(world.manifest.operator, [script])).filter((c) => c.script === script && !c.isSpent);
}

export type Settled =
  | { readonly fn: "forfeit"; readonly steps: Step[]; readonly pool: Coin; readonly heroes: Pair }
  | { readonly fn: "bury"; readonly steps: Step[]; readonly pool: Coin; readonly winner: Hero; readonly payout: Coin };

/** Drives a death match from public records alone: forfeit, or reveal, run until decided, then bury. */
export async function settleDeathMatch(world: World, start: Pair, o: { pool?: Coin; beacon?: (round: number) => Promise<Uint8Array> } = {}): Promise<Settled> {
  const url = world.manifest.operator;
  const entry = moduleAt(world, bytes(start[0].state.sessionModule));
  if (!entry?.contract || entry.kind !== "deathMatch" || moduleAt(world, bytes(start[1].state.sessionModule)) !== entry) throw new Error("no shared DeathMatch for this session");
  const contract = entry.contract;
  if (o.pool && o.pool.script !== entry.script) throw new Error(`${entry.id}: pool coin is at another script`);
  let heroes = start;
  let pool = o.pool ?? usableDuelCoin(world, await deathMatchCoins(world, contract), heroes[0].state.sessionExpiry as bigint, lifeOf(world, heroes));
  if (!pool) throw new Error("no pool coin lives long enough for this death match");
  const steps: Step[] = [];
  for (;;) {
    const rolls = await rollsOf(world, heroes);
    const { fn } = nextStep(heroes, rolls, wielded(world, heroes, rolls));
    const s = fn === "forfeit" ? forfeit(world, pool, heroes, contract)
      : fn === "reveal" ? reveal(world, pool, heroes, await (o.beacon ?? beaconAt)(duelRound(heroes[0].state.sessionStart as bigint)), rolls, contract)
      : fn === "run" ? run(world, pool, heroes, rolls, contract) : bury(world, pool, heroes, rolls, contract);
    const sent = await spend(world, s.legs, s.spec);
    steps.push({ fn, ...sent });
    pool = await coin(url, sent.arkTxid, 0);
    if (fn === "bury") {
      const loser = loserOf(heroes, rolls);
      return { fn, steps, pool, winner: await readHero(world, await coin(url, sent.arkTxid, 2 - loser)), payout: await coin(url, sent.arkTxid, 1 + loser) };
    }
    heroes = [await readHero(world, await coin(url, sent.arkTxid, 1)), await readHero(world, await coin(url, sent.arkTxid, 2))];
    if (fn === "forfeit") return { fn, steps, pool, heroes };
  }
}
