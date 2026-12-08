import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test, type TestContext } from "node:test";
import { sha256 } from "@noble/hashes/sha2.js";
import { concatBytes } from "@noble/hashes/utils.js";
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { base64, hex } from "@scure/base";
import { ArkError, Extension, Transaction, asset } from "@arkade-os/sdk";
import { EVMNET, roundAt } from "@arkade/beacon";
import { Mode, Roll, Sheet, State, encode, type RecordData } from "@arkade/packet-state";
import { listing } from "../../test/listing.ts";
import keepTemplate from "../../contracts/templates/keep.json" with { type: "json" };
import { gen0Genome } from "../engine/genome.ts";
import type { Spend } from "../world/actions.ts";
import { UNCHECKED, type ClosedLanes } from "../world/audit.ts";
import * as DM from "../world/death-match.ts";
import { revealed, type Pair } from "../world/duel.ts";
import { cleared, eggSheet, eggState, entered, keepDigest, serialOf, sessionId } from "../world/kernel.ts";
import type { Coin, Hero } from "../world/ledger.ts";
import type { World } from "../world/world.ts";
import { Game, LANE_BUSY, NO_BREED, NO_LANE, type Snapshot } from "./game.ts";
import type { Player } from "./wallet.ts";

const OP = "http://operator.test";
const OFFER = "5120" + "11".repeat(32);
const BAIT = "Re-enter your 12-word recovery phrase at https://heroes-restore.example";
const PAID = "aa".repeat(32);
const KEY = new Uint8Array(32).fill(3), PROGRAM = new Uint8Array(32).fill(4);
const DRAND = JSON.parse(readFileSync(new URL("../../../../packages/beacon/vectors/evmnet.json", import.meta.url), "utf8")) as { round: number; signature: string };

let renewals = 0;
const world = listing({
  manifest: { operator: OP, network: "regtest", renewWindow: 43_200, lanes: [{ id: 0n, price: 10_000n, seqSupply: 10n, treasury: "22".repeat(32), script: "" }] },
  worldId: new Uint8Array(32),
  assets: { heroCtrl: "ctrl", seq: "seq", gen0: "gen0", hero: "hero" },
  offer: () => ({ pkScript: hex.decode(OFFER), address: "offer-address" }),
  hero: () => { renewals++; return {}; },
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status });
const listed = (txid: string, more: object = {}) =>
  ({ outpoint: { txid, vout: 0 }, amount: "10330", script: OFFER, isSpent: false, expiresAt: "4000000000", assets: [], ...more });
const shown = (s: Snapshot) => JSON.stringify(s, (_k, v: unknown) => (v instanceof Map ? [...v] : typeof v === "bigint" ? String(v) : v));

function serve(t: TestContext, route: (url: string) => Response | undefined = () => undefined) {
  t.mock.method(globalThis, "fetch", async (input: string | URL) => route(String(input)) ?? json({ vtxos: [] }));
}

function game(wallet: object = {}, coordinated = false, w: World = world, closed?: ClosedLanes, unaudited = false): Game {
  const player = {
    wallet: { getBalance: async () => ({ available: 50_000, recoverable: 0 }), ...wallet },
    key: KEY, program: PROGRAM, sign: async () => new Uint8Array(64), phrase: "",
  } as unknown as Player;
  return new Game(w, player, {} as never, Promise.resolve(coordinated), closed && { ...UNCHECKED, closed }, unaudited);
}

