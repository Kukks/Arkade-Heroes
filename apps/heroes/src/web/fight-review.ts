import type { FightReplay, Line } from "./fight-replay.ts";
import type { Side } from "../engine/fight.ts";

type HP = Line["hp"];

/** One stop per event, including missed turns and burn after a knockout. */
export function fightReview(fight: FightReplay) {
  const max: HP = [fight.corners[0].block.hp, fight.corners[1].block.hp];
  const point = (round: number, line?: Line) => {
    const hp = line?.hp ?? max;
    // Compare the exact fractions, even when the displayed percentages round to a tie.
    const edge = hp[0] * max[1] - hp[1] * max[0];
    const share: HP = [100 * hp[0] / max[0], 100 * hp[1] / max[1]];
    return { round, line, hp, share, edge };
  };
  const moves = [point(0), ...fight.rounds.flatMap(r => r.lines.map(line => point(r.round + 1, line)))];
  const last = moves.length - 1;
  const ko = moves.findIndex(move => move.hp.includes(0));
  if (ko > 0) return { moves, index: ko, label: "Final blow" };
  if (!moves[last]!.edge) return { moves, index: last, label: "Tied at the bell" };

  // An exchange can change the lead several times in one round. Show the last reversal.
  const winner = Math.sign(moves[last]!.edge);
  const behind = moves.findLastIndex(move => Math.sign(move.edge) === -winner);
  if (behind > 0) {
    const index = moves.findIndex((move, i) => i > behind && Math.sign(move.edge) === winner);
    return { moves, index, label: "Lead change" };
  }
  return { moves, index: last, label: "At the bell" };
}

export type FightReview = ReturnType<typeof fightReview>;
export type Moment = FightReview["moves"][number];

/** Place the effect on the fighter it happened to. Show actual HP lost, capped at zero. */
export function moveBadge(line: Line, side: Side, before: HP) {
  const actor = line.who === side;
  if (line.kind === "stunned") return actor ? "Turn lost" : "";
  if (line.kind === "dodge") return actor ? "" : "Dodge";
  if (line.kind === "burn" && !actor) return "";
  if (line.kind !== "burn" && actor) {
    if (line.shield) return "Shield up";
    if (line.heal !== undefined) return line.heal ? `+${line.heal} HP` : "Full HP";
    return "";
  }
  const loss = before[side] - line.hp[side];
  if (!loss) return "1 HP left";
  const effect = line.stun ? " · Stun" : line.burn ? " · Burn" : "";
  return `−${loss} HP${effect}`;
}
