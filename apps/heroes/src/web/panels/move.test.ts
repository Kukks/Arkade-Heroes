import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { Mode } from "@arkade/packet-state";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { hero as idleHero } from "../../../test/board-items.ts";
import { CARRIER, LANE_FLOOR, PURSE_CAP, serialOf } from "../../world/kernel.ts";
import type { Coin, Hero } from "../../world/ledger.ts";
import type { Lane } from "../../world/manifest.ts";
import type { World } from "../../world/world.ts";

registerHooks({ load: (url, context, next) => url.endsWith(".css") ? { format: "module", source: "", shortCircuit: true } : next(url, context) });

const serial = serialOf(0n, 1n), now = 1_800_000_000;
const source = { manifest: { genesis: "ab".repeat(32) }, assets: { hero: "hero" } } as World;
const lane = { id: 2n, script: "lane", source: { hero: "hero", floor: serial, ceil: serial } } as Lane;
const coin: Coin = { ...idleHero(1n).coin, value: Number(CARRIER), script: "lane", expiresAt: now + LANE_FLOOR + 100 };

function hero(mode: bigint = Mode.IDLE, bag = false, value = CARRIER): Hero {
  const assets = [{ assetId: "hero", amount: String(serial) }, ...(bag ? [{ assetId: "tool", amount: "1" }] : [])];
  return { ...idleHero(1n, { mode }), coin: { ...coin, value: Number(value), assets } };
}

async function render(heroes: readonly Hero[], receiving = [{ lane, coin }]) {
  const { MovePanel } = await import("./Move.tsx");
  return renderToStaticMarkup(createElement(MovePanel, {
    sources: [{ source, heroes }], lanes: receiving, now, disabled: false, onMove: () => {},
  }));
}

test("an empty source shows there are no heroes to move", async () => {
  const html = await render([]);
  assert.match(html, /No heroes to move from this world\./);
  assert.doesNotMatch(html, /<button/);
});

test("an idle hero with an empty bag and a ready lane has one move action", async () => {
  const html = await render([hero()]);
  assert.equal((html.match(/<button[^>]*>Move /g) ?? []).length, 1);
  assert.doesNotMatch(html, /<button[^>]*disabled/);
  assert.match(html, /abababab…ababab/);
});

test("eggs, sessions, filled bags, excess purse value and unavailable lanes show why the move is refused", async () => {
  for (const [h, reason] of [
    [hero(Mode.EGG), /It must hatch before it can move\./],
    [hero(Mode.SESSION), /Its session must end before it can move\./],
    [hero(Mode.IDLE, true), /Its bag must be empty before it can move\./],
    [hero(Mode.IDLE, false, CARRIER + PURSE_CAP + 1n), /Its purse exceeds this world’s limit\./],
  ] as const) {
    const html = await render([h]);
    assert.match(html, reason);
    assert.doesNotMatch(html, /<button/);
  }
  const html = await render([hero()], [{ lane, coin: { ...coin, expiresAt: now + LANE_FLOOR } }]);
  assert.match(html, /The receiving lane is too close to expiry\./);
  assert.doesNotMatch(html, /<button/);
});