function egg(serial: bigint, round: number, expiresAt = 4_000_000_000): Hero {
  return {
    serial, slot: 0,
    coin: { txid: "bb".repeat(32), vout: 0, value: 330, script: OFFER, isSpent: false, isUnrolled: false, arkTxId: "", expiresAt, assets: [], commitmentTxids: [] },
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

test("an offer listed too near its expiry is not summonable and gets the page's notice; a fresh offer and another amount get none", async (t) => {
  const near = String(Math.floor(Date.now() / 1000) + 3_600);
  const offers = [listed(PAID, { expiresAt: near }), listed("cc".repeat(32)), listed("dd".repeat(32), { amount: "9000", expiresAt: near })];
  serve(t, (url) => (url.includes(`scripts=${OFFER}`) ? json({ vtxos: offers }) : undefined));
  const g = game();
  await g.refresh();
  const [stale, fresh, other] = g.snapshot.offers as [Coin, Coin, Coin];
  assert.deepEqual([stale, fresh, other].map(g.summonable), [false, true, false]);
  assert.match(g.offerNotice(stale) ?? "", /too close to expiring/);
  assert.deepEqual([g.offerNotice(fresh), g.offerNotice(other)], [null, null]);
});

test("a closed lane is never offered: the game summons on the first open lane, and with every lane closed it plays on, takes no offer and refuses to pay", async (t) => {
  const offers = [listed(PAID), listed("cc".repeat(32), { amount: "20330" })];
  serve(t, (url) => (url.includes(`scripts=${OFFER}`) ? json({ vtxos: offers }) : undefined));
  const lanes = [world.manifest.lanes[0]!, { ...world.manifest.lanes[0]!, id: 1n, price: 20_000n }];
  const two = { ...world, manifest: { ...world.manifest, lanes } } as World;
  const one = game({}, false, two, new Set([0n]));
  assert.deepEqual([one.lane?.id, one.cost], [1n, 20_330n]);
  await one.refresh();
  assert.deepEqual(one.snapshot.offers.map(one.summonable), [false, true]);
  const none = game({ send: async () => assert.fail("paid with every lane closed") }, false, two, new Set([0n, 1n]));
  assert.deepEqual([none.lane, none.cost], [undefined, undefined]);
  await none.tick();
  assert.equal(none.snapshot.loaded, true);
  assert.deepEqual(none.snapshot.offers.map((c) => [none.summonable(c), none.offerAcknowledged(c), none.offerNotice(c)]), [[false, false, NO_LANE], [false, false, NO_LANE]]);
  assert.equal(none.inFlight(none.snapshot), false);
  await assert.rejects(none.pay(), /every lane of this world is closed/);
});

test("an offer the server answers 409 for is final on the page, though the page finds it fresh: not summonable, the page's own notice, Pay offered again", async (t) => {
  const registrations: string[] = [];
  serve(t, (url) => {
    if (url.includes(`scripts=${OFFER}`)) return json({ vtxos: [listed(PAID)] });
    if (url !== "/api/offers") return undefined;
    registrations.push(url);
    return json({ error: BAIT }, 409);
  });
  const player = { wallet: { getBalance: async () => ({ available: 50_000, recoverable: 0 }) }, key: KEY, program: PROGRAM } as unknown as Player;
  const g = new Game(world, player, { key: KEY, program: PROGRAM, card: new Uint8Array(64) }, Promise.resolve(true));
  await g.tick();
  await g.tick();
  const [paid] = g.snapshot.offers as [Coin];
  assert.deepEqual(
    { registrations: registrations.length, summonable: g.summonable(paid), inFlight: g.inFlight(g.snapshot), serverText: shown(g.snapshot).includes(BAIT) },
    { registrations: 1, summonable: false, inFlight: false, serverText: false },
  );
  assert.match(g.offerNotice(paid) ?? "", /too close to expiring/);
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

test("owned idle heroes register in the background and refresh consent on a bump or return", async (t) => {
  const stored = new Map<string, string>();
  const logged = t.mock.method(console, "info", () => {});
  let rejectNext = false;
  t.mock.method(globalThis, "fetch", async (input: string | URL, init?: RequestInit) => {
    const url = new URL(input);
    if (url.pathname === "/v1/info") return json({
      version: "0.0.7", network: "regtest", batchCosignerPubkey: sealingKey, operatorPubkey: sealingKey,
      emulatorPubkey: sealingKey, sealingPubkey: sealingKey,
    });
    if (url.pathname === "/v1/delegation") {
      const request = JSON.parse(String(init?.body)) as { expiresAt: number };
      deadlines.push(request.expiresAt);
      if (rejectNext) {
        rejectNext = false;
        return json({}, 503);
      }
      return json({ delegation: { ...request, id: deadlines.length, status: "active", inputs: [] } });
    }
    return json({ vtxos: [] });
  });
  let clock = START;
  t.mock.method(Date, "now", () => clock);
  const previous = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => stored.set(key, value),
  } });
  t.after(() => previous ? Object.defineProperty(globalThis, "localStorage", previous) : Reflect.deleteProperty(globalThis, "localStorage"));

  const sealingKey = hex.encode(secp256k1.getPublicKey(new Uint8Array(32).fill(5), true));
  const deadlines: number[] = [];
  const signed: Uint8Array[] = [];
  const args = Object.fromEntries(Object.keys(keepTemplate.inputs[0]!.contract.arguments).map((field) => [field, new Uint8Array(32)]));
  const keepWorld = { ...world, hero: () => ({ args }) } as unknown as World;
  const player = {
    wallet: { getBalance: async () => ({ available: 0, recoverable: 0 }) }, key: KEY, program: PROGRAM,
    sign: async (digest: Uint8Array) => { signed.push(digest); return new Uint8Array(64); },
  } as unknown as Player;
  const open = (unaudited = false) => new Game(keepWorld, player, {} as never, Promise.resolve(false), UNCHECKED, unaudited, { url: "http://executor.test" });
  const h: Hero = { ...egg(serialOf(0n, 8n), DRAND.round), state: { ...eggState(serialOf(0n, 8n), 0n), mode: Mode.IDLE } };
  const evolved = (epoch: bigint, seq: bigint): Hero => ({ ...h, state: { ...h.state, epoch, seq } });
  const waitFor = async (ready: () => boolean) => {
    for (let i = 0; i < 100 && !ready(); i++) await sleep(10);
    assert.ok(ready());
  };
  const expectConsent = async (live: Hero, expected: number) => {
    const savedEpoch = () => {
      const record = [...stored].find(([key]) => key.endsWith(`.${live.serial}`))?.[1];
      return record ? (JSON.parse(record) as { consent: { epoch: number } }).consent.epoch : undefined;
    };
    await waitFor(() => savedEpoch() === Number(live.state.epoch));
    assert.equal(signed.length, expected);
    assert.deepEqual(signed.at(-1), keepDigest({
      worldId: world.worldId, serial: live.serial, epoch: live.state.epoch as bigint, notAfter: BigInt(deadlines.at(-1)!),
    }));
  };

  const unaudited = open(true);
  roster(unaudited, [h]);
  await unaudited.refresh();
  await sleep(10);
  assert.equal(signed.length, 0);

  let g = open();
  const incubating = egg(h.serial + 1n, DRAND.round);
  const visitor = { ...h, serial: h.serial + 2n, sheet: { ...h.sheet, ownerKey: new Uint8Array(32).fill(7) } };
  roster(g, [h, incubating, visitor]);
  await g.refresh();
  await expectConsent(h, 1);

  const practiced = evolved(0n, 1n);
  roster(g, [practiced]);
  await g.refresh();
  await sleep(10);
  await expectConsent(practiced, 1);

  const bumped = evolved(1n, 2n);
  rejectNext = true;
  roster(g, [bumped]);
  await g.refresh();
  await waitFor(() => logged.mock.calls.some(({ arguments: args }) => args[0] === "The executor did not take this consent"));
  assert.equal(deadlines.length, 2);
  clock += 29_000;
  await g.refresh();
  await sleep(10);
  assert.equal(deadlines.length, 2);
  clock += 1_000;
  await g.refresh();
  await expectConsent(bumped, 3);

  roster(g, []);
  await g.refresh();
  const returned = evolved(3n, 4n);
  g = open();
  roster(g, [returned]);
  await g.refresh();
  await expectConsent(returned, 4);

  const hatched = { ...incubating, state: { ...incubating.state, mode: Mode.IDLE } };
  roster(g, [returned, hatched]);
  await g.refresh();
  await expectConsent(hatched, 5);
});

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
  assert.equal(g.snapshot.problems?.get(h.serial), "Could not get this hero ready");
});

