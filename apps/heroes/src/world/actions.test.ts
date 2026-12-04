import { test } from "node:test";
import assert from "node:assert/strict";
import { schnorr } from "@noble/curves/secp256k1.js";
import { hex } from "@scure/base";
import { CSVMultisigTapscript, arkade } from "@arkade-os/sdk";
import { Mode, Sheet, State, encode } from "@arkade/packet-state";
import readerArtifact from "../../test/artifacts/reader.json" with { type: "json" };
import { attest, attestHash, bump, deposit, dueForRenewal, moduleStep, retire, summon, train, transfer, withdraw, type Spend } from "./actions.ts";
import { p2tr } from "./address.ts";
import { planManifest } from "./genesis.ts";
import { eggSheet, eggState, serialOf } from "./kernel.ts";
import type { Coin, Hero } from "./ledger.ts";
import type { Leg } from "./tx.ts";
import { functionHash, openWorld, type Deps, type World } from "./world.ts";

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
  txid: "aa".repeat(32), vout: 1, value, script: hex.encode(script), isSpent: false, arkTxId: "", expiresAt: undefined, commitmentTxids: [],
  assets: assets.map(([assetId, n]) => ({ assetId, amount: String(n) })),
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

test("a death step pays the dying hero to its owner without its HERO units and records only the survivor", () => {
  const [HERO, BAG] = ["aa".repeat(34), "bb".repeat(34)];
  const world = { assets: { hero: HERO }, hero: (serial: bigint) => ({ serial }), heroScript: () => Uint8Array.of(0x51) } as unknown as World;
  const coin: Coin = { txid: "00".repeat(32), vout: 0, value: 5_330, script: "", isSpent: false, arkTxId: "", expiresAt: 0, assets: [], commitmentTxids: [] };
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
  assert.deepEqual(spec.packets, { [Sheet.type]: encode(Sheet, sheet), [State.type]: encode(State, a.state), 80: extra });
  assert.throws(() => moduleStep(world, legs[0]!, spec, [{ hero: b, fn: "obeyDeath" }], [a.state]), /one roll per living hero/);
});

test("the owner's five signed actions are act legs: the signed code, then every field the action does not use empty", () => {
  const world = { hero: (serial: bigint) => ({ serial }), heroScript: () => Uint8Array.of(0x51), fund: () => ({}) } as unknown as World;
  const coin: Coin = { txid: "00".repeat(32), vout: 0, value: 5_330, script: "", isSpent: false, arkTxId: "", expiresAt: 0, assets: [], commitmentTxids: [] };
  const [key, program, to] = [1, 2, 3].map((n) => new Uint8Array(32).fill(n)) as [Uint8Array, Uint8Array, Uint8Array];
  const [card, sig] = [new Uint8Array(64).fill(4), new Uint8Array(64).fill(5)];
  const hero: Hero = { serial: 11n, slot: 1, coin, sheet: eggSheet(11n, key, program), state: { ...eggState(11n, 0n), mode: Mode.IDLE } };
  const leg = ({ legs }: Spend) => [legs.length, legs[0]!.fn, legs[0]!.args];
  const none = new Uint8Array(0), zero32 = new Uint8Array(32), t = 1_800_000_000n;
  assert.deepEqual(leg(transfer(world, hero, { to: { key, program, card }, notAfter: 9n, ownerSig: sig })),
    [1, "act", [1n, 1n, key, program, card, 0n, zero32, 0n, 0n, 9n, sig]]);
  assert.deepEqual(leg(withdraw(world, hero, { amount: 400n, toProgram: to, notAfter: 9n, sig })), [1, "act", [2n, 1n, none, none, none, 400n, to, 0n, 0n, 9n, sig]]);
  assert.deepEqual(leg(deposit(world, hero, { fund: coin, notAfter: 9n, sig })), [2, "act", [3n, 1n, none, none, none, 0n, zero32, 0n, 0n, 9n, sig]]);
  assert.deepEqual(leg(train(world, hero, { energy: 7n, t, notAfter: 9n, sig })), [1, "act", [4n, 1n, none, none, none, 0n, zero32, 7n, t, 9n, sig]]);
  assert.deepEqual(leg(bump(world, hero, { notAfter: 9n, sig })), [1, "act", [5n, 1n, none, none, none, 0n, zero32, 0n, 0n, 9n, sig]]);
});

test("a retire burns the hero's HERO and pays its whole value to one program; attest keeps the coin and moves only seq", async () => {
  const world = await offlineWorld();
  const serial = serialOf(0n, 3n), payout = new Uint8Array(32).fill(7), signed = { notAfter: 1_900_000_000n, sig: new Uint8Array(64) };
  const state = { ...eggState(serial, 0n), mode: Mode.IDLE, seq: 4n };
  const hero = { serial, slot: 0, coin: coin(world.heroScript(serial), 5_000, [[world.assets.hero, serial]]), sheet: eggSheet(serial, key, key), state };

  const r = retire(world, hero, { payout, ...signed });
  assert.deepEqual(r.legs.map((l) => l.args), [[0n, new Uint8Array(32), payout, signed.notAfter, signed.sig]]);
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
  const a = attest(world, hero, reader, { outputs: [{ script: contract.pkScript, amount: 2_000n }] }, signed);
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
