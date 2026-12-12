import { GEAR, block, equip, type Side } from "../engine/fight.ts";
import { PRACTICE_ROUNDS, fightPath, type FightLink, type HeroSide } from "./fight-link.ts";
import { replay } from "./fight-replay.ts";

export const REMIX_LEVEL = 10;
export const KITS = ["Blade", "Ward", "Boots", "Charm"] as const;
export const KIT_STATS = { atk: "attack", def: "defence", init: "initiative", fortune: "fortune" };
export type Duel = FightLink & { readonly b: HeroSide };
export const isDuel = (link: FightLink): link is Duel => "genome" in link.b;

export function remixKit(side: HeroSide, kind: number) {
  const base = block(side.genome, REMIX_LEVEL);
  const geared = equip(base, kind);
  const { stat } = GEAR[kind - 1]!;
  return { base, geared, stat, gain: geared[stat] - base[stat] };
}

// Keep the original seats and rolls. Only the chosen fighter gets a loan item.
export function remixBout(duel: Duel, side: Side, kind: number) {
  if (!Number.isInteger(kind) || kind < 1 || kind > GEAR.length) throw new RangeError("Unknown practice item");
  const hero = (s: Side) => ({
    genome: (s === 0 ? duel.a : duel.b).genome, level: REMIX_LEVEL, ...(s === side && { item: kind }),
  });
  const bout = replay({ seed: duel.seed, a: hero(0), b: hero(1), rounds: PRACTICE_ROUNDS });
  const last = bout.rounds.at(-1)!.state;
  const health = (s: Side) => 100 * last[s].hp / bout.corners[s].block.hp;
  const margin = Math.round(health(side) - health(side === 0 ? 1 : 0));
  const speed = 10 * (PRACTICE_ROUNDS - bout.rounds.length);
  const score = bout.winner === side ? 100 + margin + speed : 0;
  const code = `${side === 0 ? "a" : "b"}${kind}`;
  return { side, kind, code, bout, score, margin, speed };
}

export type RemixBout = ReturnType<typeof remixBout>;
export const remixHref = (duel: Duel, result?: RemixBout) =>
  `#${fightPath(duel)}&remix=${result?.score ? result.code : "play"}`;

// Challenge links encode a pick, never a trusted score or winner.
export function readRemix(duel: Duel, params: URLSearchParams) {
  const codes = params.getAll("remix");
  const code = codes[0];
  if (codes.length !== 1 || !code) return;
  if (code === "play") return { rival: null };
  if (!/^[ab][1-4]$/.test(code)) return;
  const rival = remixBout(duel, code[0] === "a" ? 0 : 1, Number(code[1]));
  if (rival.score) return { rival };
}