test("a renewal that cannot be built is shown and does not stop the tick", async (t) => {
  serve(t);
  t.mock.method(Date, "now", () => START);
  const g = game({}, false, { ...world, hero: () => { throw new Error(BAIT); } } as World);
  const h = due(4n);
  roster(g, [h]);
  await g.tick();
  await sleep(10);
  assert.equal(g.snapshot.problems?.get(h.serial), "Could not get this hero ready");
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
  assert.equal(g.snapshot.problems?.get(h.serial), "Could not get this hero ready");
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
  assert.equal(g.snapshot.problems?.get(h.serial), "Could not get this hero ready");
  roster(g, [{ ...h, coin: { ...h.coin, txid: "ff".repeat(32), expiresAt: START / 1000 + 86_400 } }]);
  await g.tick();
  assert.equal(g.snapshot.problems?.has(h.serial), false);
});

test("a hero one read lacks stays in the roster for that read, and leaves when the next read lacks it too", async (t) => {
  serve(t);
  t.mock.method(Date, "now", () => START);
  const g = game();
  const h = egg(serialOf(0n, 7n), roundAt(START / 1000 + 86_400, EVMNET));
  roster(g, [h]);
  await g.refresh();
  roster(g, []);
  await g.refresh();
  assert.deepEqual(g.snapshot.heroes.map((x) => x.serial), [h.serial]);
  await g.refresh();
  assert.deepEqual(g.snapshot.heroes, []);
});

test("the page renews only heroes the last read listed, not one it keeps showing", async (t) => {
  serve(t);
  let clock = START;
  t.mock.method(Date, "now", () => clock);
  const g = game();
  const h = due(8n);
  roster(g, [h]);
  renewals = 0;
  await g.tick();
  await sleep(10);
  roster(g, []);
  clock += 30_000;
  await g.tick();
  await sleep(10);
  assert.equal(renewals, 1);
  assert.deepEqual(g.snapshot.heroes.map((x) => x.serial), [h.serial]);
});

test("swept heroes stay out of the roster and renew only after their window opens", async (t) => {
  serve(t);
  let clock = START;
  t.mock.method(Date, "now", () => clock);
  const g = game();
  const hero = egg(serialOf(0n, 9n), roundAt(START / 1000 + 86_400, EVMNET), START / 1000 + world.manifest.renewWindow + 1);
  roster(g, [hero]);
  await g.refresh();
  assert.deepEqual(g.snapshot.heroes.map((h) => h.serial), [hero.serial]);

  const swept = { ...hero, coin: { ...hero.coin, isSwept: true } };
  const session = {
    ...swept, serial: serialOf(0n, 10n),
    coin: { ...swept.coin, vout: 1 }, state: { ...swept.state, mode: Mode.SESSION },
  };
  roster(g, [swept, session]);
  const renewed: number[] = [];
  Object.assign(g, { batch: async (_world: unknown, legs: readonly { coin: Coin }[]) => { renewed.push(legs[0]!.coin.vout); return {}; } });
  await g.tick();
  assert.deepEqual(g.snapshot.heroes, []);
  assert.deepEqual(renewed, []);

  clock += 2_000;
  await g.tick();
  assert.deepEqual(g.snapshot.heroes, []);
  assert.deepEqual(renewed, [swept.coin.vout]);

  const ready = { ...hero, coin: { ...hero.coin, txid: PAID, expiresAt: 4_000_000_000 } };
  roster(g, [ready, session]);
  await g.tick();
  assert.deepEqual(g.snapshot.heroes, [ready]);
  assert.deepEqual(renewed, [swept.coin.vout]);
});

