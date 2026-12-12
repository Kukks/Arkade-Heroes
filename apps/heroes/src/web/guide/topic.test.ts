import assert from "node:assert/strict";
import { test } from "node:test";
import { guidePath, guideRoute } from "./journeys.ts";
import { guideTopic } from "./topic.ts";

test("activity bookmarks land on an existing story step in the standalone guide", () => {
  const cases: [string, string, number?][] = [
    ["/", "start"], ["/play", "start"], ["/trials", "start"], ["/fight", "start", 2], ["/gallery", "start", 3],
    ["/hunt", "hunt"], ["/summon", "summon"], ["/forge", "forge"], ["/breed", "breed"], ["/wallet", "keep"],
    ["/arena", "duel"], ["/arena/accept", "duel"], ["/arena?mode=death", "death"], ["/arena/accept?mode=death", "death"],
    ["/market", "market"], ["/market?tab=items", "items"], ["/hero/42", "training"], ["/hero/42?panel=kit", "forge", 2],
    ["/hero/42?panel=record", "training", 3], ["/hero/42?panel=manage", "inside", 2], ["/hero/42?panel=close-listing", "market"],
    ["/hero/42?panel=practice", "start", 2], ["/compare/42", "forge", 4], ["/grave/42", "death", 4], ["/graveyard", "death", 4],
    ["/family/42", "breed", 3], ["/collection", "breed", 3], ["/showcase", "breed", 3],
  ];
  for (const [route, chapter, step = 1] of cases) {
    const [path, query] = route.split("?");
    const href = guideTopic(path!, new URLSearchParams(query));
    assert.equal(href, guidePath(chapter, step - 1), route);
    const read = guideRoute(new URLSearchParams(href.split("?")[1]));
    assert.equal(read.chapter.id, chapter, route);
    assert.equal(read.at, step - 1, route);
  }
});

test("guide bookmarks never inherit a private route, action data or injected script selection", () => {
  const query = new URLSearchParams("order=private&hero=99&address=private&script=hero.act&chapter=death&view=tx&step=2&mode=death%26order%3Dprivate");
  assert.equal(guideTopic("/arena/accept", query), guidePath("duel"));
  assert.equal(guideTopic("/wallet", query), guidePath("keep"));
  assert.equal(guideTopic("/hero/42?panel=kit", query), guidePath("start"));
  assert.equal(guideTopic("/unknown", query), guidePath("start"));
});
