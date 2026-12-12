import { K, block, levelOf } from "../../engine/fight.ts";

const stats = [
  ["hp", "HP"], ["atk", "Attack"], ["def", "Defence"], ["mag", "Magic"],
  ["init", "Initiative"], ["grace", "Grace"], ["fortune", "Fortune"],
] as const;

export function huntGrowth(genome: Uint8Array, xp: bigint, gain: bigint) {
  const level = levelOf(xp);
  const entry = levelOf(xp + gain);
  const current = block(genome, level);
  for (let target = Math.max(level + 1, entry); target <= K.LEVEL_CAP; target++) {
    const projected = block(genome, target);
    const gains = stats.flatMap(([stat, label]) => current[stat] < projected[stat]
      ? [{ stat, label, from: current[stat], to: projected[stat] }] : []);
    if (gains.length) return { target, gains };
  }
}
