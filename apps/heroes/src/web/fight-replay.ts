import { sha256 } from "@noble/hashes/sha2.js";
import { concatBytes, utf8ToBytes } from "@noble/hashes/utils.js";
import { GEAR, K, block, equip, fight, initialState, monster, type FightRound, type FightState, type FighterBlock, type Side } from "../engine/fight.ts";
import { ELEMENTS } from "../engine/genome.ts";
import type { FightLink, HeroSide } from "./fight-link.ts";

export interface Corner {
  /** What the log calls this fighter. */
  readonly name: string;
  readonly title: string;
  readonly genome: Uint8Array;
  readonly level: number;
  readonly item?: number;
  readonly block: FighterBlock;
  readonly wild?: { readonly element: number; readonly depth: number; readonly roll: number };
}

export type Kind = "hit" | "crit" | "dodge" | "stunned" | "burn";

/** How long each event holds the stage at normal speed, in ms; a knock-out or a decision follows the last line. */
export const PACE: Readonly<Record<Kind | "ko" | "decision", number>> = {
  ko: 1500, decision: 1400, crit: 1000, hit: 760, burn: 720, stunned: 700, dodge: 640,
};

interface Beat {
  readonly kind: Kind;
  /** The side that acts, or that burns. */
  readonly who: Side;
  readonly art?: string | undefined;
  readonly dmg?: number | undefined;
  readonly heal?: number | undefined;
  readonly shield?: boolean | undefined;
  readonly shielded?: boolean | undefined;
  readonly burn?: boolean | undefined;
  readonly stun?: boolean | undefined;
}

export interface Line extends Beat { readonly text: string; readonly hp: readonly [number, number] }

export interface Round {
  readonly round: number;
  readonly first: Side;
  readonly lines: readonly Line[];
  readonly state: FightState;
  readonly rolls: Uint8Array;
}

export interface FightReplay {
  readonly corners: readonly [Corner, Corner];
  readonly rounds: readonly Round[];
  readonly verdict: string;
  readonly over: boolean;
  readonly winner: Side;
}

const other = (s: Side): Side => (s === 0 ? 1 : 0);
const STAT = { atk: "attack", def: "defence", init: "initiative", fortune: "fortune" } as const;
const itemText = (k: number) => {
  const g = GEAR[k - 1]!;
  return `, with an item of +${g.pct ? `${g.pct}%` : g.flat} ${STAT[g.stat]}`;
};

function corners({ seed, a, b }: FightLink): [Corner, Corner] {
  const hero = (name: string, s: HeroSide): Corner => ({
    ...(s.item && { item: s.item }),
    name, title: `Hero, level ${s.level}${s.item ? itemText(s.item) : ""}`, genome: s.genome, level: s.level, block: equip(block(s.genome, s.level), s.item ?? 0),
  });
  if ("genome" in b) return [hero("Hero A", a), hero("Hero B", b)];
  const m = monster(seed, b.element, b.depth);
  const name = `Wild ${ELEMENTS[b.element]} creature`;
  const roll = sha256(concatBytes(seed, utf8ToBytes("depth")))[0]! % K.DEPTH_SPREAD;
  return [hero("Hero A", a), {
    name, title: `${name}, depth ${b.depth}, level ${m.level}`, genome: m.genome, level: m.level, block: m,
    wild: { element: b.element, depth: b.depth, roll },
  }];
}

