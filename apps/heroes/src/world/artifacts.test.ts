import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";

// A spend reveals the hash of every other function on the tweaked key, and the SDK accepts at most 16.
const MAX_TWEAKED = 17;

interface Artifact {
  readonly contractName: string;
  readonly functions: readonly { readonly leaves: readonly { readonly asm: readonly string[] }[] }[];
}

test("no contract has more covenant functions on the operator's tweaked key than one spend may reveal", () => {
  const dir = new URL("../../contracts/artifacts/", import.meta.url);
  const arts = readdirSync(dir).filter((f) => f.endsWith(".json"))
    .map((f) => JSON.parse(readFileSync(new URL(f, dir), "utf8")) as Artifact);
  assert.ok(arts.some((a) => a.contractName === "Hero"), "the artifacts include Hero");
  const counts = arts.map((a) => [a.contractName, new Set(a.functions.flatMap((f) => f.leaves.flatMap((l) => l.asm))
    .filter((token) => token.startsWith("<OPERATOR_KEY:"))).size] as const);
  assert.deepEqual(counts.filter(([, n]) => n > MAX_TWEAKED).map(([name, n]) => `${name} has ${n}`), []);
});