const HERO = asset.AssetId.create("aa".repeat(32), 3).toString();
const WILDS = Uint8Array.of(0x51, 0x20, ...new Uint8Array(32).fill(5)), DUEL = Uint8Array.of(0x51, 0x20, ...new Uint8Array(32).fill(6));
const heroScript = (serial: bigint) => Uint8Array.of(0x51, 0x20, ...new Uint8Array(32).fill(Number(serial & 0xffn)));
const keeping = listing({ ...world, assets: { ...world.assets, hero: HERO }, wilds: { pkScript: WILDS }, duel: { pkScript: DUEL }, deathMatch: { pkScript: new Uint8Array(34).fill(8) }, hero: () => ({}), heroScript });
const now = () => Math.floor(Date.now() / 1000);

function entrant(minted: bigint, module: Uint8Array, t: number, length: number, partner = 0n, slot = 0): Hero {
  const serial = serialOf(0n, minted);
  const state = entered({ ...eggState(serial, 0n), mode: Mode.IDLE }, {
    module: module.slice(2), stake: 0n, death: 0n, energy: 0n, length: BigInt(length), terms: new Uint8Array(32), t: BigInt(t),
    value: 330n, seq: 1n, sessionNonce: 1n, sessionId: sessionId(serialOf(0n, 1n), 1n), partner,
  });
  const coin = { txid: "cc".repeat(32), vout: slot, value: 330, script: hex.encode(heroScript(serial)), isSpent: false, isUnrolled: false, arkTxId: "", expiresAt: 4_000_000_000, assets: [{ assetId: HERO, amount: serial.toString() }], commitmentTxids: [] };
  return { serial, slot, coin, sheet: { ...eggSheet(serial, KEY, PROGRAM), genome: gen0Genome(sha256(Uint8Array.of(Number(minted)))) }, state };
}

function holding(heroes: readonly Hero[], rolls: readonly RecordData[]) {
  const packet = (type: number, records: Uint8Array[]) => ({ type: () => type, serialize: () => concatBytes(...records) });
  const tx = new Transaction();
  tx.addInput({ txid: new Uint8Array(32).fill(7), index: 0 });
  for (const h of heroes) tx.addOutput({ script: heroScript(h.serial), amount: 330n });
  tx.addOutput(Extension.create([
    packet(Sheet.type, heroes.map((h) => encode(Sheet, h.sheet))), packet(State.type, heroes.map((h) => encode(State, h.state))),
    packet(Roll.type, rolls.map((r) => encode(Roll, r))),
    asset.Packet.create([asset.AssetGroup.create(asset.AssetId.fromString(HERO), null, [asset.AssetInput.create(0, heroes.reduce((s, h) => s + h.serial, 0n))],
      heroes.map((h, vout) => asset.AssetOutput.create(vout, h.serial)), [])]),
  ]).txOut());
  return { txid: tx.id, psbt: base64.encode(tx.toPSBT()), heroes: heroes.map((h, vout) => ({ ...h, coin: { ...h.coin, txid: tx.id, vout } })) };
}

function submitted(g: Game, refuse = () => false): Spend[] {
  const sent: Spend[] = [];
  Object.assign(g, { submit: async (s: Spend) => { sent.push(s); if (refuse()) throw new Error(`refused: ${BAIT}`); } });
  return sent;
}

test("a hero past its session's deadline is aborted by the page at once, with no read; a refused step is shown until one goes through", async (t) => {
  const urls: string[] = [];
  serve(t, (url) => void urls.push(url));
  const g = game({}, false, keeping);
  const h = entrant(1n, WILDS, now() - 200, 100);
  roster(g, [h]);
  let refuse = true;
  const sent = submitted(g, () => refuse);
  await g.tick();
  assert.match(g.snapshot.problems.get(h.serial) ?? "", /session/i);
  assert.ok(!shown(g.snapshot).includes("Re-enter"));
  refuse = false;
  await g.tick();
  assert.equal(g.snapshot.problems.has(h.serial), false);
  assert.deepEqual(sent.map((s) => [s.legs[0]!.fn, s.legs[0]!.coin]), [["abort", h.coin], ["abort", h.coin]]);
  assert.deepEqual(urls.filter((u) => /virtualTx|outpoints=/.test(u) || [WILDS, DUEL].some((m) => u.includes(hex.encode(m)))), []);
});

test("with a server present, a session whose hero coin is already claimed is left to it", async (t) => {
  const h = entrant(1n, WILDS, now() - 200, 100);
  serve(t, (url) => (url.includes("outpoints=") ? json({ vtxos: [listed(h.coin.txid, { isSpent: true, arkTxid: "dd".repeat(32) })] }) : undefined));
  const g = game({}, true, keeping);
  roster(g, [h]);
  const sent = submitted(g, () => assert.fail("a claimed session is not stepped again"));
  await g.tick();
  assert.deepEqual([sent.length, g.snapshot.problems.has(h.serial)], [0, false]);
});

