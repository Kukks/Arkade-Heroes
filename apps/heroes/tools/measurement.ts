import { sha256 } from "@noble/hashes/sha2.js";
import { utf8ToBytes } from "@noble/hashes/utils.js";

export function parseMeasurementArgs(argv: readonly string[], defaults: readonly [number, number], minimumSecond = 1) {
  let seed: string | undefined;
  const positions: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--seed" || arg.startsWith("--seed=")) {
      if (seed !== undefined) throw new RangeError("--seed may be given once");
      seed = arg === "--seed" ? argv[++i] : arg.slice("--seed=".length);
      if (!seed || seed.startsWith("--")) throw new RangeError("--seed needs a value");
    } else {
      if (!/^\d+$/.test(arg)) throw new RangeError("expected a whole number or --seed, got " + arg);
      positions.push(arg);
    }
  }
  if (positions.length > 2) throw new RangeError("expected at most two positional arguments");
  const size = Number(positions[0] ?? defaults[0]);
  const second = Number(positions[1] ?? defaults[1]);
  if (!Number.isSafeInteger(size) || size < 1 || !Number.isSafeInteger(second) || second < minimumSecond) {
    throw new RangeError("sample size must be positive and the second number at least " + minimumSecond);
  }
  return { size, second, seed: seed ?? "sim", hasSecond: positions.length === 2 };
}

export function seededBytes(seed: string): () => Uint8Array {
  const input = new Uint8Array(40);
  input.set(sha256(utf8ToBytes(seed)));
  const view = new DataView(input.buffer);
  let counter = 0n;
  return () => {
    view.setBigUint64(32, counter++, true);
    return sha256(input);
  };
}

const z95 = 1.959963984540054;

export function wilson(count: number, total: number): readonly [number, number] {
  if (total === 0) return [0, 1];
  const p = count / total;
  const z = z95 ** 2;
  const mid = (p + z / (2 * total)) / (1 + z / total);
  const radius = z95 * Math.sqrt(p * (1 - p) / total + z / (4 * total ** 2)) / (1 + z / total);
  return [count === 0 ? 0 : Math.max(0, mid - radius), count === total ? 1 : Math.min(1, mid + radius)];
}

export function rate(count: number, total: number): string {
  if (total === 0) return "n/a";
  const [low, high] = wilson(count, total);
  const pct = (p: number) => (100 * p).toFixed(1);
  return pct(count / total) + "% [" + pct(low) + "–" + pct(high) + "%]";
}

export function meanInterval(sum: number, squaredSum: number, total: number): string {
  if (total === 0) return "n/a";
  const mean = sum / total;
  if (total === 1) return mean.toFixed(2) + " [n/a]";
  const variance = Math.max(0, (squaredSum - sum * mean) / (total - 1));
  const radius = z95 * Math.sqrt(variance / total);
  return mean.toFixed(2) + " [" + (mean - radius).toFixed(2) + "–" + (mean + radius).toFixed(2) + "]";
}
