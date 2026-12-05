import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";

// A spend reveals the hash of every other function on the tweaked key, and the SDK accepts at most 16.
const MAX_TWEAKED = 17;

interface Artifact {
  readonly contractName: string;
  readonly functions: readonly { readonly leaves: readonly { readonly asm: readonly string[] }[] }[];
}

interface Field {
  readonly name: string;
  readonly type: string;
}

interface HeroArtifact {
  readonly constructorInputs: readonly Field[];
  readonly structs: readonly (Field & { readonly fields: readonly Field[] })[];
  readonly functions: readonly (Artifact["functions"][number] & {
    readonly name: string;
    readonly arkade?: { readonly asm: readonly string[] };
  })[];
}

test("Hero constructor fields and assembly integers fit the executor artifact format", () => {
  const path = new URL("../../contracts/artifacts/hero.json", import.meta.url);
  const hero = JSON.parse(readFileSync(path, "utf8")) as HeroArtifact;
  const types = new Set(["pubkey", "signature", "bytes", "bytes20", "bytes32", "asset", "int", "bool",
    "AssetId", "Outpoint", "ECPoint", "ScriptPubKey", ...hero.structs.map(({ name }) => name)]);
  const fields = [...hero.constructorInputs, ...hero.structs.flatMap(({ fields }) => fields)];
  assert.deepEqual(fields.filter(({ type }) => !types.has(type)), []);
  const max = BigInt(Number.MAX_SAFE_INTEGER);
  for (const f of hero.functions) {
    const tokens = [...(f.arkade?.asm ?? []), ...f.leaves.flatMap(({ asm }) => asm)];
    for (const token of tokens.filter((s) => /^[+-]?\d+$/.test(s))) {
      assert.ok(BigInt(token) >= -max && BigInt(token) <= max, `Hero.${f.name}: ${token} exceeds the assembly integer range`);
    }
  }
});

test("no contract has more covenant functions on the operator's tweaked key than one spend may reveal", () => {
  const dir = new URL("../../contracts/artifacts/", import.meta.url);
  const arts = readdirSync(dir).filter((f) => f.endsWith(".json"))
    .map((f) => JSON.parse(readFileSync(new URL(f, dir), "utf8")) as Artifact);
  assert.ok(arts.some((a) => a.contractName === "Hero"), "the artifacts include Hero");
  const counts = arts.map((a) => [a.contractName, new Set(a.functions.flatMap((f) => f.leaves.flatMap((l) => l.asm))
    .filter((token) => token.startsWith("<OPERATOR_KEY:"))).size] as const);
  assert.deepEqual(counts.filter(([, n]) => n > MAX_TWEAKED).map(([name, n]) => `${name} has ${n}`), []);
});
