import { EVMNET, roundAt, timeOfRound } from "@arkade/beacon";
import { Mode } from "@arkade/packet-state";
import { hex } from "@scure/base";
import { childGeneration, cooldownOf, kinOf } from "../../engine/breed.ts";
import { Locus, expressed } from "../../engine/genome.ts";
import { breed, dueForRenewal, laneNearFloor, type BreedTerms } from "../../world/actions.ts";
import { CARRIER, LEAD_MIN } from "../../world/kernel.ts";
import { held, type Coin, type Hero } from "../../world/ledger.ts";
import { checkStud, studRefusal, type SignedStud } from "../../world/stud.ts";
import type { World } from "../../world/world.ts";
import { purseOf } from "../panels/purse.ts";
import { plain } from "../plain.ts";
import { sats } from "../state.ts";

/** How a sentence names a hero; the page passes `serialLabel`. */
export type Named = (serial: bigint) => string;

export const ownedBy = (h: Hero, key: Uint8Array) => hex.encode(h.sheet.ownerKey as Uint8Array) === hex.encode(key);

export function breedPreset(query: URLSearchParams, heroes: readonly Hero[], key: Uint8Array) {
  const pick = (field: string) => {
    const ids = query.getAll(field), id = ids[0];
    if (ids.length !== 1 || !id || !/^[1-9]\d*$/.test(id)) return "";
    return heroes.some(h => String(h.serial) === id && h.state.mode !== Mode.EGG && ownedBy(h, key)) ? id : "";
  };
  const preset = pick("hero");
  const sire = preset && query.get("tab") !== "stud" ? pick("sire") : "";
  return { preset, partner: sire === preset ? "" : sire };
}

export interface Pair {
  readonly dam: Hero;
  readonly sire: Hero;
  /** The offer a sire of another owner breeds on. */
  readonly stud?: SignedStud;
}

export interface Preview {
  readonly generation: number;
  readonly kin: boolean;
  readonly fee: bigint;
  readonly studFee: bigint;
  readonly purse: bigint;
  /** The dam's purse once both fees and the egg's own coin are paid; below 0 when it falls short. */
  readonly after: bigint;
  readonly damRest: number;
  readonly sireRest: number;
}

// ponytail: the round is fixed when the sheet opens, so a player reading it for over half a minute opens it again for a later round.
const ROUND_LEAD = 50;
export const CONFIRM_SLACK = 5;

export const when = (unix: number | bigint) => new Date(Number(unix) * 1000).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" });
export const clock = (unix: number | bigint) => new Date(Number(unix) * 1000).toLocaleTimeString("en-GB");
export const hours = (seconds: number) => `${seconds / 3600} h`;
export const restOf = (h: Hero) => cooldownOf(expressed(h.sheet.genome as Uint8Array, Locus.VITALITY), Number(h.sheet.generation));
const pedigree = (h: Hero) => ({ serial: h.serial, sire: h.sheet.sire as bigint, dam: h.sheet.dam as bigint });

export function lineageOf(dam: Hero, sire: Hero) {
  return {
    generation: childGeneration(Number(dam.sheet.generation), Number(sire.sheet.generation)),
    kin: kinOf(pedigree(dam), pedigree(sire)) === 1,
  };
}

export function previewOf(fee: bigint, p: Pair): Preview {
  const studFee = p.stud?.studFee ?? 0n;
  const purse = purseOf(p.dam);
  return {
    ...lineageOf(p.dam, p.sire),
    fee, studFee, purse, after: purse - fee - studFee - CARRIER,
    damRest: restOf(p.dam), sireRest: restOf(p.sire),
  };
}

function studSentence(why: string, serial: bigint, name: Named): string {
  const n = name(serial);
  switch (why) {
    case "the offer expired": return `${n}'s stud offer expired.`;
    case "the sire's epoch moved": return `${n}'s stud offer was withdrawn.`;
    case "the sire has no breeds left": return `${n} has no breeds left.`;
    case "the stud fee is neither 0 nor at least the carrier": return `A stud fee is 0 or at least ${sats(CARRIER)}.`;
    default: return `${n}'s stud offer does not check out.`;
  }
}

/** The board's checks of a posted offer (`checkStud`), in the page's words; null when it holds. */
export function studProblem(world: World, s: SignedStud, sire: Hero, now: bigint, name: Named): string | null {
  try {
    checkStud(world, s, sire, now);
    return null;
  } catch (e) {
    return studSentence(e instanceof Error ? e.message : "", s.serial, name);
  }
}