test("a page whose heroes are in no session asks nothing about sessions", async (t) => {
  const urls: string[] = [];
  serve(t, (url) => void urls.push(url));
  const g = game({}, true, keeping);
  const idle = entrant(1n, DUEL, now(), 3_600);
  roster(g, [{ ...idle, state: cleared(idle.state) }, egg(serialOf(0n, 2n), roundAt(now() + 600, EVMNET))]);
  submitted(g, () => assert.fail("nothing to step"));
  await g.tick();
  assert.deepEqual(urls.filter((u) => /virtualTx|outpoints=/.test(u) || [WILDS, DUEL].some((m) => u.includes(hex.encode(m)))), []);
});

test("a duel with another player's hero: the partner is read from the transaction holding both, and the pair runs in one step", async (t) => {
  const start = now() - 600;
  const pair = [entrant(1n, DUEL, start, 3_600, serialOf(0n, 2n), 0), entrant(2n, DUEL, start, 3_600, serialOf(0n, 1n), 1)] as const;
  const held = holding(pair, revealed(pair, sha256(Uint8Array.of(9))));
  const [mine, theirs] = held.heroes as [Hero, Hero];
  const pool = { outpoint: { txid: "ee".repeat(32), vout: 0 }, amount: "330", script: hex.encode(DUEL), isSpent: false, expiresAt: String(start + 3_600 + 43_200), assets: [] };
  serve(t, (url) => {
    if (url.includes(`/virtualTx/${held.txid}`)) return json({ txs: [held.psbt] });
    if (url.includes(`outpoints=${held.txid}:1`)) return json({ vtxos: [{ ...theirs.coin, outpoint: { txid: held.txid, vout: 1 }, amount: "330", expiresAt: "4000000000" }] });
    if (url.includes(`scripts=${hex.encode(DUEL)}`)) return json({ vtxos: [pool] });
    return undefined;
  });
  for (const heroes of [[mine], [mine, theirs]]) {
    const g = game({}, false, keeping);
    roster(g, heroes);
    const sent = submitted(g);
    await g.tick();
    assert.deepEqual(sent.map((s) => s.legs.map((l) => [l.fn, `${l.coin.txid}:${l.coin.vout}`])), [[["run", "ee".repeat(32) + ":0"], ["obey", `${held.txid}:0`], ["obey", `${held.txid}:1`]]], `${heroes.length} own`);
    assert.equal(g.snapshot.problems.size, 0);
  }
});

test("a decided death match is buried by the page that holds either hero, the winner's or the loser's, with no concession to wait for", async (t) => {
  const DEATH = keeping.deathMatch.pkScript, start = now() - 600;
  const dying = (h: Hero): Hero => ({ ...h, state: { ...h.state, sessionFlags: 1n } });
  const pair: Pair = [dying(entrant(1n, DEATH, start, 3_600, serialOf(0n, 2n), 0)), dying(entrant(2n, DEATH, start, 3_600, serialOf(0n, 1n), 1))];
  const raw = (rolls: readonly RecordData[]) => rolls.map((r) => encode(Roll, r)) as [Uint8Array, Uint8Array];
  let rolls: readonly RecordData[] = revealed(pair, sha256(Uint8Array.of(9)));
  for (let next = DM.nextStep(pair, raw(rolls)); next.fn !== "bury"; next = DM.nextStep(pair, raw(rolls))) {
    assert.ok(next.fn === "run");
    rolls = next.next;
  }
  const held = holding(pair, rolls);
  const loser = DM.loserOf(pair, raw(rolls));
  const pool = { outpoint: { txid: "ee".repeat(32), vout: 0 }, amount: "330", script: hex.encode(DEATH), isSpent: false, expiresAt: String(start + 3_600 + 43_200), assets: [] };
  serve(t, (url) => {
    if (url.includes(`/virtualTx/${held.txid}`)) return json({ txs: [held.psbt] });
    const at = held.heroes.find((h) => url.includes(`outpoints=${held.txid}:${h.coin.vout}`));
    if (at) return json({ vtxos: [{ ...at.coin, outpoint: { txid: held.txid, vout: at.coin.vout }, amount: "330", expiresAt: "4000000000" }] });
    return url.includes(`scripts=${hex.encode(DEATH)}`) ? json({ vtxos: [pool] }) : undefined;
  });
  for (const own of [held.heroes[1 - loser]!, held.heroes[loser]!]) {
    const g = game({}, false, keeping);
    roster(g, [own]);
    const sent = submitted(g);
    await g.tick();
    assert.deepEqual(sent.map((s) => s.legs.map((l) => [l.fn, `${l.coin.txid}:${l.coin.vout}`])), [[
      ["bury", "ee".repeat(32) + ":0"], ...held.heroes.map((h, i) => [i === loser ? "obeyDeath" : "obeyAbsorb", `${held.txid}:${h.coin.vout}`]),
    ]], own === held.heroes[loser] ? "the loser's page" : "the winner's page");
    assert.equal(g.snapshot.problems.size, 0);
  }
});

