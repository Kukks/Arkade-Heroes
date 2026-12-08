import { hex } from "@scure/base";
import { sha256 } from "@noble/hashes/sha2.js";
import { concatBytes } from "@noble/hashes/utils.js";
import { EVMNET } from "@arkade/beacon";
import { Roll, decode, encode, type RecordData } from "@arkade/packet-state";
import * as F from "../engine/fight.ts";
import { checkEntryLife, enter, moduleStep, type Renewal, type Spend } from "./actions.ts";
import { p2tr } from "./address.ts";
import { CARRIER, enterDigest } from "./kernel.ts";
import { coinsAt, held, packetsOf, readHero, type Coin, type Hero } from "./ledger.ts";
import type { Signer } from "./tx.ts";
import type { Contract, Derived, World } from "./world.ts";

export const HUNT_ENERGY = 10n;
export const MAX_HUNT = 3_600;
export const HUNT_LEAD = 42;
export const MAX_DEPTH = 32;
export const ELEMENTS = 8;
export const HUNT_ROUNDS = 3;
/** The hero's `obey` refuses a transaction with more asset groups. */
export const MAX_ASSET_GROUPS = 16;

/** A hero in a hunt, with the 32 bytes of terms from its entry roll. */
export interface Hunter extends Hero {
  readonly terms: Uint8Array;
}

export interface Stock extends Coin {
  readonly trophy: bigint;
}

export const stockTrophy = (entry: Derived): string => entry.args.trophy as string;

export function huntTerms(element: number, depth: number): Uint8Array {
  if (!Number.isInteger(element) || element < 0 || element >= ELEMENTS) throw new RangeError(`element ${element} is not below ${ELEMENTS}`);
  if (!Number.isInteger(depth) || depth < 0 || depth > MAX_DEPTH) throw new RangeError(`depth ${depth} is not at most ${MAX_DEPTH}`);
  const terms = new Uint8Array(32);
  terms[0] = element;
  terms[1] = depth;
  return terms;
}

/** The first beacon round due at or after `start + HUNT_LEAD`, as the script computes it. */
export const huntRound = (start: number | bigint): number =>
  Math.floor((Number(start) + HUNT_LEAD - EVMNET.genesis + EVMNET.period - 1) / EVMNET.period) + 1;

export const huntSeed = (signature: Uint8Array, sessionId: Uint8Array): Uint8Array => sha256(concatBytes(signature, sessionId));

const le = (v: bigint, n: number) => Uint8Array.from({ length: n }, (_, i) => Number((v >> BigInt(8 * i)) & 0xffn));

export function resolveHunt(hero: Pick<Hunter, "sheet" | "state" | "terms">, signature: Uint8Array) {
  const [element = 0, depth = 0] = hero.terms;
  const round = huntRound(hero.state.sessionStart as bigint);
  const seed = huntSeed(signature, hero.state.sessionId as Uint8Array);
  const fighter = F.block(hero.sheet.genome as Uint8Array, F.levelOf(hero.state.xp as bigint));
  const creature = F.monster(seed, element, depth);
  const fight = F.fight(seed, fighter, creature, HUNT_ROUNDS);
  const won = fight.winner === 0;
  const reward = won ? BigInt(3 + depth) : 0n;
  const outcome: RecordData = {
    serial: hero.sheet.serial as bigint, stage: 1n,
    data: concatBytes(Uint8Array.of(won ? 1 : 0), le(BigInt(round), 8), seed, F.encodeState(fight.state), Uint8Array.of(element, depth, Number(reward)), new Uint8Array(33)),
  };
  encode(Roll, outcome);
  return { round, seed, fighter, creature, fight, won, reward, outcome };
}

/** The kernel's `enter` for a hunt: no stake, no death, `HUNT_ENERGY`, signed by `sign`. */
export async function enterHunt(world: World, hero: Hero, h: {
  element: number; depth: number; length: bigint; t: bigint; notAfter: bigint; sign: Signer;
}): Promise<Spend> {
  if (h.length < 0n || h.length > BigInt(MAX_HUNT)) throw new RangeError(`a hunt lasts at most ${MAX_HUNT} seconds`);
  checkEntryLife(world, hero, h.t + h.length);
  const terms = { module: world.wilds.pkScript.slice(2), stake: 0n, death: 0n, energy: HUNT_ENERGY, length: h.length, terms: huntTerms(h.element, h.depth) };
  const sig = await h.sign(enterDigest({ ...terms, worldId: world.worldId, serial: hero.serial, seq: hero.state.seq as bigint, notAfter: h.notAfter }));
  return enter(world, hero, { ...terms, t: h.t, notAfter: h.notAfter, sig });
}

