import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { hex } from "@scure/base";
import { Sheet, State, decode } from "@arkade/packet-state";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import fixture from "../../test/vm/testdata/death-match.json" with { type: "json" };
import { hero, signedOrder, world } from "../../test/board-items.ts";
import { ABSORB_CHANCE } from "../engine/death-match.ts";
import type { Fate } from "../world/graves.ts";
import { encodeOrder, orderEntry } from "../world/orders.ts";
import type { Game } from "./game.ts";
import { GameContext } from "./state.ts";

// The pages import stylesheets, which only Vite can load.
registerHooks({ load: (url, context, next) => (url.endsWith(".css") ? { format: "module", source: "", shortCircuit: true } : next(url, context)) });
const { burialPaid, leftTheWorld } = await import("./pages/Grave.tsx");
const { DEATH_MATCH_WHAT } = await import("./pages/Play.tsx");
const { listedUntil } = await import("./panels/DuelSession.tsx");
const { SignSheet } = await import("./ui/SignSheet.tsx");
const { HeroRenewalLine } = await import("./pages/HeroPage.tsx");

test("hero renewal off offers the owner a way to turn it on", () => {
  const html = renderToStaticMarkup(createElement(HeroRenewalLine, {
    renewal: { state: "off" }, onEnable: () => {},
  }));
  assert.match(html, /data-testid="hero-renewal"[^>]*>[^\n]*Renewal while you are away: off\./);
  assert.match(html, /<button[^>]*>Turn on renewal while away<\/button>/);
});

test("hero renewal on names the executor that accepted the consent", () => {
  const html = renderToStaticMarkup(createElement(HeroRenewalLine, {
    renewal: { state: "on", host: "executor.test", expiresAt: 1_900_000_000, renewed: true },
  }));
  assert.match(html, /Renewal while you are away: on, by executor\.test\./);
  assert.match(html, /Consent renewed\./);
  assert.doesNotMatch(html, /<button/);
});

test("hero renewal unavailable reports the executor problem", () => {
  const html = renderToStaticMarkup(createElement(HeroRenewalLine, {
    renewal: { state: "unavailable", reason: "The executor did not take this consent" },
  }));
  assert.match(html, /Renewal while you are away: unavailable\. The executor did not take this consent\./);
  assert.doesNotMatch(html, /<button/);
});

test("the cap-4 duel sign sheet shows its version id and rule in the facts", () => {
  const first = orderEntry(world, world.duel.pkScript.slice(2))!;
  const entry = { ...first, id: "duel.2", args: { roundCap: 4 } };
  const html = renderToStaticMarkup(createElement(GameContext.Provider, { value: {} as Game },
    createElement(SignSheet, {
      action: "Post a challenge", lines: [], entry, failed: "The challenge was not posted",
      onConfirm: async () => {}, onCancel: () => {},
    })));
  assert.match(html, /data-testid="facts".*duel\.2.*Up to 4 rounds, then the judges decide\./);
});

test("a headstone says what the burial paid out of the loser's records, to your wallet when you hold the program it paid, or to its owner's", () => {
  const sheetOf = (i: number) => decode(Sheet, hex.decode(fixture.heroes[i]!.sheet));
  for (const [kind, b] of Object.entries(fixture.burials)) {
    const lost = 1 - b.winner;
    const last = { ...hero(1n), sheet: sheetOf(lost), state: decode(State, hex.decode(b.states[lost]!)) };
    const paid = `${(fixture.value - b.stake).toLocaleString("en-US")} sat and its bag went to`;
    const program = last.sheet.ownerProgram as Uint8Array, other = sheetOf(b.winner).ownerProgram as Uint8Array;
    assert.equal(burialPaid(last, program), `${paid} your wallet`, kind);
    assert.equal(burialPaid(last, other), `${paid} its owner's wallet`, kind);
    const split = { ...last, sheet: { ...last.sheet, ownerKey: sheetOf(b.winner).ownerKey! } };
    assert.equal(burialPaid(split, program), `${paid} your wallet`, `${kind}: another key, your program`);
  }
});

test("the graveyard's main list holds the heroes that left the world, a moved one included; any other listing stands apart", () => {
  const last = hero(1n);
  const fates: Fate[] = [
    { kind: "buried", txid: "", at: 1, by: 2n, last, fight: {} as never }, { kind: "retired", txid: "", at: 1, last }, { kind: "moved", txid: "", at: 1, last },
    { kind: "lapsed", last }, { kind: "frozen", last },
  ];
  assert.deepEqual([...fates.map((f) => leftTheWorld(f)), leftTheWorld(undefined)], [true, true, true, false, false, false]);
});

test("the death-match tab gives the same absorb chance as the Play card", async () => {
  const { DEATH_ABSORB } = await import("./panels/death.ts");
  assert.ok(DEATH_MATCH_WHAT.endsWith(`The winner takes the stake, and ${DEATH_ABSORB}.`), DEATH_MATCH_WHAT);
  assert.match(DEATH_ABSORB, new RegExp(`has a ${(ABSORB_CHANCE * 100) / 256}% chance`));
});

test("the Play card's death match gives the burial's absorb chance from the engine", () => {
  const m = /The winner takes the stake, and each expressed trait of the loser that outranks the winner's carried trait at its locus has a ([\d.]+)% chance to become the winner's carried trait\.$/.exec(DEATH_MATCH_WHAT);
  assert.ok(m, DEATH_MATCH_WHAT);
  assert.equal((Number(m[1]) * 256) / 100, ABSORB_CHANCE);
});

test("listedUntil: when the hero's challenge expires, undefined when it has none, the board's error when the board answers 500", async (t) => {
  const h = hero(1n), expiry = BigInt(Math.floor(Date.now() / 1000)) + 600n;
  let board = () => Response.json({ orders: [encodeOrder(signedOrder(hero(2n), { expiry })), encodeOrder(signedOrder(h, { module: world.deathMatch.pkScript.slice(2), death: 1n, expiry }))] });
  t.mock.method(globalThis, "fetch", async (path: string) => (path === "/api/health" ? Response.json({ ok: true }) : board()));
  t.mock.method(console, "info", () => {});
  assert.equal(await listedUntil(world, h, "deathMatch"), expiry);
  assert.equal(await listedUntil(world, h, "duel"), undefined, "its only challenge is a death match");
  board = () => new Response("down", { status: 500 });
  assert.deepEqual(await listedUntil(world, h, "deathMatch"), { error: "Could not read the open challenges (HTTP 500)" });
});
