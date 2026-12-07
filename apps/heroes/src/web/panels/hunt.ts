import { hex } from "@scure/base";
import { BEACON, verifyBeacon } from "../../beacon.ts";
import { Mode, type RecordData } from "@arkade/packet-state";
import { block, fight, levelOf, monster } from "../../engine/fight.ts";
import { ENERGY_RATE, XP_PER_ENERGY, energyAt } from "../../world/kernel.ts";
import { coinAt, readHero, unitsAt, virtualTx, type Hero } from "../../world/ledger.ts";
import { HUNT_ENERGY, HUNT_ROUNDS, MAX_HUNT, enterHunt, huntRound, resolveHunt, usableStock, type Hunter, type Stock } from "../../world/wilds.ts";
import type { World } from "../../world/world.ts";
import type { FightLink } from "../fight-link.ts";
import { message } from "../game.ts";
import { sessionOf } from "../modules.ts";
import { winChance } from "../odds.ts";
import { plain } from "../plain.ts";

export const LENGTH = BigInt(MAX_HUNT);
export const VALID_FOR = 120n;
export const BUSY = "This hero is in a session. It can hunt once the session ends.";
export const NO_LOOT = "The Wilds cannot pay loot right now.";
export const lootOf = (depth: number) => 3n + BigInt(depth);
export const nonceOf = (h: Pick<Hero, "state">) => h.state.sessionNonce as bigint;

export interface Plan { readonly element: number; readonly depth: number; readonly t: bigint; readonly notAfter: bigint }

const signsNothing = async () => new Uint8Array(64);

/** Why this hunt cannot start, or null; the hero's own rules are the world layer's, run with a signer that signs nothing. */
export async function refusal(world: World, hero: Hero, plan: Plan, stock: readonly Stock[]): Promise<string | null> {
  try {
    await enterHunt(world, hero, { ...plan, length: LENGTH, sign: signsNothing });
  } catch (e) {
    const m = message(e);
    if (m === "hero idle") return hero.state.mode === Mode.EGG ? "This hero has not hatched yet." : BUSY;
    if (m === "enough energy") {
      return `This hero has ${energyAt(hero.state, plan.t)} energy, and a hunt takes ${HUNT_ENERGY}. It gets 1 back every ${ENERGY_RATE / 60n} minutes.`;
    }
    if (/renew/i.test(m)) return "Renew this hero first: its coin runs out too soon for a hunt.";
    throw e;
  }
  const ending = { coin: hero.coin, state: { ...hero.state, sessionExpiry: plan.notAfter + LENGTH } };
  return usableStock(world, stock, ending, true, lootOf(plan.depth)) ? null : NO_LOOT;
}

/** The share of 256 local fights this hero wins at the level the hunt's own XP gives it. */
export function huntOdds(hero: Pick<Hero, "sheet" | "state">, element: number, depth: number): number {
  const fighter = block(hero.sheet.genome as Uint8Array, levelOf((hero.state.xp as bigint) + HUNT_ENERGY * XP_PER_ENERGY));
  return winChance((seed) => fight(seed, fighter, monster(seed, element, depth), HUNT_ROUNDS).winner === 0);
}

export interface Tracked { readonly hunter: Hunter; readonly version: string; readonly round: number; readonly element: number; readonly depth: number }

export function huntOf(world: World, hero: Hero): Tracked | undefined {
  const session = sessionOf(world, hero);
  if (session?.module !== "hunt" || hero.roll?.stage !== 0n) return undefined;
  const terms = (hero.roll.data as Uint8Array).slice(1, 33);
  return { hunter: { ...hero, terms }, version: session.entry.id, round: session.round, element: terms[0]!, depth: terms[1]! };
}

export interface Outcome { readonly won: boolean; readonly round: number; readonly seed: Uint8Array; readonly reward: bigint; readonly data: Uint8Array }

export function outcomeOf(roll: RecordData | undefined): Outcome | undefined {
  if (roll?.stage !== 1n) return undefined;
  const d = roll.data as Uint8Array;
  const round = Number(new DataView(d.buffer, d.byteOffset, d.length).getBigUint64(1, true));
  return { won: d[0] === 1, round, seed: d.slice(9, 41), reward: BigInt(d[53]!), data: d };
}