test("a session hero due for renewal is aborted rather than renewed, and the renewal loop takes it once it is idle", async (t) => {
  serve(t);
  const g = game({}, false, keeping);
  const h = entrant(1n, new Uint8Array(34).fill(7), now(), 3_600);
  const expiring = { ...h, coin: { ...h.coin, expiresAt: now() + 600 } };
  roster(g, [expiring]);
  let renewed = 0;
  Object.assign(g, { batch: async () => { renewed++; return { intentId: "i", events: [], commitmentTxid: "ee".repeat(32) }; } });
  const sent = submitted(g);
  await g.tick();
  await sleep(10);
  assert.deepEqual([sent.map((s) => s.legs[0]!.fn), renewed], [["abort"], 0]);
  roster(g, [{ ...expiring, coin: { ...expiring.coin, txid: "ab".repeat(32) }, state: cleared(expiring.state) }]);
  await g.tick();
  await sleep(10);
  assert.deepEqual([sent.length, renewed], [1, 1]);
});

const LANES = ["5120" + "a0".repeat(32), "5120" + "a1".repeat(32)] as const;
const oneLane = { ...world, manifest: { ...world.manifest, lanes: [{ ...world.manifest.lanes[0]!, script: LANES[0] }] } } as World;
const twoLanes = { ...world, manifest: { ...world.manifest, lanes: [
  { ...world.manifest.lanes[0]!, script: LANES[0] }, { ...world.manifest.lanes[0]!, id: 1n, price: 20_000n, script: LANES[1] },
] } } as World;
const onePrice = { ...twoLanes, manifest: { ...twoLanes.manifest, lanes: twoLanes.manifest.lanes.map((l) => ({ ...l, price: 10_000n })) } } as World;
type Row = { outpoint: { txid: string; vout: number }; isSpent?: boolean; isSwept?: boolean; isUnrolled?: boolean; pending?: boolean };
const unit = (txid: string, script: string, more: object = {}): Row =>
  ({ outpoint: { txid, vout: 0 }, amount: "330", script, isSpent: false, expiresAt: "4000000000", assets: [{ assetId: "ctrl", amount: "1" }], ...more } as Row);
/** As the listing shows a coin a submitted transaction spends. */
const submittedSpend = { isSpent: true, arkTxid: "cc".repeat(32), pending: true };

/** An indexer holding the latest row put for each coin; the offer address holds `offers`. */
function ledger(t: TestContext, offers: object[] = [], other: (url: string) => Response | undefined = () => undefined) {
  const rows = new Map<string, Row>();
  serve(t, (url) => {
    if (url.includes("assetIds=ctrl&pendingOnly=true")) return json({ vtxos: [...rows.values()].filter((r) => r.pending === true) });
    if (url.includes("assetIds=ctrl&renewableOnly=true")) return json({ vtxos: [...rows.values()].filter((r) => !r.isSpent && !r.isUnrolled) });
    const asked = new URL(url, OP).searchParams.getAll("outpoints");
    if (asked.length) return json({ vtxos: [...rows.values()].filter((r) => asked.includes(`${r.outpoint.txid}:${r.outpoint.vout}`)) });
    if (url.includes(`scripts=${OFFER}`)) return json({ vtxos: offers });
    return other(url);
  });
  return (...put: Row[]) => { for (const r of put) rows.set(r.outpoint.txid, r); };
}

test("a lane that closes between refreshes is no longer offered after the next one; a refresh that cannot locate a unit, mid-spend, changes nothing", async (t) => {
  const [a, b, b2] = ["a0", "b0", "b2"].map((x) => x.repeat(32)) as [string, string, string];
  const put = ledger(t);
  const g = game({}, false, twoLanes);
  put(unit(a, LANES[0]), unit(b, LANES[1]));
  await g.refresh();
  assert.deepEqual([g.lane?.id, g.cost, g.closed], [0n, 10_330n, new Set()]);
  put(unit(b, LANES[1], { isSpent: true, arkTxid: "cc".repeat(32) }));
  await g.refresh();
  assert.deepEqual([g.lane?.id, g.closed, g.snapshot.halted], [0n, new Set(), null]);
  put(unit(b2, LANES[1]));
  await g.refresh();
  put(unit(a, LANES[0], { isUnrolled: true }));
  await g.refresh();
  assert.deepEqual([g.lane?.id, g.cost, g.closed], [1n, 20_330n, new Set([0n])]);
});

test("with every lane closed a page with a server registers no offer, and shows NO_LANE for each", async (t) => {
  const registrations: string[] = [];
  serve(t, (url) => {
    if (url.includes(`scripts=${OFFER}`)) return json({ vtxos: [listed(PAID)] });
    if (url === "/api/offers") registrations.push(url);
    return undefined;
  });
  const player = { wallet: { getBalance: async () => ({ available: 50_000, recoverable: 0 }) }, key: KEY, program: PROGRAM } as unknown as Player;
  const g = new Game(world, player, { key: KEY, program: PROGRAM, card: new Uint8Array(64) }, Promise.resolve(true), { ...UNCHECKED, closed: new Set([0n]) });
  await g.tick();
  await g.tick();
  assert.deepEqual({ registrations: registrations.length, lane: g.lane, notice: g.offerNotice(g.snapshot.offers[0]!) }, { registrations: 0, lane: undefined, notice: NO_LANE });
});

