import { test } from "node:test";
import assert from "node:assert/strict";
import { hex } from "@scure/base";
import { Mode, type RecordData } from "@arkade/packet-state";
import { listing } from "../../test/listing.ts";
import { duelRound } from "../engine/duel.ts";
import { p2tr } from "../world/address.ts";
import type { Destination } from "../world/card.ts";
import { eggSheet, eggState, serialOf } from "../world/kernel.ts";
import type { Coin, Hero } from "../world/ledger.ts";
import { huntRound } from "../world/wilds.ts";
import { moduleAt, moduleMap, type Contract, type World } from "../world/world.ts";
import { listGraves, listOrders, listStuds, postOrder } from "./boards.ts";
import { Game, dueAt } from "./game.ts";
import { moduleOf, nextAction, sessionLine } from "./modules.ts";
import { winChance } from "./odds.ts";
import type { Player } from "./wallet.ts";

test("the signer signs the digest it was given and refuses any other before the key is used", async () => {
  const signed: string[] = [];
  const player = { sign: async (m: Uint8Array) => { signed.push(hex.encode(m)); return new Uint8Array(64).fill(1); } } as unknown as Player;
  const g = new Game({ manifest: { lanes: [{ id: 0n, price: 1n }] } } as unknown as World, player, {} as Destination, Promise.resolve(false));
  const shown = new Uint8Array(32).fill(5);
  const sign = g.signer(shown);
  assert.deepEqual(await sign(new Uint8Array(32).fill(5)), new Uint8Array(64).fill(1));
  await assert.rejects(sign(new Uint8Array(32).fill(6)), /not the digest the page showed/);
  shown.fill(6);
  await assert.rejects(sign(shown), /not the digest the page showed/, "changing the shown array later allows nothing new");
  assert.deepEqual(signed, ["05".repeat(32)]);
});

const WILDS = new Uint8Array(32).fill(0xa1), DUEL = new Uint8Array(32).fill(0xd1), DEATH = new Uint8Array(32).fill(0xde), OTHER = new Uint8Array(32).fill(0x0f);
const world = listing({ manifest: { renewWindow: 43_200 }, wilds: { pkScript: p2tr(WILDS) }, duel: { pkScript: p2tr(DUEL) }, deathMatch: { pkScript: p2tr(DEATH) } });

test("moduleOf names the hunt, the duel and the death match by their programs, and nothing else", () => {
  assert.equal(moduleOf(world, WILDS), "hunt");
  assert.equal(moduleOf(world, DUEL), "duel");
  assert.equal(moduleOf(world, DEATH), "deathMatch");
  assert.equal(moduleOf(world, OTHER), undefined);
  assert.equal(moduleOf(world, new Uint8Array(32)), undefined);
});

const NOW = 1_900_000_000;
const KEY = new Uint8Array(32).fill(3);

function hero(state: Partial<RecordData>, coin: Partial<Coin> = {}): Hero {
  const serial = serialOf(0n, 4n);
  return {
    serial, slot: 0, sheet: eggSheet(serial, KEY, KEY), state: { ...eggState(serial, 0n), mode: Mode.IDLE, ...state },
    coin: { txid: "aa".repeat(32), vout: 0, value: 330, script: "", isSpent: false, isUnrolled: false, arkTxId: "", expiresAt: NOW + 86_400, assets: [], commitmentTxids: [], ...coin },
  };
}
const session = (program: Uint8Array, more: Partial<RecordData> = {}) =>
  hero({ mode: Mode.SESSION, sessionModule: program, sessionStart: BigInt(NOW), sessionExpiry: BigInt(NOW + 3_600), ...more });
const at = (round: number, before: number) => dueAt(round) - before;

test("a newer derived duel names its kind and a program without a derived contract reads as a session", () => {
  const first = moduleAt(world, DUEL);
  assert.ok(first?.contract);
  const program = new Uint8Array(32).fill(0xd2);
  const pkScript = p2tr(program);
  const two = { ...world, modules: moduleMap([
    ...world.modules.values(),
    { ...first, id: "duel.2", script: hex.encode(pkScript), contract: { pkScript } as Contract },
    { ...first, id: "duel.3", script: hex.encode(p2tr(OTHER)), contract: undefined },
  ]) };
  assert.equal(moduleOf(two, program), "duel");
  assert.equal(moduleOf(two, OTHER), undefined);
  assert.equal(sessionLine(two, session(OTHER, { sessionFlags: 1n }), NOW), "is in a session");
});

