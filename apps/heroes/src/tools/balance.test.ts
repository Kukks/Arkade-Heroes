import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

test("the seeded balance tool prints every section reproducibly", () => {
  const tool = fileURLToPath(new URL("../../tools/balance.ts", import.meta.url));
  const cwd = fileURLToPath(new URL("../../", import.meta.url));
  const run = () => execFileSync(process.execPath, ["--import", "tsx", tool, "4", "--seed", "balance-test"], { cwd });
  const first = run();
  assert.deepEqual(run(), first);
  const output = first.toString();
  for (const section of [
    "Duels and death matches:", "Hunts:", "random commons", "identical twins", "aptitude:", "tier:", "level:",
    "element ring:", "temper:", "arts:", "wilds:", "capped fights:", "gear:", "matchmaking bands:",
    "rarity and power:", "progression:", "TROPHY:",
  ]) assert.ok(output.includes(section), section);
  assert.match(output, /n=8.*\d+\.\d% \[\d+\.\d–\d+\.\d%\]/);
});
