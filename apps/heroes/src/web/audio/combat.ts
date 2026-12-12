import { F, K, type Art } from "../../engine/fight.ts";
import type { Line } from "../fight-replay.ts";
import type { Cue } from "./effects.ts";

export function combatCue(line: Line, arts: readonly Art[]): Cue {
  if (line.kind !== "hit") return line.kind;
  if (line.shielded || line.shield) return "shield";
  if (line.stun) return "stun";
  if (line.burn) return "burn";
  if (line.heal) return "drain";
  const art = arts.find(a => a.name === line.art);
  if (art && (art.flags & F.MAG)) return "magic";
  return art && art.power > K.PERCENT ? "power" : "hit";
}
