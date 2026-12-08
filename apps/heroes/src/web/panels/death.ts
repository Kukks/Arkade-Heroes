import { hex } from "@scure/base";
import { Mode, Roll, encode } from "@arkade/packet-state";
import { ABSORB_CHANCE } from "../../engine/death-match.ts";
import { duelRound } from "../../engine/duel.ts";
import { LOCI, hidden } from "../../engine/genome.ts";
import { RenewFirst, type Spend } from "../../world/actions.ts";
import { BAG_KINDS, acceptDeathMatch, engageDeathMatch, loserOf, nextStep, orderDeathMatch } from "../../world/death-match.ts";
import type { DuelOrder, Pair } from "../../world/duel.ts";
import { fateOf, historyOf, itemIn, type Fighter, type Fought, type Outing } from "../../world/graves.ts";
import { CARRIER, entered, type SessionTerms } from "../../world/kernel.ts";
import { packetsOf, virtualTx, type Hero } from "../../world/ledger.ts";
import { orderRules, type OrderEntry } from "../../world/orders.ts";
import type { Signer } from "../../world/tx.ts";
import { moduleAt, type World } from "../../world/world.ts";
import { ITEM_GONE, liveOf, rangeOf, rangeText, ratingOf, when, type Engagement, type Live } from "../duels.ts";
import type { Game } from "../game.ts";
import { renewalRefusal } from "../pages/renewal.ts";
import { plain } from "../plain.ts";
import { sats } from "../state.ts";
import { anyClaimed, purseOf } from "./purse.ts";

export const DEATH_ABSORB = `each expressed trait of the loser that outranks the winner's carried trait at its locus has a ${(ABSORB_CHANCE * 100) / 256}% chance to become the winner's carried trait`;

const sign64: Signer = async () => new Uint8Array(64);
const said = (e: unknown) => (e instanceof Error ? e.message : String(e));
const store = () => globalThis.localStorage as Storage | undefined;
const same = (a: Uint8Array, b: Uint8Array) => hex.encode(a) === hex.encode(b);
const kindsIn = (world: World, h: Hero) => h.coin.assets.filter((a) => a.assetId !== world.assets.hero).length;

export const tooManyKinds = (kinds: number) =>
  `This hero's bag holds ${kinds} kinds besides HERO, and a death match takes a hero with at most ${BAG_KINDS}. Unstash ${kinds - BAG_KINDS === 1 ? "one kind" : `${kinds - BAG_KINDS} kinds`} first.`;

/** The kernel's entry check for `h`, or the sentence its error becomes. */
function entryCheck(h: Hero, terms: SessionTerms, t: bigint): string | undefined {
  try {
    entered(h.state, { ...terms, t, value: BigInt(h.coin.value), seq: 0n, sessionNonce: 0n, sessionId: new Uint8Array(12), partner: 0n });
    return undefined;
  } catch (e) {
    const m = said(e);
    if (m === "hero idle") return "This hero is in another session. It can enter a death match once that ends.";
    if (m === "purse holds the stake") return `This hero's purse holds ${sats(purseOf(h))}, less than the ${sats(terms.stake)} stake. Deposit into its purse first.`;
    return plain("This hero cannot enter this death match", e);
  }
}

/** Why `hero` cannot post these death-match terms now, from the world layer's own checks and errors; undefined when nothing stops it. */
export async function deathPostRefusal(world: World, entry: OrderEntry, hero: Hero, o: { stake: bigint; length: number; low: number; high: number; expiry: bigint; item?: number }, now: bigint): Promise<string | undefined> {
  try {
    return entryCheck(hero, (await orderDeathMatch(world, entry, hero, o, sign64)).terms, now);
  } catch (e) {
    const m = said(e);
    if (/holds no item of kind/.test(m)) return ITEM_GONE;
    if (/bag kinds/.test(m)) return tooManyKinds(kindsIn(world, hero));
    if (/a stake is/.test(m)) return `A stake is 0, or at least ${sats(CARRIER)}.`;
    if (/a death match lasts/.test(m)) {
      const { minLength, maxLength } = orderRules(entry);
      return `A death match lasts ${minLength / 3_600} to ${maxLength / 3_600} hours.`;
    }
    if (/well-formed/.test(m)) return "The lowest rating is above the highest.";
    return renewalRefusal(world, e, hero, Number(now)) ?? plain("This death match cannot be posted", e);
  }
}

