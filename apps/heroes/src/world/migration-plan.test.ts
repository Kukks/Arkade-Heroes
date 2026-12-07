import assert from "node:assert/strict";
import { test } from "node:test";
import { BASE, LANE_STRIDE, serialOf } from "./kernel.ts";
import type { Manifest } from "./manifest.ts";
import { migrationLanes } from "./migration-plan.ts";

const source = (genesis: string, floor: bigint, ceil: bigint) => ({
  manifest: { genesis } as Manifest,
  floor,
  ceil,
});

test("a genesis without predecessors uses lane zero", () => {
  assert.deepEqual(migrationLanes([]), [{ id: 0n }]);
});

test("every predecessor gets a lane above the last serial any predecessor admits", () => {
  const first = source("11".repeat(32), BASE, BASE + 999n);
  const second = source("22".repeat(32), serialOf(3n, 0n), serialOf(5n, LANE_STRIDE - 1n));
  assert.deepEqual(migrationLanes([second, first]), [
    { id: 6n, source: second.manifest },
    { id: 7n, source: first.manifest },
  ]);
});

test("duplicate predecessors and overlapping inclusive serial ranges are refused", () => {
  const first = source("11".repeat(32), BASE, serialOf(2n, 20n));
  assert.throws(() => migrationLanes([first, first]), /listed twice/);
  const second = source("22".repeat(32), first.ceil, first.ceil + 10n);
  assert.throws(() => migrationLanes([second, first]), /overlapping serial ranges/);
});

test("a successor cannot allocate lanes beyond the audited lane id limit", () => {
  const last = serialOf(1n << 30n, 0n);
  assert.throws(() => migrationLanes([source("33".repeat(32), last, last)]), /lane id limit/);
});
