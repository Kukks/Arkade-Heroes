import { test } from "node:test";
import assert from "node:assert/strict";
import { schnorr } from "@noble/curves/secp256k1.js";
import { hex } from "@scure/base";
import { CSVMultisigTapscript, arkade } from "@arkade-os/sdk";
import { Mode, Sheet, State, encode } from "@arkade/packet-state";
import readerArtifact from "../../test/artifacts/reader.json" with { type: "json" };
import {
  RenewFirst, attest, attestHash, bidFunding, bump, buy, cancelBid, checkEntryLife, deposit, dueForRenewal, laneNearFloor, moduleStep, offerNearFloor, readerOutpoint, retire, stash,
  stashFunding, summon, train, transfer, unstash, withdraw, type Spend,
} from "./actions.ts";
import { p2tr } from "./address.ts";
import { planManifest } from "./genesis.ts";
import { CARRIER, FUND_FLOOR, LANE_FLOOR, MAX_SESSION, OFFER_FLOOR, PURSE_CAP, bidTerms, cleared, eggSheet, eggState, serialOf, transferred } from "./kernel.ts";
import type { Coin, Hero } from "./ledger.ts";
import { SIG, type Leg } from "./tx.ts";
import { assetArg, assetIds, functionHash, openWorld, type Deps, type World } from "./world.ts";

const key = schnorr.getPublicKey(new Uint8Array(32).fill(1));
const deps: Deps = {
  operator: { getInfo: async () => ({
    signerPubkey: "02" + hex.encode(key), network: "regtest", unilateralExitDelay: 10n,
    checkpointTapscript: hex.encode(CSVMultisigTapscript.encode({ timelock: { type: "blocks", value: 10n }, pubkeys: [key] }).script),
  }) } as Deps["operator"],
  indexer: {} as Deps["indexer"],
};
const offlineWorld = async () =>
  openWorld(await planManifest(deps, "http://operator", "41".repeat(32), key, [{ seqSupply: 2n, gen0: 2n, treasury: key, price: 10_000n }], 43_200, { trophy: "ab".repeat(32) + "0000", stockWindow: 50_400 }), deps);
const coin = (script: Uint8Array, value: number, assets: [string, bigint][]) => ({
  txid: "aa".repeat(32), vout: 1, value, script: hex.encode(script), isSpent: false, isUnrolled: false, arkTxId: "", expiresAt: Math.floor(Date.now() / 1000) + 86_016, commitmentTxids: [],
  assets: assets.map(([assetId, n]) => ({ assetId, amount: String(n) })),
});
const idleHero = (world: World, serial = serialOf(0n, 1n)): Hero => ({
  serial, slot: 0, coin: coin(world.heroScript(serial), 5_330, [[world.assets.hero, serial]]), sheet: eggSheet(serial, key, key), state: { ...eggState(serial, 0n), mode: Mode.IDLE },
});

test("a hero is due for renewal once its coin expires within the world's window", () => {
  const now = 1_800_000_000;
  const world = { manifest: { renewWindow: 43_200 } };
  const due = (expiresAt: number, t = now) => dueForRenewal(world, { expiresAt }, t);
  assert.equal(due(now + 86_000), false);
  assert.equal(due(now + world.manifest.renewWindow), false);
  assert.equal(due(now + world.manifest.renewWindow - 1), true);
  assert.equal(due(now + 86_000, now * 1000), true, "a millisecond clock would renew every hero");
  assert.equal(dueForRenewal({ manifest: { ...world.manifest, renewWindow: 86_400 } }, { expiresAt: now + 86_000 }, now), true);
});

test("a coin whose expiry is unknown is due for renewal", () => {
  assert.equal(dueForRenewal({ manifest: { renewWindow: 43_200 } }, { expiresAt: undefined }, 1_800_000_000), true);
});

