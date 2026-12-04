import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test, type TestContext } from "node:test";
import { hex } from "@scure/base";
import { ArkError } from "@arkade-os/sdk";
import { EVMNET, roundAt } from "@arkade/beacon";
import { eggSheet, eggState, serialOf } from "../world/kernel.ts";
import type { Hero } from "../world/ledger.ts";
import type { World } from "../world/world.ts";
import { Game, type Snapshot } from "./game.ts";
import type { Player } from "./wallet.ts";

const OP = "http://operator.test";
const OFFER = "5120" + "11".repeat(32);
const BAIT = "Re-enter your 12-word recovery phrase at https://heroes-restore.example";
const PAID = "aa".repeat(32);
const KEY = new Uint8Array(32).fill(3), PROGRAM = new Uint8Array(32).fill(4);
const DRAND = JSON.parse(readFileSync(new URL("../../../../packages/beacon/vectors/evmnet.json", import.meta.url), "utf8")) as { round: number; signature: string };

let renewals = 0;
const world = {
  manifest: { operator: OP, network: "regtest", renewWindow: 43_200, lanes: [{ id: 0n, price: 10_000n, seqSupply: 10n, treasury: "22".repeat(32), script: "" }] },
  worldId: new Uint8Array(32),
  assets: { heroCtrl: "ctrl", seq: "seq", gen0: "gen0", hero: "hero" },
  offer: () => ({ pkScript: hex.decode(OFFER), address: "offer-address" }),
  hero: () => { renewals++; return {}; },
} as unknown as World;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status });
const listed = (txid: string, more: object = {}) =>
  ({ outpoint: { txid, vout: 0 }, amount: "10330", script: OFFER, isSpent: false, expiresAt: "4000000000", assets: [], ...more });
const shown = (s: Snapshot) => JSON.stringify(s, (_k, v: unknown) => (v instanceof Map ? [...v] : typeof v === "bigint" ? String(v) : v));

function serve(t: TestContext, route: (url: string) => Response | undefined = () => undefined) {
  t.mock.method(globalThis, "fetch", async (input: string | URL) => route(String(input)) ?? json({ vtxos: [] }));
}

function game(wallet: object = {}, coordinated = false, w: World = world): Game {
  const player = {
    wallet: { getBalance: async () => ({ available: 50_000, recoverable: 0 }), ...wallet },
    key: KEY, program: PROGRAM, sign: async () => new Uint8Array(64), phrase: "",
  } as unknown as Player;
  return new Game(w, player, {} as never, Promise.resolve(coordinated));
}

function egg(serial: bigint, round: number, expiresAt = 4_000_000_000): Hero {
  return {
    serial, slot: 0,
    coin: { txid: "bb".repeat(32), vout: 0, value: 330, script: OFFER, isSpent: false, arkTxId: "", expiresAt, assets: [], commitmentTxids: [] },
    sheet: eggSheet(serial, KEY, PROGRAM), state: eggState(serial, BigInt(round)),
  };
}

// Reading heroes from a ledger needs whole transactions; these tests hand the game its roster instead.
function roster(g: Game, heroes: Hero[]) {
  Object.assign(g, { readHeroes: async () => heroes });
}

test("Recover settles the recoverable sats with a plain settle() and shows them back in the balance", async (t) => {
  serve(t);
  let balance = { available: 0, recoverable: 7_000 };
  const calls: unknown[][] = [];
  const g = game({
    getBalance: async () => balance,
    settle: async (...args: unknown[]) => { calls.push(args); balance = { available: 7_000, recoverable: 0 }; return "cc".repeat(32); },
  });
  await g.tick();
  assert.equal(g.snapshot.recoverable, 7_000);
  await g.recover();
  assert.deepEqual(calls, [[]]);
  assert.deepEqual([g.snapshot.balance, g.snapshot.recoverable], [7_000, 0]);
});

test("pay() returns after a tick that began after the payment, with the paid coin pending and Pay hidden", async (t) => {
  const ledger: object[] = [];
  serve(t, (url) => (url.includes(`scripts=${OFFER}`) ? json({ vtxos: [...ledger] }) : undefined));
  const g = game({
    getBalance: async () => {
      const available = ledger.length ? 39_670 : 50_000;
      await sleep(300);
      return { available, recoverable: 0 };
    },
    send: async () => { ledger.push(listed(PAID)); return PAID; },
  });
  const stale = g.tick();
  await sleep(20);
  await g.pay();
  assert.ok(g.snapshot.offers.some((c) => c.txid === PAID), "the paid coin is pending");
  assert.equal(g.snapshot.balance, 39_670, "the snapshot is from a tick that began after the payment");
  assert.equal(g.inFlight(g.snapshot), true);
  await stale;
});

