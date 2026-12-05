import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

test("the seeded lineage tool prints every section reproducibly", () => {
  const tool = fileURLToPath(new URL("../../tools/lineage.ts", import.meta.url));
  const cwd = fileURLToPath(new URL("../../", import.meta.url));
  const run = () => execFileSync(process.execPath, ["--import", "tsx", tool, "8", "2", "--seed", "lineage-test"], { cwd });
  const first = run();
  assert.deepEqual(run(), first);
  const sections = [
    /random mating: n=8/, /selective mating .* n=8/, /carries a rarer hidden/, /breeds.*cooldown.*mutations/,
    /Death match absorb \| n=8/, /rating changed \| absorbBounded/,
    /^gen-0 \|/m, /^random mating, gen-2 \|/m, /^selective mating, gen-2 \|/m,
  ];
  const output = first.toString();
  for (const section of sections) assert.match(output, section);
});