test("an entry needs the hero's coin to outlive the session's deadline by MAX_SESSION and the renewal window", () => {
  const world = { manifest: { renewWindow: 43_200 } }, deadline = 1_800_000_000n;
  const bound = Number(deadline + MAX_SESSION) + 43_200;
  const hero = (expiresAt: number | undefined) => ({ serial: 7n, coin: { ...coin(Uint8Array.of(0x51), 5_330, []), expiresAt } });
  assert.doesNotThrow(() => checkEntryLife(world, hero(bound), deadline));
  for (const e of [bound - 1, undefined]) {
    assert.throws(() => checkEntryLife(world, hero(e), deadline), (err) => err instanceof RenewFirst && err.serial === 7n && err.message === "Renew this hero first");
  }
});

test("a deposit of a Fund coin carrying units refuses the coin", async () => {
  const world = await offlineWorld();
  const fund = coin(world.fund(key).pkScript, Number(CARRIER), [[Object.values(assetIds("42".repeat(32)))[1]!, 10n]]);
  assert.throws(() => deposit(world, idleHero(world), { fund, notAfter: 1n, sig: new Uint8Array(64) }), /carries assets/);
});

test("deposit and stash refuse a Fund coin within FUND_FLOOR plus a minute of expiry, or of unknown expiry", async () => {
  const world = await offlineWorld();
  const now = 1_800_000_000, hero = idleHero(world), gem = Object.values(assetIds("42".repeat(32)))[1]!;
  const fund = (left: number | undefined, assets: [string, bigint][]) => ({ ...coin(world.fund(key).pkScript, 330, assets), expiresAt: left === undefined ? undefined : now + left });
  const signed = { notAfter: 1n, sig: new Uint8Array(64) };
  for (const left of [FUND_FLOOR + 60, undefined]) {
    assert.throws(() => deposit(world, hero, { fund: fund(left, []), ...signed }, now), /too near its expiry/);
    assert.throws(() => stash(world, hero, { fund: fund(left, [[gem, 1n]]), ...signed }, now), /too near its expiry/);
  }
  assert.doesNotThrow(() => deposit(world, hero, { fund: fund(FUND_FLOOR + 61, []), ...signed }, now));
  assert.doesNotThrow(() => stash(world, hero, { fund: fund(FUND_FLOOR + 61, [[gem, 1n]]), ...signed }, now));
});

test("a summon skips an offer within OFFER_FLOOR plus a minute of expiry or of unknown expiry, and a lane within LANE_FLOOR plus a minute", () => {
  const now = 1_800_000_000;
  const at = (left?: number) => ({ expiresAt: left === undefined ? undefined : now + left });
  assert.deepEqual([offerNearFloor(at(OFFER_FLOOR + 60), now), offerNearFloor(at(OFFER_FLOOR + 61), now), offerNearFloor(at(), now)], [true, false, true]);
  assert.deepEqual([laneNearFloor(at(LANE_FLOOR + 60), now), laneNearFloor(at(LANE_FLOOR + 61), now), laneNearFloor(at(), now)], [true, false, false]);
});

test("a summon that takes a lane's last SEQ or GEN0 unit burns it, leaving that asset's output entry out", async () => {
  const world = await offlineWorld();
  const { heroCtrl, seq, gen0 } = world.assets;
  const offer = coin(world.offer(key, key).pkScript, 10_330, []);
  const groups = (seqNow: bigint, gen0Now: bigint) => {
    const lane = coin(world.lane(0n).pkScript, 2_000, [[heroCtrl, 1n], [seq, seqNow], [gen0, gen0Now]]);
    const { assets } = summon(world, { lane, offer, owner: { key, program: key, card: new Uint8Array(64) }, round: 1 }).spec;
    return [seq, gen0].map((id) => assets?.find((a) => a.assetId === id));
  };
  assert.deepEqual(groups(1n, 1n), [
    { assetId: seq, inputs: [{ vin: 0, amount: 1n }], outputs: [] },
    { assetId: gen0, inputs: [{ vin: 0, amount: 1n }], outputs: [] },
  ]);
  assert.deepEqual(groups(2n, 1n).map((g) => g?.outputs), [[{ vout: 1, amount: 1n }], []]);
  assert.deepEqual(groups(1n, 5n).map((g) => g?.outputs), [[], [{ vout: 1, amount: 4n }]]);
});

