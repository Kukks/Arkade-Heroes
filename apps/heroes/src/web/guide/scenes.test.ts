import assert from "node:assert/strict";
import { test } from "node:test";
import { chapters, guidePath, guideRoute } from "./journeys.ts";
import { scenesFor } from "./scenes.ts";

test("each function leads back to every guide step that cites it, starting on the current step", () => {
  for (const chapter of chapters) for (const [at, step] of chapter.steps.entries()) {
    for (const ref of step.scripts) {
      const [id, fn] = ref.split(".");
      const { scenes, index, exact } = scenesFor(id!, fn!, chapter.id, at);
      assert.equal(exact, true, ref);
      const scene = scenes[index]!;
      assert.equal(scene.chapter, chapter);
      assert.equal(scene.step, step);
      assert.equal(scene.at, at);
      for (const match of scenes) {
        assert.deepEqual(match.targets, [ref]);
        const path = guidePath(match.chapter.id, match.at, true, ref);
        const route = guideRoute(new URLSearchParams(path.split("?")[1]));
        assert.ok(route.chapter.steps[route.at]!.scripts.includes(ref));
      }
    }
  }
});

test("file and unlisted helper views group references by step without matching other scripts", () => {
  const offer = scenesFor("offer", "", "start", 0);
  assert.equal(offer.exact, false);
  assert.deepEqual(offer.scenes.map(s => s.targets), [["offer.summon", "offer.cancel"], ["offer.summon"]]);
  assert.deepEqual(scenesFor("offer", "unlisted", "start", 0), offer);
  for (const id of ["", "off", "Offer", "hero.act", "unknown"]) {
    assert.deepEqual(scenesFor(id, "", "start", 0), { scenes: [], index: 0, exact: false });
  }
});

test("prefer the current chapter, then the earliest scene, and keep hatch separate from hatchBred", () => {
  const { scenes, index } = scenesFor("hero", "act", "inside", 0);
  assert.equal(scenes[index]!.chapter.id, "inside");
  assert.equal(scenes[index]!.at, 1);
  assert.equal(scenesFor("hero", "act", "breed", 0).index, 0);
  assert.deepEqual(scenesFor("hero", "hatch", "breed", 2).scenes.map(s => s.chapter.id), ["summon"]);
});