export type Entry = { readonly kind: "signing" | "sent" } | { readonly kind: "refused"; readonly reason: string };

export type Hunt =
  | { readonly kind: "running"; readonly hunt: Tracked }
  | { readonly kind: "reading"; readonly hunt: Tracked }
  | HuntEnding;

type HuntEnding = { readonly kind: "settled"; readonly hunt: Tracked; readonly outcome: Outcome }
  | { readonly kind: "freed"; readonly hunt: Tracked };

/** The hunt each hero was last seen in, kept while the player moves between pages. */
export const followed = new Map<bigint, Hunt>();

/** The hunt to show for `hero` after `prev`: a newer session starts over, an ended one stays as it ended, and an older read changes nothing. */
export function follow(world: World, prev: Hunt | undefined, hero: Hero): Hunt | undefined {
  const mine = prev?.hunt.hunter.serial === hero.serial ? prev : undefined;
  const live = huntOf(world, hero);
  if (hero.state.mode === Mode.SESSION && !live) return undefined;
  if (live && (!mine || nonceOf(live.hunter) > nonceOf(mine.hunt.hunter))) return { kind: "running", hunt: live };
  if ((mine?.kind !== "running" && mine?.kind !== "reading") || hero.state.mode !== Mode.IDLE || nonceOf(hero) !== nonceOf(mine.hunt.hunter)) return mine;
  const outcome = outcomeOf(hero.roll);
  if (outcome?.round === mine.hunt.round) return { kind: "settled", hunt: mine.hunt, outcome };
  return mine.kind === "reading" ? mine : { kind: "reading", hunt: mine.hunt };
}

export async function readHuntEnding(world: World, hunt: Tracked): Promise<HuntEnding | undefined> {
  const { coin, serial } = hunt.hunter;
  const url = world.manifest.operator;
  const spent = await coinAt(url, coin.txid, coin.vout);
  if (!spent?.isSpent || !spent.arkTxId) return undefined;
  const tx = await virtualTx(url, spent.arkTxId);
  const vout = Array.from({ length: tx.outputsLength }, (_, i) => i)
    .find((i) => unitsAt(tx, world.assets.hero, i) === serial);
  if (vout === undefined) return undefined;
  const output = await coinAt(url, spent.arkTxId, vout);
  if (!output || output.script !== coin.script) return undefined;
  const hero = await readHero(world, output);
  if (hero.serial !== serial || hero.state.mode !== Mode.IDLE || nonceOf(hero) !== nonceOf(hunt.hunter)) return undefined;
  const outcome = outcomeOf(hero.roll);
  if (vout === 1 && outcome?.round === hunt.round) return { kind: "settled", hunt, outcome };
  if (vout === 0 && !hero.roll) return { kind: "freed", hunt };
  return undefined;
}

/** A submit that threw: sent when the ledger shows the hero's coin taken anyway, else refused. */
export const afterSubmit = (claimed: boolean, e: unknown): Entry =>
  claimed ? { kind: "sent" } : { kind: "refused", reason: plain("The hunt did not start", e) };

export const fightOf = (t: Tracked, seed: Uint8Array): FightLink => ({
  seed, a: { genome: t.hunter.sheet.genome as Uint8Array, level: levelOf(t.hunter.state.xp as bigint) },
  b: { element: t.element, depth: t.depth }, rounds: HUNT_ROUNDS,
});

export interface Check { readonly label: string; readonly value: string; readonly ok: boolean | null }

export function proofOf(t: Tracked, outcome: Outcome, sig: Uint8Array): Check[] {
  const r = resolveHunt(t.hunter, sig);
  const ledger = hex.encode(outcome.data);
  return [
    { label: `Signature of drand round ${t.round}`, value: hex.encode(sig), ok: null },
    { label: "Checks against the drand public key", value: BEACON.publicKey, ok: verifyBeacon(BEACON.publicKey, BigInt(t.round), sig) },
    { label: "Seed from the signature and the session id", value: hex.encode(r.seed), ok: null },
    { label: "The fight from the seed", value: r.won ? `won, ${r.reward} TROPHY` : "lost", ok: null },
    { label: "Equals the outcome on the ledger", value: ledger, ok: hex.encode(r.outcome.data as Uint8Array) === ledger },
  ];
}