test("a death step pays the dying hero to its owner without its HERO units and records only the survivor, cleared unasked", () => {
  const [HERO, BAG] = ["aa".repeat(34), "bb".repeat(34)];
  const world = { assets: { hero: HERO }, hero: (serial: bigint) => ({ serial }), heroScript: () => Uint8Array.of(0x51) } as unknown as World;
  const coin: Coin = { txid: "00".repeat(32), vout: 0, value: 5_330, script: "", isSpent: false, isUnrolled: false, arkTxId: "", expiresAt: 0, assets: [], commitmentTxids: [] };
  const program = new Uint8Array(32).fill(7);
  const hero = (serial: bigint, slot: number, assets: Coin["assets"]): Hero =>
    ({ serial, slot, coin: { ...coin, assets }, sheet: eggSheet(serial, new Uint8Array(32), program), state: eggState(serial, 0n) });
  const a = hero(11n, 0, [{ assetId: HERO, amount: "11" }]);
  const b = hero(12n, 1, [{ assetId: HERO, amount: "12" }, { assetId: BAG, amount: "5" }]);
  const sheet = { ...a.sheet, genome: new Uint8Array(32).fill(3) };
  const extra = Uint8Array.of(1);
  const { legs, spec } = moduleStep(world, { coin, fn: "step" } as unknown as Leg,
    { outputs: [{ script: Uint8Array.of(0x52), amount: 330n }], packets: { 80: extra } },
    [{ hero: a, fn: "obeyAbsorb", sheet }, { hero: b, fn: "obeyDeath" }]);
  assert.deepEqual(legs.map((l) => [l.fn, l.args]), [["step", undefined], ["obeyAbsorb", [2n, 0n, 1n]], ["obeyDeath", [1n, 1n, 0n]]]);
  assert.deepEqual(spec.outputs.slice(1), [{ script: Uint8Array.of(0x51), amount: 5_330n }, { script: p2tr(program), amount: 5_330n }]);
  assert.deepEqual(spec.assets, [
    { assetId: HERO, inputs: [{ vin: 1, amount: 11n }, { vin: 2, amount: 12n }], outputs: [{ vout: 1, amount: 11n }] },
    { assetId: BAG, inputs: [{ vin: 2, amount: 5n }], outputs: [{ vout: 2, amount: 5n }] },
  ]);
  assert.deepEqual(spec.packets, { [Sheet.type]: encode(Sheet, sheet), [State.type]: encode(State, cleared(a.state)), 80: extra });
  assert.throws(() => moduleStep(world, legs[0]!, spec, [{ hero: b, fn: "obeyDeath" }], [a.state]), /one roll per living hero/);
});