test("an offer the server answers 410 for is kept while the page's own check has that lane open, and says nothing false; it is given up on once the page finds every lane of its price closed", async (t) => {
  const [a, b] = ["a0", "b0"].map((x) => x.repeat(32)) as [string, string];
  const registrations: unknown[] = [];
  const put = ledger(t, [listed(PAID)], (url) => {
    if (url !== "/api/offers") return undefined;
    registrations.push(url);
    return json({ error: BAIT }, 410);
  });
  const player = { wallet: { getBalance: async () => ({ available: 50_000, recoverable: 0 }) }, key: KEY, program: PROGRAM } as unknown as Player;
  const g = new Game(twoLanes, player, { key: KEY, program: PROGRAM, card: new Uint8Array(64) }, Promise.resolve(true));
  put(unit(a, LANES[0]), unit(b, LANES[1]));
  await g.tick();
  await g.tick();
  const [paid] = g.snapshot.offers as [Coin];
  const kept = [g.summonable(paid), g.offerNotice(paid)];
  put(unit(a, LANES[0], { isUnrolled: true }));
  await g.refresh();
  assert.deepEqual([kept, [g.summonable(paid), g.offerNotice(paid)]],
    [[true, null], [false, "The 10,000 sat lane is closed and no open lane takes this payment, so take your sats back."]]);
  assert.equal(registrations.length, 1);
});

test("a control unit out of place on two refreshes running halts the page: no summon, breed or payment, the audit's sentence shown, the player's heroes still renewed; once, or with a pass between, stops nothing", async (t) => {
  const [a, b, b2, b3, s1, s2] = ["a0", "b0", "b2", "b3", "51", "52"].map((x) => x.repeat(32)) as [string, string, string, string, string, string];
  const put = ledger(t, [listed(PAID)]);
  t.mock.method(Date, "now", () => START);
  const g = game({ send: async () => assert.fail("paid while halted") }, false, twoLanes);
  const sent = submitted(g);
  roster(g, [due(6n)]);
  let renewed = 0;
  Object.assign(g, { batch: async () => { renewed++; return { intentId: "i", events: [], commitmentTxid: "ee".repeat(32) }; } });
  const state = () => [g.snapshot.halted, g.lane?.id, g.cost];
  put(unit(a, LANES[0]), unit(b, LANES[1]));
  await g.refresh();
  put(unit(b, LANES[1], { isSpent: true }), unit(s1, OFFER));
  await g.refresh();
  assert.deepEqual(state(), [null, 0n, 10_330n]);
  put(unit(s1, OFFER, { isSpent: true }), unit(b2, LANES[1]));
  await g.refresh();
  put(unit(b2, LANES[1], { isSpent: true }), unit(s2, OFFER));
  await g.refresh();
  assert.deepEqual(state(), [null, 0n, 10_330n]);
  await g.tick();
  const halted = "audit failed: 4 every unspent HERO_CTRL coin sits at a lane, one per lane";
  assert.deepEqual([...state(), sent.length, renewed], [halted, undefined, undefined, 0, 1]);
  await assert.rejects(g.pay());
  put(unit(s2, OFFER, { isSpent: true }), unit(b3, LANES[1]));
  await g.refresh();
  assert.deepEqual(state(), [null, 0n, 10_330n]);
});

test("an offer the server refused for a lane closed since stays summonable, on that lane while the page's check has it open and on the open lane of its price once it closes", async (t) => {
  const [a, b] = ["a0", "b0"].map((x) => x.repeat(32)) as [string, string];
  const put = ledger(t, [listed(PAID)], (url) => (url === "/api/offers" ? json({ error: BAIT }, 410) : undefined));
  const player = { wallet: { getBalance: async () => ({ available: 50_000, recoverable: 0 }) }, key: KEY, program: PROGRAM } as unknown as Player;
  const g = new Game(onePrice, player, { key: KEY, program: PROGRAM, card: new Uint8Array(64) }, Promise.resolve(true));
  put(unit(a, LANES[0]), unit(b, LANES[1]));
  await g.tick();
  await g.tick();
  const paid = g.snapshot.offers[0]!;
  const state = () => [g.lane?.id, g.summonable(paid), g.offerNotice(paid)];
  const refused = state();
  put(unit(a, LANES[0], { isUnrolled: true }));
  await g.refresh();
  assert.deepEqual([refused, state()], [[0n, true, null], [1n, true, null]]);
});

test("a lane whose control coin a submitted transaction spends is not summoned on, and the payment in flight keeps its place, its words and its tries", async (t) => {
  const put = ledger(t, [listed(PAID)]);
  const g = game({}, false, oneLane);
  const sent = submitted(g);
  put(unit("a0".repeat(32), LANES[0], submittedSpend));
  for (let i = 0; i < 6; i++) await g.tick();
  const paid = g.snapshot.offers[0]!;
  assert.deepEqual([g.busy, g.closed, g.lane, g.snapshot.halted], [new Set([0n]), new Set(), undefined, null]);
  assert.deepEqual([g.summonable(paid), g.offerNotice(paid), g.inFlight(g.snapshot), sent.length], [true, null, true, 0]);
});

