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

const threshold = (level: number) => BigInt(level ** 2 * K.LEVEL_DIV);

function progress(xp: bigint) {
  const level = levelOf(xp);
  if (level === K.LEVEL_CAP) return { level, percent: 100, remaining: null };
  const floor = threshold(level), target = threshold(level + 1);
  return { level, percent: 100 * Number(xp - floor) / Number(target - floor), remaining: target - xp };
}

export function huntProgression(genome: Uint8Array, after: bigint, gain: bigint) {
  const before = after < gain ? 0n : after - gain;
  const { level: beforeLevel, percent: beforePercent } = progress(before);
  const { level, percent, remaining } = progress(after);
  const growth = huntGrowth(genome, before, after - before);
  return { beforeLevel, level, beforePercent, percent, remaining, growth, earned: growth?.target === level };
}