test("the owner's five signed actions are act legs: the signed code, then every field the action does not use empty", () => {
  const world = { hero: (serial: bigint) => ({ serial }), heroScript: () => Uint8Array.of(0x51), fund: () => ({}) } as unknown as World;
  const coin: Coin = { txid: "00".repeat(32), vout: 0, value: 5_330, script: "", isSpent: false, isUnrolled: false, arkTxId: "", expiresAt: 0, assets: [], commitmentTxids: [] };
  const [key, program, to] = [1, 2, 3].map((n) => new Uint8Array(32).fill(n)) as [Uint8Array, Uint8Array, Uint8Array];
  const [card, sig] = [new Uint8Array(64).fill(4), new Uint8Array(64).fill(5)];
  const hero: Hero = { serial: 11n, slot: 1, coin, sheet: eggSheet(11n, key, program), state: { ...eggState(11n, 0n), mode: Mode.IDLE } };
  const leg = ({ legs }: Spend) => [legs.length, legs[0]!.fn, legs[0]!.args];
  const none = new Uint8Array(0), zero32 = new Uint8Array(32), t = 1_800_000_000n;
  assert.deepEqual(leg(transfer(world, hero, { to: { key, program, card }, notAfter: 9n, ownerSig: sig })),
    [1, "act", [1n, 1n, key, program, card, 0n, zero32, 0n, 0n, 9n, sig]]);
  assert.deepEqual(leg(withdraw(world, hero, { amount: 400n, toProgram: to, notAfter: 9n, sig })), [1, "act", [2n, 1n, none, none, none, 400n, to, 0n, 0n, 9n, sig]]);
  assert.deepEqual(leg(deposit(world, hero, { fund: { ...coin, expiresAt: 86_016 }, notAfter: 9n, sig }, 0)), [2, "act", [3n, 1n, none, none, none, 0n, zero32, 0n, 0n, 9n, sig]]);
  assert.deepEqual(leg(train(world, hero, { energy: 7n, t, notAfter: 9n, sig })), [1, "act", [4n, 1n, none, none, none, 0n, zero32, 7n, t, 9n, sig]]);
  assert.deepEqual(leg(bump(world, hero, { notAfter: 9n, sig })), [1, "act", [5n, 1n, none, none, none, 0n, zero32, 0n, 0n, 9n, sig]]);
});

