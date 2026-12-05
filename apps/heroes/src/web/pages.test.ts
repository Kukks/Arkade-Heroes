import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { hex } from "@scure/base";
import { Sheet, State, decode } from "@arkade/packet-state";
import fixture from "../../test/vm/testdata/death-match.json" with { type: "json" };
import { hero, signedOrder, world } from "../../test/board-items.ts";
import { ABSORB_CHANCE } from "../engine/death-match.ts";
import { encodeOrder } from "../world/orders.ts";

// The pages import stylesheets, which only Vite can load.
registerHooks({ load: (url, context, next) => (url.endsWith(".css") ? { format: "module", source: "", shortCircuit: true } : next(url, context)) });
const { burialPaid } = await import("./pages/Grave.tsx");
const { DEATH_MATCH_WHAT } = await import("./pages/Play.tsx");
const { listedUntil } = await import("./panels/DuelSession.tsx");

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
