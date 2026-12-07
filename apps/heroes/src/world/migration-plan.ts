import { BASE, LANE_STRIDE } from "./kernel.ts";
import type { Manifest } from "./manifest.ts";

interface MigrationSource {
  readonly manifest: Manifest;
  readonly floor: bigint;
  readonly ceil: bigint;
}

export function migrationLanes(sources: readonly MigrationSource[]): readonly { id: bigint; source?: Manifest }[] {
  if (!sources.length) return [{ id: 0n }];
  if (new Set(sources.map(({ manifest }) => manifest.genesis)).size !== sources.length) {
    throw new Error("A source world was listed twice.");
  }
  const sorted = [...sources].sort((a, b) => a.floor < b.floor ? -1 : a.floor > b.floor ? 1 : 0);
  let lastSerial = BASE - 1n;
  for (const { manifest, floor, ceil } of sorted) {
    if (floor <= lastSerial) throw new Error(`Source ${manifest.genesis} has overlapping serial ranges.`);
    lastSerial = ceil;
  }
  const firstLane = (lastSerial - BASE) / LANE_STRIDE + 1n;
  if (firstLane + BigInt(sources.length) - 1n > (1n << 30n)) {
    throw new Error("The successor would exceed the lane id limit.");
  }
  return sources.map(({ manifest }, i) => ({ id: firstLane + BigInt(i), source: manifest }));
}