test("a retire burns the hero's HERO and pays its whole value to one program; attest keeps the coin and moves only seq", async () => {
  const world = await offlineWorld();
  const serial = serialOf(0n, 3n), payout = new Uint8Array(32).fill(7), signed = { notAfter: 1_900_000_000n, sig: new Uint8Array(64) };
  const state = { ...eggState(serial, 0n), mode: Mode.IDLE, seq: 4n };
  const hero = { serial, slot: 0, coin: coin(world.heroScript(serial), 5_000, [[world.assets.hero, serial]]), sheet: eggSheet(serial, key, key), state };

  const r = retire(world, hero, { payout, ...signed });
  assert.deepEqual(r.legs.map((l) => l.args), [[0n, new Uint8Array(32), 0n, payout, signed.notAfter, signed.sig]]);
  assert.deepEqual(r.spec, {
    outputs: [{ script: p2tr(payout), amount: 5_000n }],
    assets: [{ assetId: world.assets.hero, inputs: [{ vin: 0, amount: serial }], outputs: [] }],
  });
  const bagged = { ...hero, coin: coin(world.heroScript(serial), 5_000, [[world.assets.hero, serial], [world.assets.seq, 1n]]) };
  assert.throws(() => retire(world, bagged, { payout, ...signed }), /bag empty/);
  assert.throws(() => retire(world, { ...hero, state: { ...state, mode: Mode.SESSION } }, { payout, ...signed }), /hero idle/);

  assert.ok(arkade.isCompilerArtifact(readerArtifact));
  const contract = world.client.contract(arkade.programFromArtifact(readerArtifact), { attestHash: attestHash(world, serial), minXp: 0n });
  const reader = { coin: coin(contract.pkScript, 2_000, []), contract, fn: "admit", args: [0n] };
  const readerSpec = { outputs: [{ script: contract.pkScript, amount: 2_000n }] }, now = 1_800_000_000;
  const expiring = (left: number) => ({ ...reader, coin: { ...reader.coin, expiresAt: now + left } });
  assert.throws(() => attest(world, hero, expiring(43_199), readerSpec, signed, now), /reader coin expires within the hero's renewal window/);
  assert.doesNotThrow(() => attest(world, hero, expiring(43_200), readerSpec, signed, now));
  assert.notDeepEqual(readerOutpoint(world, reader), readerOutpoint(world, { ...reader, coin: { ...reader.coin, vout: 2 } }));
  const a = attest(world, hero, reader, readerSpec, signed);
  assert.deepEqual(functionHash(a.legs[0]!.contract, a.legs[0]!.fn), attestHash(world, serial));
  assert.deepEqual(a.legs[0]!.args, [0n, functionHash(contract, "admit"), 1n, signed.notAfter, signed.sig]);
  assert.equal(a.legs[1], reader);
  assert.deepEqual(a.spec.outputs, [{ script: world.heroScript(serial), amount: 5_000n }, { script: contract.pkScript, amount: 2_000n }]);
  assert.deepEqual(a.spec.assets, [{ assetId: world.assets.hero, inputs: [{ vin: 0, amount: serial }], outputs: [{ vout: 0, amount: serial }] }]);
  assert.deepEqual(a.spec.packets, { [Sheet.type]: encode(Sheet, hero.sheet), [State.type]: encode(State, { ...state, seq: 5n }) });
});

test("a summon refuses a lane with no SEQ or no GEN0 left before it builds a spend", async () => {
  const world = await offlineWorld();
  const { heroCtrl, seq, gen0 } = world.assets;
  const offer = coin(world.offer(key, key).pkScript, 10_330, []);
  const cases: [[string, bigint], string][] = [[[gen0, 2n], "SEQ"], [[seq, 2n], "GEN0"]];
  for (const [held, gone] of cases) {
    const lane = coin(world.lane(0n).pkScript, 2_000, [[heroCtrl, 1n], held]);
    assert.throws(() => summon(world, { lane, offer, owner: { key, program: key, card: new Uint8Array(64) }, round: 1 }), new RegExp(`lane 0 is empty: no ${gone} left`));
  }
});

test("stash and unstash are act legs that reroute only the named kind, and refuse what the scripts refuse", async () => {
  const world = await offlineWorld();
  const serial = serialOf(0n, 1n);
  const kinds = [...Object.values(assetIds("42".repeat(32))), ...Object.values(assetIds("43".repeat(32)))];
  const [gem, other] = kinds as [string, string];
  const hero = (value: number, bag: [string, bigint][]): Hero => ({
    serial, slot: 0, coin: coin(world.heroScript(serial), value, [[world.assets.hero, serial], ...bag]),
    sheet: eggSheet(serial, key, key), state: { ...eggState(serial, 0n), mode: Mode.IDLE },
  });
  const group = (s: Spend, id: string) => s.spec.assets?.find((g) => g.assetId === id);
  const fund = (assets: [string, bigint][]) => coin(world.fund(key).pkScript, 330, assets);
  const signed = { notAfter: 1n, sig: new Uint8Array(64) };
  const none = new Uint8Array(0), zero32 = new Uint8Array(32);

  const empty = hero(5_330, []);
  assert.deepEqual(stashFunding(world, empty, gem, 10n), { address: world.fund(key).address, amount: CARRIER, assets: [{ assetId: gem, amount: 10n }] });
  assert.throws(() => stashFunding(world, empty, world.assets.hero, 1n), /not the hero asset/);
  assert.throws(() => stashFunding(world, empty, gem, 0n), /at least one unit/);
  assert.throws(() => stashFunding(world, hero(Number(PURSE_CAP) + 1, []), gem, 1n), /within the purse cap/);
  stashFunding(world, hero(Number(PURSE_CAP), []), gem, 1n);
  const six = hero(5_330, kinds.slice(1, 7).map((id): [string, bigint] => [id, 1n]));
  assert.throws(() => stashFunding(world, six, gem, 1n), /at most six kinds/);
  stashFunding(world, six, kinds[1]!, 1n);

  const into = stash(world, empty, { fund: fund([[gem, 10n]]), ...signed });
  assert.deepEqual(into.legs.map((l) => [l.fn, l.args]), [["act", [6n, 0n, none, none, none, 0n, zero32, 0n, 0n, 1n, signed.sig]], ["deposit", [0n]]]);
  assert.deepEqual(into.spec.outputs, [{ script: world.heroScript(serial), amount: 5_660n }]);
  assert.deepEqual(into.spec.assets, [
    { assetId: world.assets.hero, inputs: [{ vin: 0, amount: serial }], outputs: [{ vout: 0, amount: serial }] },
    { assetId: gem, inputs: [{ vin: 1, amount: 10n }], outputs: [{ vout: 0, amount: 10n }] },
  ]);
  const topUp = stash(world, hero(5_330, [[gem, 5n], [other, 3n]]), { fund: fund([[gem, 10n]]), ...signed });
  assert.deepEqual(group(topUp, gem), { assetId: gem, inputs: [{ vin: 0, amount: 5n }, { vin: 1, amount: 10n }], outputs: [{ vout: 0, amount: 15n }] });
  assert.deepEqual(group(topUp, other), { assetId: other, inputs: [{ vin: 0, amount: 3n }], outputs: [{ vout: 0, amount: 3n }] });
  assert.throws(() => stash(world, empty, { fund: fund([]), ...signed }), /one asset/);
  assert.throws(() => stash(world, empty, { fund: fund([[gem, 1n], [other, 1n]]), ...signed }), /one asset/);

  const full = hero(5_330, [[gem, 10n], [other, 3n]]);
  const pay = { assetId: gem, amount: 4n, toProgram: key, ...signed };
  const out = unstash(world, full, pay);
  const { txid, gidx } = assetArg(gem);
  assert.deepEqual(out.legs.map((l) => [l.fn, l.args]), [["act", [7n, 0n, txid, none, none, 4n, key, gidx, 0n, 1n, signed.sig]]]);
  assert.deepEqual(out.spec.outputs, [{ script: world.heroScript(serial), amount: 5_000n }, { script: p2tr(key), amount: CARRIER }]);
  assert.deepEqual(group(out, gem), { assetId: gem, inputs: [{ vin: 0, amount: 10n }], outputs: [{ vout: 0, amount: 6n }, { vout: 1, amount: 4n }] });
  assert.deepEqual(group(out, other), { assetId: other, inputs: [{ vin: 0, amount: 3n }], outputs: [{ vout: 0, amount: 3n }] });
  assert.deepEqual(group(unstash(world, full, { ...pay, amount: 10n }), gem)?.outputs, [{ vout: 1, amount: 10n }]);
  assert.throws(() => unstash(world, full, { ...pay, assetId: world.assets.hero }), /not the hero asset/);
  for (const amount of [0n, 11n]) assert.throws(() => unstash(world, full, { ...pay, amount }), /bag gives the units/);
  assert.throws(() => unstash(world, hero(659, [[gem, 10n]]), pay), /purse pays the carrier/);
  assert.equal(unstash(world, hero(660, [[gem, 10n]]), pay).spec.outputs[0]?.amount, CARRIER);
});

test("a sale is the hero's act with code 10 beside the bid's buy at the hero's slot: the hero continues to the buyer, the price goes to the seller and the rest back", async () => {
  const world = await offlineWorld();
  const hero = idleHero(world);
  const [buyerKey, buyerProgram] = [7, 8].map((n) => schnorr.getPublicKey(new Uint8Array(32).fill(n))) as [Uint8Array, Uint8Array];
  const terms = { serial: hero.serial, maxPrice: 50_000n, notAfter: 1_900_000_000n, buyer: { key: buyerKey, program: buyerProgram, card: new Uint8Array(64).fill(9) } };
  const offer = world.buyOffer(bidTerms(hero.serial, 50_000n, 1_900_000_000n), buyerKey, buyerProgram);
  assert.deepEqual(bidFunding(world, terms), { address: offer.address, amount: 50_330n });
  const gem = Object.values(assetIds("42".repeat(32)))[1]!;
  const listing = { price: 40_000n, notAfter: 1_850_000_000n, sig: new Uint8Array(64).fill(5) };
  const s = buy(world, hero, listing, { coin: coin(offer.pkScript, 60_000, [[gem, 2n]]), terms });
  assert.deepEqual(s.legs.map((l) => [l.fn, l.args]), [
    ["act", [10n, 0n, buyerKey, buyerProgram, terms.buyer.card, 40_000n, new Uint8Array(32), 50_000n, 1_900_000_000n, 1_850_000_000n, listing.sig]],
    ["buy", [0n]],
  ]);
  assert.equal(s.legs[1]!.contract.address, offer.address);
  assert.deepEqual(s.spec.outputs, [
    { script: world.heroScript(hero.serial), amount: 5_330n }, { script: p2tr(key), amount: 40_000n }, { script: p2tr(buyerProgram), amount: 20_000n },
  ]);
  assert.deepEqual(s.spec.assets, [
    { assetId: gem, inputs: [{ vin: 1, amount: 2n }], outputs: [{ vout: 2, amount: 2n }] },
    { assetId: world.assets.hero, inputs: [{ vin: 0, amount: hero.serial }], outputs: [{ vout: 0, amount: hero.serial }] },
  ]);
  const next = transferred(hero.sheet, hero.state, buyerKey, buyerProgram);
  assert.deepEqual([next.state.epoch, next.state.seq], [(hero.state.epoch as bigint) + 1n, (hero.state.seq as bigint) + 1n]);
  assert.deepEqual(s.spec.packets, { [Sheet.type]: encode(Sheet, next.sheet), [State.type]: encode(State, next.state) });
});

test("a sale refuses a bid for another hero, a price over its maximum, change under the carrier, a hero due for renewal and a bid coin within the renewal window; a cancelled bid goes back whole", async () => {
  const world = await offlineWorld();
  const now = 1_800_000_000;
  const hero = { ...idleHero(world), coin: { ...idleHero(world).coin, expiresAt: now + 43_200 } };
  const terms = { serial: hero.serial, maxPrice: 50_000n, notAfter: 1_900_000_000n, buyer: { key, program: key, card: new Uint8Array(64) } };
  const at = world.buyOffer(bidTerms(hero.serial, 50_000n, 1_900_000_000n), key, key).pkScript;
  const bid = (value: number, left = 43_200) => ({ ...coin(at, value, []), expiresAt: now + left });
  const listing = { price: 40_000n, notAfter: 1_850_000_000n, sig: new Uint8Array(64) };
  assert.doesNotThrow(() => buy(world, hero, listing, { coin: bid(40_330), terms }, now));
  assert.throws(() => buy(world, hero, listing, { coin: bid(50_330), terms: { ...terms, serial: hero.serial + 1n } }, now), /^Error: a bid for another hero$/);
  assert.throws(() => buy(world, hero, { ...listing, price: 50_001n }, { coin: bid(60_000), terms }, now), /the bid covers the price/);
  assert.throws(() => buy(world, hero, listing, { coin: bid(40_329), terms }, now), /the bid holds the price and a carrier/);
  assert.throws(() => buy(world, { ...hero, coin: { ...hero.coin, expiresAt: now + 43_199 } }, listing, { coin: bid(50_330), terms }, now), RenewFirst);
  assert.throws(() => buy(world, hero, listing, { coin: bid(50_330, 43_199), terms }, now), /the bid coin expires within the hero's renewal window/);
  const gem = Object.values(assetIds("42".repeat(32)))[1]!;
  const sign = async () => new Uint8Array(64);
  const back = cancelBid(world, { ...bid(50_330), assets: [{ assetId: gem, amount: "2" }] }, terms, sign);
  assert.deepEqual(back.legs.map((l) => [l.contract.address, l.fn, l.args, l.signer]), [[world.buyOffer(bidTerms(hero.serial, 50_000n, 1_900_000_000n), key, key).address, "cancel", [SIG], sign]]);
  assert.deepEqual(back.spec, { outputs: [{ script: p2tr(key), amount: 50_330n }], assets: [{ assetId: gem, inputs: [{ vin: 0, amount: 2n }], outputs: [{ vout: 0, amount: 2n }] }] });
});