/** The round's events in words; `hp` is carried from line to line and ends at the round's hit points. */
function lines(entry: FightRound, names: readonly [string, string], hp: [number, number]): Line[] {
  const out: Line[] = [];
  const say = (text: string, beat: Beat) => out.push({ text, hp: [hp[0], hp[1]], ...beat });
  for (const e of entry.events) {
    const me = names[e.who], foe = other(e.who);
    if (e.stunned) {
      say(`${me} is stunned and loses this turn.`, { kind: "stunned", who: e.who });
      continue;
    }
    if (e.dodged) {
      say(`${me} uses ${e.art}, and ${names[foe]} dodges.`, { kind: "dodge", who: e.who, art: e.art });
      continue;
    }
    hp[foe] = Math.max(0, hp[foe] - e.dmg!);
    const words = [`${me} uses ${e.art}${e.crit ? ", a critical hit" : ""}: ${e.dmg} damage${e.shielded ? ", halved by the shield" : ""}.`];
    words.push(hp[foe] ? `${names[foe]} has ${hp[foe]} left.` : `${names[foe]} is knocked out.`);
    if (e.heal !== undefined) {
      hp[e.who] += e.heal;
      words.push(e.heal ? `${me} heals ${e.heal}, to ${hp[e.who]}.` : `${me} is at full health and heals nothing.`);
    }
    if (e.shield) words.push(`${me} raises a shield.`);
    if (e.burn) words.push(`${names[foe]} is set burning for ${K.BURN_ROUNDS} rounds.`);
    if (e.stun) words.push(`${names[foe]} is stunned and will lose its next turn.`);
    say(words.join(" "), {
      kind: e.crit ? "crit" : "hit", who: e.who, art: e.art, dmg: e.dmg, heal: e.heal, shield: e.shield, shielded: e.shielded,
      burn: e.burn, stun: e.stun,
    });
  }
  for (const side of [0, 1] as const) {
    const lost = entry.burned[side];
    if (lost === null) continue;
    hp[side] -= lost;
    say(lost ? `${names[side]} burns for ${lost} and has ${hp[side]} left.` : `${names[side]} burns, but burning never takes the last hit point.`,
      { kind: "burn", who: side, dmg: lost });
  }
  return out;
}

export function verdict(
  names: readonly [string, string], max: readonly [number, number],
  r: Pick<ReturnType<typeof fight>, "state" | "rounds" | "over" | "winner">,
): string {
  const winner = names[r.winner];
  if (r.over) return `${names[other(r.winner)]} is knocked out in round ${r.rounds}. ${winner} wins.`;
  const [ha, hb] = [r.state[0].hp, r.state[1].hp];
  const share = (hp: number, of: number) => `${hp} of ${of} hit points (${((100 * hp) / of).toFixed(1)}%)`;
  return `At the bell after ${r.rounds} round${r.rounds === 1 ? "" : "s"}, ${names[0]} keeps ${share(ha, max[0])} and ${names[1]} keeps ${share(hb, max[1])}. `
    + (ha * max[1] === hb * max[0] ? `The shares are equal, and a tie goes to side A: ${winner} wins.` : `${winner} has the larger share and wins.`);
}

export function replay(link: FightLink): FightReplay {
  return battle(link.seed, corners(link), link.rounds);
}

export function battle(seed: Uint8Array, cs: [Corner, Corner], roundsLimit: number): FightReplay {
  const [a, b] = [cs[0].block, cs[1].block];
  const names = [cs[0].name, cs[1].name] as const;
  const result = fight(seed, a, b, roundsLimit);
  const hp: [number, number] = [a.hp, b.hp];
  let state = initialState(a, b);
  const rounds = result.log.map((entry): Round => {
    // The log has no burn, shield or stun counters; the engine run one round on from the last state has them.
    state = fight(seed, a, b, 1, state, entry.round).state;
    return { round: entry.round, first: entry.events[0]!.who, lines: lines(entry, names, hp), state, rolls: entry.rolls };
  });
  return { corners: cs, rounds, verdict: verdict(names, [a.hp, b.hp], result), over: result.over, winner: result.winner };
}

/** "You won" or "You lost" when the viewer's wallet holds exactly one side; otherwise the winner's name. */
export function outcome(r: FightReplay, mine: readonly [boolean, boolean]) {
  if (mine[0] === mine[1]) return { you: null, headline: `${r.corners[r.winner].name} wins`, line: r.verdict };
  const you = mine[r.winner] ? "won" : "lost";
  return { you, headline: `You ${you}`, line: `You ${you}. ${r.verdict}` };
}
