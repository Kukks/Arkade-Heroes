import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { test } from "node:test";
import { functionsOf, importsOf, scripts } from "./sources.ts";

const root = new URL("../../../../../", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, root), "utf8");

test("the script shelf includes all game contracts, libraries and their actual imports", () => {
  const paths = ["kernel", "modules", "lib"].flatMap(dir => {
    const folder = `apps/heroes/contracts/${dir}/`;
    return readdirSync(new URL(folder, root)).filter(name => name.endsWith(".ark")).map(name => folder + name);
  });
  const included = new Set(paths);
  for (const script of scripts) {
    const source = read(script.path);
    assert.match(source, new RegExp(`^(?:contract|library) ${script.name}\\b`, "m"));
    const deps = Array.from(source.matchAll(/^import "([^"]+)"/gm), m =>
      new URL(m[1]!, new URL(script.path, root)).href.slice(root.href.length));
    assert.deepEqual(importsOf(source).map(s => s.path).sort(), deps.sort(), script.id);
    deps.forEach(dep => included.add(dep));
  }
  assert.deepEqual(scripts.map(s => s.path).sort(), [...included].sort());
});

test("function jumps count blank lines and distinguish private helpers from spend paths", () => {
  for (const script of scripts) {
    const source = read(script.path);
    const entries = functionsOf(source);
    assert.ok(entries.some(f => !f.private));
    assert.equal(new Set(entries.map(f => f.name)).size, entries.length);
    const lines = source.split(/\r?\n/);
    for (const fn of entries) {
      assert.ok(lines[fn.line - 1]!.trimStart().startsWith(`${fn.private ? "private " : ""}function ${fn.name}(`));
    }
  }
  const hero = functionsOf(read("apps/heroes/contracts/kernel/hero.ark"));
  assert.ok(hero.some(f => f.name === "hero" && f.private));
  assert.ok(hero.some(f => f.name === "hatch" && !f.private));
  assert.ok(hero.some(f => f.name === "tag" && !f.private));
});
