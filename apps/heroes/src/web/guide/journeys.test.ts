import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { chapters, guidePath, guideRoute } from "./journeys.ts";
import { explainTerms, notes } from "./notes.ts";
import { scripts, functionsOf } from "./sources.ts";

test("Pip has a separate explanation for every input and output in reading order", () => {
  assert.deepEqual(Object.keys(notes).sort(), chapters.map(c => c.id).sort());
  for (const chapter of chapters) {
    const captions = notes[chapter.id]!;
    assert.equal(captions.length, chapter.steps.length, chapter.name);
    for (const [at, step] of chapter.steps.entries()) {
      const labels = [...step.inputs, ...step.outputs];
      const answers = captions[at]!;
      assert.equal(answers.length, labels.length, step.title);
      assert.equal(new Set(answers).size, labels.length, step.title);
      for (const [i, answer] of answers.entries()) {
        assert.ok(answer.trim() && answer !== labels[i] && answer.length <= 150, step.title + " / " + labels[i]);
      }
    }
  }
});

test("inline explanations preserve the wording and distinguish asset codes from hero names", () => {
  const text = "Hero.act keeps HERO, HERO_CTRL and the hero’s packet 73. Packet 72 and SHA-256 matter too.";
  const parts = explainTerms(text);
  assert.equal(parts.map(p => p.label).join(""), text);
  const linked = parts.filter(p => p.note);
  assert.deepEqual(linked.map(p => p.label), ["HERO", "HERO_CTRL", "packet 73", "Packet 72", "SHA-256"]);
  assert.equal(new Set(linked.map(p => p.note)).size, linked.length);
});

test("the field guide links every script and every function reference resolves to a declaration", () => {
  const targets = new Set(chapters.flatMap(c => c.steps.flatMap(s => s.scripts)));
  assert.equal(new Set(chapters.map(c => c.id)).size, chapters.length);
  for (const script of scripts) {
    const body = readFileSync(new URL("../../../../../" + script.path, import.meta.url), "utf8");
    const names = functionsOf(body).map(entry => script.id + "." + entry.name);
    assert.ok(names.some(name => targets.has(name)), script.id + " has a story");
    for (const name of names) targets.delete(name);
  }
  assert.deepEqual([...targets], []);
});

test("each guide link retains the step, view and optional script on reload", () => {
  for (const [index, chapter] of chapters.entries()) {
    assert.ok(chapter.steps.length && chapter.caution);
    for (const [at, step] of chapter.steps.entries()) {
      assert.ok(step.inputs.length && step.outputs.length && step.story && step.detail && step.auth);
      for (const technical of [true, false]) for (const script of ["", ...step.scripts]) {
        const path = guidePath(chapter.id, at, technical, script);
        assert.deepEqual(guideRoute(new URLSearchParams(path.split("?")[1])), { index, chapter, at, technical, script });
      }
    }
  }
  const fallback = guideRoute(new URLSearchParams("chapter=unknown&step=99&view=odd"));
  assert.deepEqual([fallback.index, fallback.at, fallback.technical], [0, 0, false]);
});
