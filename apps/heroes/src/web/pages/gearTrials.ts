import { GEAR, block, equip, fight, type Side } from "../../engine/fight.ts";
import type { HeroSide } from "../fight-link.ts";
import { battle, type Corner, type FightReplay } from "../fight-replay.ts";
import { practiceSeed } from "../odds.ts";

export const TRIAL_COUNT = 256;
export type TrialSetup = { you: HeroSide; rival: HeroSide; side: Side; rounds: number };
export type TrialRow = { wins: number; gained: number[]; lost: number[] };

function corners({ you, rival, side }: TrialSetup, kind: number): [Corner, Corner] {
  const fighter = ({ genome, level }: HeroSide, name: string, item: number): Corner => ({
    genome, level, name, title: `${name}, level ${level}`,
    ...(item && { item }), block: equip(block(genome, level), item),
  });
  const player = fighter(you, "Your hero", kind);
  const opponent = fighter(rival, "Rival", 0);
  return side === 0 ? [player, opponent] : [opponent, player];
}

export function* gearTrials(setup: TrialSetup): Generator<void, TrialRow[]> {
  const pairs = Array.from({ length: GEAR.length + 1 }, (_, kind) => corners(setup, kind));
  const rows: TrialRow[] = pairs.map(() => ({ wins: 0, gained: [], lost: [] }));
  for (let draw = 0; draw < TRIAL_COUNT; draw++) {
    const seed = practiceSeed(draw);
    let bare = false;
    for (const [kind, [a, b]] of pairs.entries()) {
      const won = fight(seed, a.block, b.block, setup.rounds).winner === setup.side;
      const row = rows[kind]!;
      if (won) row.wins++;
      if (kind === 0) bare = won;
      else if (won !== bare) (won ? row.gained : row.lost).push(draw);
    }
    if ((draw + 1) % 4 === 0) yield;
  }
  return rows;
}

export function trialReplay(setup: TrialSetup, draw: number, kind: number): FightReplay {
  if (!Number.isInteger(draw) || draw < 0 || draw >= TRIAL_COUNT) throw new RangeError("Unknown practice draw");
  if (!Number.isInteger(kind) || kind < 0 || kind > GEAR.length) throw new RangeError("Unknown gear kind");
  return battle(practiceSeed(draw), corners(setup, kind), setup.rounds);
}