/** Why `acceptor` cannot start death match `order` now, from the world layer's own checks and errors; undefined when nothing stops it. */
export async function deathEntryRefusal(world: World, entry: OrderEntry, order: DuelOrder, orderer: Hero, acceptor: Hero, now: bigint): Promise<string | undefined> {
  const own = entryCheck(acceptor, order.terms, now);
  if (own) return own;
  try {
    engageDeathMatch(world, orderer, acceptor, order, await acceptDeathMatch(world, entry, order, orderer, acceptor, now + 60n, sign64, now), now - 2n);
    return undefined;
  } catch (e) {
    const m = said(e);
    if (e instanceof RenewFirst) return renewalRefusal(world, e, acceptor, Number(now)) ?? "The challenger's hero is temporarily unavailable. Try another challenge.";
    if (m.startsWith(`${entry.id}: hero ${acceptor.serial} holds more than`)) return tooManyKinds(kindsIn(world, acceptor));
    if (/bag kinds/.test(m)) return "The challenger's bag holds more kinds than a death match takes.";
    if (/outside the challenger/.test(m)) return `This hero rates ${ratingOf(acceptor)}, outside the rating range ${rangeText(rangeOf(order.terms.terms))}.`;
    if (m === "distinct heroes") return "A hero cannot fight itself.";
    if (m === "purse holds the stake") return "The challenger's purse no longer holds its stake.";
    return plain("This hero cannot accept this death match", e);
  }
}

export interface Danger { readonly n: string; readonly value: bigint; readonly stake: bigint; readonly endsBy: bigint; readonly served: boolean }
const share = (chance: number) => `${+((chance * 100) / 256).toFixed(2)}%`;

/** The danger sheet's six lines for hero `n` of coin value `value`; `chance` is out of the 256 values of an absorb draw. */
export function dangerLines({ n, value, stake, endsBy, served }: Danger, chance = ABSORB_CHANCE): string[] {
  return [
    `Most you can lose: ${n}, burned for good${stake > 0n ? `, plus stake ${sats(stake)}` : ""}. You get back ${sats(value - stake)} and its bag.`,
    `${n} CAN DIE.`,
    "Energy: none.",
    `Ends by ${when(endsBy)}.`,
    `If ${n} wins: ${stake > 0n ? `+${sats(stake)}, and ` : ""}each expressed trait of the loser that outranks ${n}'s carried trait at its locus has a ${share(chance)} chance to become ${n}'s carried trait.`,
    `There is no concession. Your page finishes the match whether ${n} is winning or losing${served ? ", and so does the server" : ""}.`,
  ];
}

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

const seenKey = (serial: bigint) => `heroes.deathMatch.${serial}`;
/** Notes that this browser saw `serial` in a death match, so an idle page can look for how it ended. */
export const rememberDeathMatch = (serial: bigint) => store()?.setItem(seenKey(serial), "1");

/** Submits a signed engagement while the acceptor's panel follows it: started, refused with nothing spent, or failed. */
export async function engageInBackground(game: Game, s: Spend, orderer: Hero, acceptor: Hero): Promise<void> {
  setEngagement(acceptor.serial, { state: "engaging" });
  rememberDeathMatch(acceptor.serial);
  try {
    await game.submit(s);
  } catch (e) {
    if (!(await anyClaimed(game.world, [acceptor.coin]))) {
      return setEngagement(acceptor.serial, await anyClaimed(game.world, [orderer.coin], 0) ? { state: "refused" } : { state: "failed", text: plain("The death match did not start", e) });
    }
  }
  await game.refresh();
  setEngagement(acceptor.serial, undefined);
}

export type DeathLive = Live | { readonly kind: "burying"; readonly loser: 0 | 1 };