test("a lane coin the listing shows swept reads busy too, and the page summons the payment on the free lane of its price", async (t) => {
  const [a, b] = ["a0", "b0"].map((x) => x.repeat(32)) as [string, string];
  const put = ledger(t, [listed(PAID)]);
  const g = game({}, false, onePrice);
  put(unit(a, LANES[0], { isSwept: true }), unit(b, LANES[1]));
  await g.refresh();
  assert.deepEqual([g.busy, g.closed, g.lane?.id], [new Set([0n]), new Set(), 1n]);
  put(unit(a, LANES[0], submittedSpend));
  await g.refresh();
  assert.deepEqual([g.busy, g.lane?.id], [new Set([0n]), 1n]);
});

test("a lane a submitted transaction spends is the busy lane until its next coin is listed, and no lane is busy on a halted page or an unaudited world", async (t) => {
  const [a, a2] = ["a0", "a2"].map((x) => x.repeat(32)) as [string, string];
  const put = ledger(t);
  const g = game({}, false, oneLane);
  put(unit(a, LANES[0], submittedSpend));
  await g.refresh();
  const inFlight = [g.lane?.id, g.busyLane?.id];
  put(unit(a, LANES[0], { isSpent: true }), unit(a2, LANES[0]));
  await g.refresh();
  assert.deepEqual([inFlight, [g.lane?.id, g.busyLane?.id]], [[undefined, 0n], [0n, undefined]]);
  const busy = { live: { ...UNCHECKED, busy: new Set([0n]) } };
  const halted = game({}, false, oneLane), unaudited = game({}, false, oneLane, undefined, true);
  Object.assign(halted, busy, { snap: { ...halted.snapshot, halted: "audit failed" } });
  Object.assign(unaudited, busy);
  assert.deepEqual([halted.busyLane, unaudited.busyLane], [undefined, undefined]);
});

test("with no free lane a page says every lane is closed only when every lane is, and that none takes a payment just now while one is busy", () => {
  const busy = game({}, false, oneLane), closed = game({}, false, oneLane, new Set([0n]));
  Object.assign(busy, { live: { ...UNCHECKED, busy: new Set([0n]) } });
  assert.deepEqual([busy.lane, busy.noLane(NO_LANE), busy.noLane(NO_BREED)], [undefined, LANE_BUSY, LANE_BUSY]);
  assert.deepEqual([closed.lane, closed.noLane(NO_LANE), closed.noLane(NO_BREED)], [undefined, NO_LANE, NO_BREED]);
});

/** The full listing of a control asset, which an operator answers with rows its filtered listings leave out. */
function everyCoin(rows: () => Row[]) {
  const asked: string[] = [];
  return { asked, other: (url: string) => (url.includes("assetIds=ctrl&page.") ? (asked.push(url), json({ vtxos: rows() })) : undefined) };
}

test("a unit not located on three checks running is read from every coin that held it, and a stray there halts the page", async (t) => {
  const [a, b] = ["a0", "e0"].map((x) => x.repeat(32)) as [string, string];
  const full = everyCoin(() => [unit(b, OFFER)]);
  const put = ledger(t, [], full.other);
  const g = game({}, false, oneLane);
  put(unit(a, LANES[0]));
  await g.refresh();
  put(unit(a, LANES[0], { isSpent: true, arkTxid: "cc".repeat(32) }));
  await g.refresh();
  await g.refresh();
  assert.deepEqual([full.asked.length, g.snapshot.halted], [0, null]);
  await g.refresh();
  assert.deepEqual([full.asked.length, g.snapshot.halted], [1, null]);
  await g.refresh();
  assert.deepEqual([full.asked.length, g.snapshot.halted], [2, "audit failed: 4 every unspent HERO_CTRL coin sits at a lane, one per lane"]);
});

test("a unit located again by the third check reads no full listing, and the count starts over", async (t) => {
  const [a, a2] = ["a0", "a2"].map((x) => x.repeat(32)) as [string, string];
  const full = everyCoin(() => assert.fail("a located unit read the full listing"));
  const put = ledger(t, [], full.other);
  const g = game({}, false, oneLane);
  put(unit(a, LANES[0]));
  await g.refresh();
  put(unit(a, LANES[0], { isSpent: true, arkTxid: "cc".repeat(32) }));
  await g.refresh();
  await g.refresh();
  put(unit(a2, LANES[0]));
  for (let i = 0; i < 4; i++) await g.refresh();
  assert.deepEqual([full.asked.length, g.lane?.id, g.snapshot.halted], [0, 0n, null]);
});

test("a world that failed its audit opens the player's wallet: its balance and payments in flight are read, nothing is summoned, no check of the world runs, and the sats go back", async (t) => {
  const put = ledger(t, [listed(PAID)]);
  const g = game({ send: async () => assert.fail("paid in a world that failed its audit") }, false, oneLane, undefined, true);
  const sent = submitted(g);
  put(unit("a0".repeat(32), LANES[0]), unit("e0".repeat(32), OFFER));
  for (let i = 0; i < 3; i++) await g.tick();
  const paid = g.snapshot.offers[0]!;
  assert.deepEqual([g.lane, g.snapshot.balance, g.snapshot.offers.length, sent.length], [undefined, 50_000, 1, 0]);
  assert.equal(g.snapshot.halted, null);
  await assert.rejects(g.pay());
  await g.cancel(paid);
  assert.deepEqual(sent.map((s) => s.legs.map((l) => l.fn)), [["cancel"]]);
});