export function offerRefusal(sire: Hero, studFee: bigint, expiry: bigint, now: bigint, name: Named): string | null {
  const why = studRefusal({ serial: sire.serial, epoch: sire.state.epoch as bigint, studFee, expiry, sig: new Uint8Array(64) }, sire, now);
  return why ? studSentence(why, sire.serial, name) : null;
}

/** Why `p` cannot breed at `now` (unix seconds), said before anything is signed; null when nothing stops it. */
export function breedRefusal(world: World, p: Pair, fee: bigint, now: number, name: Named): string | null {
  for (const h of [p.dam, p.sire]) {
    const n = name(h.serial);
    if (h.state.mode === Mode.EGG) return `${n} has not hatched yet.`;
    if (h.state.mode !== Mode.IDLE) return `${n} is in a session.`;
    if (dueForRenewal(world, h.coin, now)) return `${n} is temporarily unavailable for breeding.`;
    if ((h.state.breedsLeft as bigint) < 1n) return `${n} has no breeds left.`;
    if ((h.state.fertileAt as bigint) > BigInt(now)) return `${n} is resting until ${when(h.state.fertileAt as bigint)}.`;
  }
  const stud = p.stud && studProblem(world, p.stud, p.sire, BigInt(now), name);
  if (stud) return stud;
  const { after } = previewOf(fee, p);
  return after < 0n ? `${name(p.dam.serial)}'s purse is short by ${sats(-after)}.` : null;
}

export function laneRefusal(world: World, lane: Coin, now: number): string | null {
  if (held(lane, world.assets.seq) < 1n) return "The lane has minted its last hero, so it takes no more eggs.";
  return laneNearFloor(lane, now) ? "Breeding is temporarily unavailable. Try again in a few minutes." : null;
}

/** The builder's own refusal, so a rule the page does not know yet still stops the sheet; `breed` never reads the signature. */
export function builderRefusal(world: World, p: Pair, lane: Coin, terms: Omit<BreedTerms, "sig">): string | null {
  try {
    breed(world, p.dam, p.sire, lane, { ...terms, sig: new Uint8Array(64) });
    return null;
  } catch (e) {
    return e instanceof Error && /renew/i.test(e.message) ? "One of the parents is temporarily unavailable for breeding." : `${plain("This pair cannot breed now", e)}.`;
  }
}

/** The round the egg hatches at, and the end of the signature: the lane takes a round only while it is more than LEAD_MIN seconds away. */
export function roundFor(now: number): { round: number; notAfter: bigint } {
  const round = roundAt(now + ROUND_LEAD, EVMNET);
  return { round, notAfter: BigInt(timeOfRound(round, EVMNET) - LEAD_MIN) };
}

export function breedLines(p: Pair, v: Preview, round: number, notAfter: bigint, name: Named): string[] {
  const d = name(p.dam.serial), s = name(p.sire.serial);
  const fees = v.studFee > 0n ? `lane fee ${sats(v.fee)} + stud fee ${sats(v.studFee)} to ${s}'s owner` : `lane fee ${sats(v.fee)}`;
  const rest = v.damRest === v.sireRest ? `both rest for ${hours(v.damRest)} and use one breed`
    : `${d} rests for ${hours(v.damRest)} and ${s} for ${hours(v.sireRest)}, and each uses one breed`;
  return [
    `${d} pays ${fees} from its purse; ${rest}; the egg is yours, hatching at round ${round}.`,
    `The egg's own ${sats(CARRIER)} coin also comes from ${d}'s purse, which goes from ${sats(v.purse)} to ${sats(v.after)}.`,
    `The signature works until ${clock(notAfter)}, for this breeding only.`,
  ];
}

export function studLines(sire: Hero, studFee: bigint, expiry: bigint, name: Named): string[] {
  const s = name(sire.serial), left = sire.state.breedsLeft as bigint;
  return [
    `Anyone may breed with ${s} as often as it is rested and has breeds left, until ${when(expiry)}.`,
    `Each time: you get ${sats(studFee)}; ${s} uses ${left === 1n ? "its last breed" : `one of its ${left} breeds`} and rests for ${hours(restOf(sire))}; the egg is theirs.`,
    "Withdraw all stops it.",
  ];
}