/** Where a death match stands for a pair in slot order, read from its records and the items its heroes hold; `now` is in unix seconds. */
export function deathLive(world: World, pair: Pair, now: number): DeathLive {
  const live = liveOf(world, pair, [pair[0].roll!, pair[1].roll!], now);
  if (live.kind !== "running") return live;
  const raw = [encode(Roll, pair[0].roll!), encode(Roll, pair[1].roll!)] as const;
  return nextStep(pair, raw).fn === "bury" ? { kind: "burying", loser: loserOf(pair, raw) } : live;
}

export interface Took { readonly locus: number; readonly before: number; readonly after: number }
/** The loci whose carried trait differs between two genomes of one hero: what it absorbed. */
export const tookOf = (before: Uint8Array, after: Uint8Array): Took[] =>
  Array.from({ length: LOCI }, (_, locus) => ({ locus, before: hidden(before, locus), after: hidden(after, locus) })).filter((t) => t.before !== t.after);

export type After =
  | { readonly kind: "buried"; readonly dead: bigint; readonly stake: bigint; readonly fight: Fought }
  | { readonly kind: "forfeited"; readonly against: bigint; readonly stake: bigint; readonly won: boolean | undefined }
  | { readonly kind: "freed" }
  | { readonly kind: "none" };
export interface Burial { readonly took: readonly Took[]; readonly round: number; readonly sessionId: Uint8Array; readonly deadSide: 0 | 1; readonly items: readonly [number, number] }
export type Ended = Exclude<After, { kind: "buried" }> | (Extract<After, { kind: "buried" }> & Burial);

/** What the panel says of the step that made coin `txid`, from the hero's newest outing; anything but a death match's end is none. */
export function afterOf(outing: Outing | undefined, txid: string): After {
  if (!outing || outing.txid !== txid) return { kind: "none" };
  if (outing.kind === "freed") return outing.session === "deathMatch" ? { kind: "freed" } : { kind: "none" };
  if (outing.kind !== "deathMatch") return { kind: "none" };
  if (outing.how === "forfeit") return { kind: "forfeited", against: outing.against, stake: outing.stake, won: outing.won };
  return outing.fight ? { kind: "buried", dead: outing.against, stake: outing.stake, fight: outing.fight } : { kind: "none" };
}

/** How `hero`'s last death match ended, if its coin came from one; reads only for a coin a death-match step made or a hero seen in one. */
export async function endedOf(world: World, hero: Hero): Promise<Ended> {
  if (hero.state.mode !== Mode.IDLE) return { kind: "none" };
  const script = hero.coin.vout !== 0 ? (await virtualTx(world.manifest.operator, hero.coin.txid)).getOutput(0).script : undefined;
  const entry = script && moduleAt(world, script.subarray(2));
  const moved = script && entry?.contract && entry.kind === "deathMatch" && same(script, entry.contract.pkScript);
  if (!moved && !store()?.getItem(seenKey(hero.serial))) return { kind: "none" };
  const after = afterOf((await historyOf(world, hero.serial, 1)).outings[0], hero.coin.txid);
  if (after.kind === "none") store()?.removeItem(seenKey(hero.serial));
  if (after.kind !== "buried") return after;
  const fate = await fateOf(world, after.dead);
  const b = after.fight.b;
  if (fate?.kind !== "buried" || fate.by !== hero.serial || fate.txid !== hero.coin.txid || !("genome" in b)) {
    throw new Error(`the ledger does not show hero ${after.dead} buried by the step that made hero ${hero.serial}'s coin`);
  }
  const deadSide = same(after.fight.a.genome, fate.last.sheet.genome as Uint8Array) ? 0 : 1;
  const rolls = (await packetsOf(world.manifest.operator, fate.last.coin.txid))[Roll.type] ?? new Uint8Array(0);
  const records = [0, 1].map((slot) => rolls.subarray(slot * Roll.size, (slot + 1) * Roll.size));
  const item = (side: Fighter, role: number) => itemIn(side, records.find((r) => r[9] === role) ?? new Uint8Array(0));
  return {
    ...after, took: tookOf(deadSide === 0 ? b.genome : after.fight.a.genome, hero.sheet.genome as Uint8Array),
    round: duelRound(fate.last.state.sessionStart as bigint), sessionId: fate.last.state.sessionId as Uint8Array, deadSide,
    items: [item(after.fight.a, 0), item(b, 1)],
  };
}