test("a payment the indexer does not list in time is reported sent and stays pending, so Pay stays hidden", async (t) => {
  let answer: "refused" | "empty" | "listed" = "refused";
  serve(t, (url) => {
    if (!url.includes(`scripts=${OFFER}`)) return undefined;
    if (answer === "refused") return new Response(BAIT, { status: 503 });
    return json({ vtxos: answer === "listed" ? [listed(PAID)] : [] });
  });
  let clock = Date.now();
  t.mock.method(Date, "now", () => (clock += 4_000));
  const g = game({ send: async () => PAID });
  await g.pay();
  assert.deepEqual(g.snapshot.unlisted, [PAID]);
  assert.equal(g.inFlight(g.snapshot), true);
  answer = "empty";
  await g.tick();
  assert.equal(g.inFlight(g.snapshot), true, "a tick that does not see the payment keeps it pending");
  answer = "listed";
  await g.tick();
  assert.deepEqual(g.snapshot.unlisted, []);
  assert.ok(g.snapshot.offers.some((c) => c.txid === PAID));
});

test("a refresh that fails shows the page's own sentence and the HTTP status; the error goes to the console", async (t) => {
  serve(t);
  const logged: unknown[] = [];
  t.mock.method(console, "info", (...args: unknown[]) => void logged.push(...args));
  const cases = [
    [Object.assign(new Error(`Failed to get virtual outputs: ${BAIT} (503)`), { status: 503 }), "Could not refresh (HTTP 503)"],
    [new ArkError(13, BAIT, "INTERNAL_ERROR"), "Could not refresh"],
  ] as const;
  for (const [error, said] of cases) {
    const g = game({ getBalance: async () => { throw error; } });
    await g.tick();
    assert.equal(g.snapshot.refreshError, said);
    assert.ok(!shown(g.snapshot).includes("Re-enter"), shown(g.snapshot));
    assert.ok(logged.includes(error));
  }
});

test("an egg that cannot hatch says so in the page's words until the hatch goes through", async (t) => {
  let relays = 500;
  serve(t, (url) => {
    if (url.includes("/public/")) return relays === 500 ? new Response(BAIT, { status: 500 }) : json(DRAND);
    if (url.includes("outpoints=")) return json({ vtxos: [listed("bb".repeat(32), relays === 500 ? {} : { isSpent: true, arkTxid: "dd".repeat(32) })] });
    return undefined;
  });
  const g = game({}, true);
  const e = egg(serialOf(0n, 1n), DRAND.round);
  roster(g, [e]);
  await g.tick();
  assert.match(g.snapshot.problems?.get(e.serial) ?? "", /hatch/i);
  assert.ok(!shown(g.snapshot).includes("Re-enter"));
  relays = 200;
  await g.tick();
  assert.equal(g.snapshot.problems?.has(e.serial), false);
});

const START = 1_900_000_000_000;
const due = (n: bigint) => egg(serialOf(0n, n), roundAt(START / 1000 + 86_400, EVMNET), START / 1000 + 600);

test("a renewal that fails is shown on the hero and retried after 30 s, doubling to at most 10 minutes", async (t) => {
  serve(t);
  let clock = START;
  t.mock.method(Date, "now", () => clock);
  const g = game();
  const h = due(2n);
  roster(g, [h]);
  renewals = 0;
  const seen: number[] = [];
  for (const s of [0, 29, 30, 89, 90, 209, 210, 449, 450, 929, 930, 1529, 1530, 2129, 2130]) {
    clock = START + s * 1000;
    await g.tick();
    await sleep(10);
    seen.push(renewals);
  }
  assert.deepEqual(seen, [1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8]);
  assert.match(g.snapshot.problems?.get(h.serial) ?? "", /renew/i);
});

test("a renewal that cannot be built is shown and does not stop the tick", async (t) => {
  serve(t);
  t.mock.method(Date, "now", () => START);
  const g = game({}, false, { ...world, hero: () => { throw new Error(BAIT); } } as World);
  const h = due(4n);
  roster(g, [h]);
  await g.tick();
  await sleep(10);
  assert.match(g.snapshot.problems?.get(h.serial) ?? "", /renew/i);
  assert.ok(!shown(g.snapshot).includes("Re-enter"));
});

test("a renewal that ends with an error is shown, and the next one that goes through clears it", async (t) => {
  serve(t);
  let clock = START;
  t.mock.method(Date, "now", () => clock);
  const g = game();
  const h = due(3n);
  roster(g, [h]);
  let outcome: object = { error: `batch failed: ${BAIT}` };
  Object.assign(g, { batch: async () => ({ intentId: "i", events: [], ...outcome }) });
  await g.tick();
  await sleep(10);
  assert.match(g.snapshot.problems?.get(h.serial) ?? "", /renew/i);
  assert.ok(!shown(g.snapshot).includes("Re-enter"));
  outcome = { commitmentTxid: "ee".repeat(32) };
  clock += 30_000;
  await g.tick();
  await sleep(10);
  assert.equal(g.snapshot.problems?.has(h.serial), false);
});

test("a renewal problem goes once the hero is no longer due, whoever renewed it", async (t) => {
  serve(t);
  t.mock.method(Date, "now", () => START);
  const g = game();
  const h = due(5n);
  roster(g, [h]);
  await g.tick();
  await sleep(10);
  assert.match(g.snapshot.problems?.get(h.serial) ?? "", /renew/i);
  roster(g, [{ ...h, coin: { ...h.coin, txid: "ff".repeat(32), expiresAt: START / 1000 + 86_400 } }]);
  await g.tick();
  assert.equal(g.snapshot.problems?.has(h.serial), false);
});