test("a roster card's next action, for each state a hero can be in", () => {
  const egg = hero({ mode: Mode.EGG, modeRound: 5_000_000n });
  const hunt = huntRound(NOW);
  const cases: [string, Hero, number, string, string][] = [
    ["an egg before its round", egg, at(5_000_000, 23), "Hatching in 23 s", "wait"],
    ["an egg past its round", egg, at(5_000_000, -4), "Hatching", "wait"],
    ["an idle hero", hero({}), NOW, "Ready", "ok"],
    ["a hunt before its round", session(WILDS), at(hunt, 30), `Hunting round ${hunt} in 30 s`, "wait"],
    ["a hunt past its round", session(WILDS), at(hunt, -1), `Hunting round ${hunt} drawn`, "wait"],
    ["a duel", session(DUEL), NOW, "In a duel", "wait"],
    ["an unknown session whose hero can die", session(OTHER, { sessionFlags: 1n }), NOW, "In a session", "wait"],
    ["a death match", session(DEATH, { sessionFlags: 1n }), NOW, "In a death match", "bad"],
    ["a session in a module the page does not know", session(OTHER), NOW, "In a session", "wait"],
    ["a coin of unknown expiry", hero({}, { expiresAt: undefined }), NOW, "Renewal due", "wait"],
  ];
  for (const [what, h, now, text, tone] of cases) assert.deepEqual(nextAction(world, h, now), { text, tone }, what);

  const resting = nextAction(world, hero({ fertileAt: BigInt(NOW + 600) }), NOW);
  assert.match(resting.text, /^Resting until \S/);
  assert.equal(resting.tone, "info");
  const due = hero({ fertileAt: BigInt(NOW + 600) }, { expiresAt: NOW + 600 });
  assert.match(nextAction(world, due, NOW).text, /^Renew by \S/, "a renewal outranks a rest");
});

test("the session strip names the module and the round the session waits for", () => {
  const duel = duelRound(NOW);
  assert.equal(sessionLine(world, session(DUEL), at(duel, 30)), `is in a duel, drand round ${duel} in 30 s`);
  assert.equal(sessionLine(world, session(WILDS), at(huntRound(NOW), 0)), `is hunting, drand round ${huntRound(NOW)} drawn`);
  assert.equal(sessionLine(world, session(OTHER, { sessionFlags: 1n }), NOW), "is in a session");
  assert.equal(sessionLine(world, session(DEATH, { sessionFlags: 1n }), at(duel, 30)), `is in a death match, drand round ${duel} in 30 s`);
  assert.equal(sessionLine(world, hero({}), NOW), undefined);
});

test("winChance is the share of fights won over fixed, distinct seeds", () => {
  assert.equal(winChance(() => true), 1);
  assert.equal(winChance(() => false, 10), 0);
  const seeds = new Set<string>();
  const half = winChance((s) => { seeds.add(hex.encode(s)); return s[0]! < 128; });
  assert.equal(seeds.size, 256);
  assert.ok(half > 0.4 && half < 0.6, String(half));
  assert.equal(winChance((s) => s[0]! < 128), half, "the same matchup shows the same chance");
});

test("a board read that fails is the page's sentence, never an empty list", async (t) => {
  let answer = () => Response.json({ orders: ["o1", "o2"], studs: ["s1"], graves: ["4294967300"] });
  t.mock.method(globalThis, "fetch", async () => answer());
  t.mock.method(console, "info", () => {});
  assert.deepEqual(await listOrders(), { items: ["o1", "o2"] });
  assert.deepEqual(await listStuds(), { items: ["s1"] });
  assert.deepEqual(await listGraves(), { items: ["4294967300"] });
  const failed = "Could not read the open challenges";
  const cases: [string, () => Response, string][] = [
    ["a refusal", () => new Response("down", { status: 503 }), `${failed} (HTTP 503)`],
    ["a page that is not JSON", () => new Response("<!doctype html><title>x</title>", { headers: { "content-type": "text/html" } }), failed],
    ["another shape", () => Response.json({ items: ["o1"] }), failed],
    ["a list of something else", () => Response.json({ orders: [1] }), failed],
    ["null", () => Response.json(null), failed],
  ];
  for (const [what, res, said] of cases) {
    answer = res;
    assert.deepEqual(await listOrders(), { error: said }, what);
  }
});

test("a post the server refuses throws with its status", async (t) => {
  const sent: unknown[] = [];
  t.mock.method(globalThis, "fetch", async (path: string, init: RequestInit) => {
    sent.push([path, init.method, JSON.parse(String(init.body))]);
    return new Response("no", { status: 400 });
  });
  await assert.rejects(postOrder("o1"), (e: { status?: number }) => e.status === 400);
  assert.deepEqual(sent, [["/api/orders", "POST", { order: "o1" }]]);
});