export async function readHunter(world: World, c: Coin): Promise<Hunter> {
  const hero = await readHero(world, c);
  const rolls = (await packetsOf(world.manifest.operator, c.txid))[Roll.type] ?? new Uint8Array(0);
  const entry = decode(Roll, rolls.subarray(hero.slot * Roll.size, (hero.slot + 1) * Roll.size));
  if (entry.serial !== hero.serial || entry.stage !== 0n) throw new Error(`${c.txid}:${c.vout}: no entry roll for serial ${hero.serial}`);
  return { ...hero, terms: (entry.data as Uint8Array).slice(1, 33) };
}

/** Settles a hunt: the stock coin leads, the hero obeys, the loot goes to the owner's payout program on a win. */
export function hunt(world: World, stock: Coin, hero: Hunter, signature: Uint8Array, entry?: Derived): Spend {
  const r = resolveHunt(hero, signature);
  const contract = entry?.contract ?? world.wilds;
  const trophy = entry ? stockTrophy(entry) : world.manifest.wilds.trophy;
  const have = held(stock, trophy);
  const left = have - r.reward;
  const kept = stock.assets.filter((a) => a.assetId !== trophy).map((a) => ({
    assetId: a.assetId, inputs: [{ vin: 0, amount: BigInt(a.amount) }], outputs: [{ vout: 0, amount: BigInt(a.amount) }],
  }));
  const trophyOut = [...(left > 0n ? [{ vout: 0, amount: left }] : []), ...(r.won ? [{ vout: 2, amount: r.reward }] : [])];
  return moduleStep(world, { coin: stock, contract, fn: "hunt", args: [BigInt(hero.slot), signature] }, {
    outputs: [
      { script: contract.pkScript, amount: BigInt(stock.value) - (r.won ? CARRIER : 0n) },
      ...(r.won ? [{ script: p2tr(hero.sheet.ownerProgram as Uint8Array), amount: CARRIER }] : []),
    ],
    assets: [...kept, ...(have > 0n ? [{ assetId: trophy, inputs: [{ vin: 0, amount: have }], outputs: trophyOut }] : [])],
  }, [{ hero, clear: true }], [r.outcome]);
}

export async function stockCoins(world: World, entry?: Derived): Promise<Stock[]> {
  const script = entry?.script ?? hex.encode(world.wilds.pkScript);
  const trophy = entry ? stockTrophy(entry) : world.manifest.wilds.trophy;
  const coins = await coinsAt(world.manifest.operator, [script]);
  return coins.filter((c) => !c.isSpent).map((c) => ({ ...c, trophy: held(c, trophy) }));
}

// ponytail: one stock coin settles one hunt at a time, so settlers that pick the same coin at once all but one fail; spread them over coins when hunts settle together.
export function usableStock(world: World, coins: readonly Stock[], hero: Pick<Hero, "state" | "coin">, won: boolean, reward: bigint): Stock | undefined {
  const until = (hero.state.sessionExpiry as bigint) + BigInt(world.manifest.renewWindow);
  const groups = (c: Stock) => new Set([...c.assets, ...hero.coin.assets].map((a) => a.assetId)).size;
  return coins.filter((c) => !c.isUnrolled && !c.isSwept && c.expiresAt !== undefined && BigInt(c.expiresAt) >= until && groups(c) <= MAX_ASSET_GROUPS
    && BigInt(c.value) >= (won ? 2n : 1n) * CARRIER && (!won || c.trophy >= reward))
    .toSorted((a, b) => b.expiresAt! - a.expiresAt!)[0];
}

export const renewStock = (contract: Contract, coin: Coin, sign: Signer): Renewal => ({
  legs: [{ coin, contract, fn: "renew", signer: sign }],
});
