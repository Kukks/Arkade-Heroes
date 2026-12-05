import { hex } from "@scure/base";
import { Mode } from "@arkade/packet-state";
import { duelRound } from "../engine/duel.ts";
import { dueForRenewal } from "../world/actions.ts";
import type { Hero } from "../world/ledger.ts";
import { huntRound } from "../world/wilds.ts";
import type { Contract, World } from "../world/world.ts";
import { dueAt } from "./game.ts";

export type Module = "hunt" | "duel" | "deathMatch";

// One line per module the page knows, with the beacon round its sessions wait for.
const MODULES: readonly { readonly module: Module; readonly contract: (w: World) => Contract; readonly round: (start: bigint) => number }[] = [
  { module: "hunt", contract: (w) => w.wilds, round: huntRound },
  { module: "duel", contract: (w) => w.duel, round: duelRound },
  { module: "deathMatch", contract: (w) => w.deathMatch, round: duelRound },
];

const entryOf = (world: World, program: Uint8Array) =>
  MODULES.find((m) => hex.encode(m.contract(world).pkScript.subarray(2)) === hex.encode(program));

/** The module a session's program (a hero's `sessionModule`) belongs to. */
export const moduleOf = (world: World, program: Uint8Array): Module | undefined => entryOf(world, program)?.module;

export interface Session { readonly module: Module | undefined; readonly round: number | undefined }

/** The session a hero is in; one whose hero can die reads as a death match whatever its program. */
export function sessionOf(world: World, hero: Hero): Session | undefined {
  if (hero.state.mode !== Mode.SESSION) return undefined;
  const entry = entryOf(world, hero.state.sessionModule as Uint8Array);
  const death = ((hero.state.sessionFlags as bigint) & 1n) === 1n;
  return { module: death ? "deathMatch" : entry?.module, round: entry?.round(hero.state.sessionStart as bigint) };
}

export type Tone = "ok" | "wait" | "info" | "bad";
export interface Next { readonly text: string; readonly tone: Tone }

const when = (unix: number | bigint) => new Date(Number(unix) * 1000).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" });

function roundIn(round: number | undefined, now: number): string {
  if (round === undefined) return "";
  const left = dueAt(round) - now;
  return left > 0 ? `round ${round} in ${left} s` : `round ${round} drawn`;
}

/** The one next thing a roster card says about a hero, read from its records alone; `now` is in unix seconds. */
export function nextAction(world: World, hero: Hero, now: number): Next {
  if (hero.state.mode === Mode.EGG) {
    const left = dueAt(Number(hero.state.modeRound)) - now;
    return { text: left > 0 ? `Hatching in ${left} s` : "Hatching", tone: "wait" };
  }
  const s = sessionOf(world, hero);
  if (s?.module === "deathMatch") return { text: "In a death match", tone: "bad" };
  if (s?.module === "duel") return { text: "In a duel", tone: "wait" };
  if (s?.module === "hunt") return { text: `Hunting ${roundIn(s.round, now)}`, tone: "wait" };
  if (s) return { text: "In a session", tone: "wait" };
  // A renewal comes first: a hero not renewed in time is lost, a resting one only waits.
  if (dueForRenewal(world, hero.coin, now)) return { text: hero.coin.expiresAt === undefined ? "Renewal due" : `Renew by ${when(hero.coin.expiresAt)}`, tone: "wait" };
  if ((hero.state.fertileAt as bigint) > BigInt(now)) return { text: `Resting until ${when(hero.state.fertileAt as bigint)}`, tone: "info" };
  return { text: "Ready", tone: "ok" };
}

const DOING: Readonly<Record<Module, string>> = { hunt: "is hunting", duel: "is in a duel", deathMatch: "is in a death match" };

/** What the session strip says after "Hero #N", or undefined for a hero in no session. */
export function sessionLine(world: World, hero: Hero, now: number): string | undefined {
  const s = sessionOf(world, hero);
  if (!s) return undefined;
  const round = roundIn(s.round, now);
  return `${s.module ? DOING[s.module] : "is in a session"}${round && `, drand ${round}`}`;
}
