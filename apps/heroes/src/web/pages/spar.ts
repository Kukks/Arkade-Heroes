import { block, equip, fight, levelOf } from "../../engine/fight.ts";
import type { Hero } from "../../world/ledger.ts";
import { PRACTICE_ROUNDS, type HeroSide } from "../fight-link.ts";
import { winChance } from "../odds.ts";

export type SparKit = readonly [number, number];
export const SPAR_SAMPLE = 256;

export function sparKit(code?: string | null): SparKit {
  return code && /^[0-4]{2}$/.test(code) ? [Number(code[0]), Number(code[1])] : [0, 0];
}

export function matchupPath(first: bigint, second: bigint, even: boolean, kit: SparKit): string {
  const gear = kit[0] || kit[1] ? `&gear=${kit.join("")}` : "";
  return `/compare/${first}?with=${second}${even ? "&level=10" : ""}${gear}`;
}

export function sparSide(hero: Pick<Hero, "sheet" | "state">, level: number | undefined, item: number): HeroSide {
  return {
    genome: hero.sheet.genome as Uint8Array,
    level: level ?? levelOf(hero.state.xp as bigint),
    ...(item ? { item } : {}),
  };
}

export function sparStats(side: HeroSide) {
  return equip(block(side.genome, side.level), side.item ?? 0);
}

export function sparWins(a: HeroSide, b: HeroSide): number {
  const left = sparStats(a), right = sparStats(b);
  return SPAR_SAMPLE * winChance(seed => fight(seed, left, right, PRACTICE_ROUNDS).winner === 0, SPAR_SAMPLE);
}
