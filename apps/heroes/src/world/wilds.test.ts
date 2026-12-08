import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { schnorr } from "@noble/curves/secp256k1.js";
import { hex } from "@scure/base";
import { CSVMultisigTapscript } from "@arkade-os/sdk";
import { EVMNET, timeOfRound } from "@arkade/beacon";
import { Mode, Roll, Sheet, State, decode, encode } from "@arkade/packet-state";
import { RenewFirst } from "./actions.ts";
import { planManifest } from "./genesis.ts";
import * as K from "./kernel.ts";
import type { Hero } from "./ledger.ts";
import { HUNT_LEAD, MAX_ASSET_GROUPS, MAX_DEPTH, enterHunt, huntRound, huntTerms, resolveHunt, usableStock, type Stock } from "./wilds.ts";
import { openWorld, type Deps, type World } from "./world.ts";

const f = JSON.parse(readFileSync(new URL("../../test/vm/testdata/wilds.json", import.meta.url), "utf8"));

test("resolveHunt writes the outcome record the VM rows accept, for a won, a lost and a bell-decided hunt", () => {
  for (const h of [f.won, f.lost, f.bell]) {
    const hunter = { sheet: decode(Sheet, hex.decode(f.sheet)), state: decode(State, hex.decode(h.state)), terms: huntTerms(h.element, h.depth) };
    const r = resolveHunt(hunter, hex.decode(f.signatures.hunt));
    assert.equal(hex.encode(encode(Roll, r.outcome)), h.outcome);
    assert.equal(hex.encode(r.seed), h.seed);
    assert.deepEqual([r.won, r.reward, r.round, r.fight.over], [h.won, BigInt(h.reward), f.round, h.over]);
  }
});

test("a hunt's round is the first one due at or after its start plus HUNT_LEAD", () => {
  const due = timeOfRound(f.round, EVMNET);
  assert.equal(huntRound(due - HUNT_LEAD), f.round);
  assert.equal(huntRound(due - HUNT_LEAD - 1), f.round);
  assert.equal(huntRound(due - HUNT_LEAD + 1), f.round + 1);
  assert.equal(huntRound(f.start), f.round);
});

test("hunt terms hold an element below 8 and a depth up to MAX_DEPTH, the rest zero", () => {
  assert.deepEqual(huntTerms(7, MAX_DEPTH), Uint8Array.of(7, MAX_DEPTH, ...new Uint8Array(30)));
  assert.throws(() => huntTerms(8, 0), RangeError);
  assert.throws(() => huntTerms(0, MAX_DEPTH + 1), RangeError);
});

test("the stock coin taken outlives the hunt by the renewal window, keeps it within the hero's asset groups and is the longest-lived of those", () => {
  const world = { manifest: { renewWindow: 43_200 } } as unknown as World;
  const deadline = 1_850_003_600n;
  const enough = Number(deadline) + 43_200;
  const hero = { state: { sessionExpiry: deadline }, coin: { assets: [{ assetId: "e0", amount: "1" }] } } as unknown as Pick<Hero, "state" | "coin">;
  const stock = (vout: number, expiresAt: number, foreign: number): Stock => ({
    txid: "00".repeat(32), vout, value: 3_000, script: "", isSpent: false, isUnrolled: false, arkTxId: "", expiresAt, commitmentTxids: [], trophy: 24n,
    assets: [{ assetId: "t0", amount: "24" }, ...Array.from({ length: foreign }, (_, i) => ({ assetId: `f${i}`, amount: "1" }))],
  });
  const clean = stock(0, enough, 0), later = stock(1, enough + 60, 0);
  assert.equal(usableStock(world, [stock(4, enough - 1, 0)], hero, false, 0n), undefined);
  assert.equal(usableStock(world, [stock(2, enough + 60, 15), clean], hero, true, 3n)?.vout, 0);
  assert.equal(usableStock(world, [stock(3, enough + 60, MAX_ASSET_GROUPS - 2), clean], hero, true, 3n)?.vout, 3);
  for (const coins of [[clean, later], [later, clean]]) assert.equal(usableStock(world, coins, hero, true, 3n)?.vout, 1);
});

test("enterHunt refuses a hero whose coin ends before t plus the length, MAX_SESSION and the renewal window", async () => {
  const key = schnorr.getPublicKey(new Uint8Array(32).fill(1));
  const deps = { indexer: {}, operator: { getInfo: async () => ({
    signerPubkey: "02" + hex.encode(key), network: "regtest", unilateralExitDelay: 10n,
    checkpointTapscript: hex.encode(CSVMultisigTapscript.encode({ timelock: { type: "blocks", value: 10n }, pubkeys: [key] }).script),
  }) } } as unknown as Deps;
  const world = await openWorld(await planManifest(deps, "http://operator", "41".repeat(32), key, [{ seqSupply: 2n, gen0: 2n, treasury: key, price: 10_000n }], 43_200,
    { trophy: "ab".repeat(32) + "0000", stockWindow: 50_400 }), deps);
  const serial = K.serialOf(0n, 1n), t = 1_850_000_000n, length = 600n;
  const bound = Number(t + length + K.MAX_SESSION) + 43_200;
  const hero = (expiresAt: number): Hero => ({
    serial, slot: 0, sheet: K.eggSheet(serial, key, key), state: { ...K.eggState(serial, 0n), mode: Mode.IDLE },
    coin: { txid: "aa".repeat(32), vout: 0, value: 5_330, script: hex.encode(world.heroScript(serial)), isSpent: false, isUnrolled: false, arkTxId: "", expiresAt, commitmentTxids: [],
      assets: [{ assetId: world.assets.hero, amount: String(serial) }] },
  });
  const h = { element: 3, depth: 0, length, t, notAfter: t + 300n, sign: async () => new Uint8Array(64) };
  await assert.rejects(enterHunt(world, hero(bound - 1), h), (e) => e instanceof RenewFirst && e.serial === serial);
  assert.equal((await enterHunt(world, hero(bound), h)).legs[0]!.fn, "enter");
});

test("a stock coin the operator lists but will not spend is never taken for a hunt, however long it lives", () => {
  const world = { manifest: { renewWindow: 43_200 } } as unknown as World;
  const hero = { state: { sessionExpiry: 1_850_003_600n }, coin: { assets: [] } } as unknown as Pick<Hero, "state" | "coin">;
  const stock = (vout: number): Stock => ({
    txid: "00".repeat(32), vout, value: 3_000, script: "", isSpent: false, isUnrolled: false, arkTxId: "", expiresAt: 1_900_000_000 + vout, commitmentTxids: [],
    trophy: 24n, assets: [{ assetId: "t0", amount: "24" }],
  });
  const kept = stock(0);
  const unrolled = { ...stock(1), isUnrolled: true };
  const swept = { ...stock(2), isSwept: true };
  assert.equal(usableStock(world, [kept, unrolled, swept], hero, true, 3n), kept);
  assert.equal(usableStock(world, [unrolled, swept], hero, false, 0n), undefined);
});

test("a lost hunt takes no stock coin under the 330-sat carrier the stock keeps", () => {
  const world = { manifest: { renewWindow: 43_200 } } as unknown as World;
  const hero = { state: { sessionExpiry: 1_850_003_600n }, coin: { assets: [] } } as unknown as Pick<Hero, "state" | "coin">;
  const stock = (vout: number, value: number): Stock => ({
    txid: "00".repeat(32), vout, value, script: "", isSpent: false, isUnrolled: false, arkTxId: "", expiresAt: 1_900_000_000 + vout, commitmentTxids: [],
    trophy: 24n, assets: [{ assetId: "t0", amount: "24" }],
  });
  assert.equal(usableStock(world, [stock(0, 330), stock(1, 329)], hero, false, 0n)?.vout, 0);
  assert.equal(usableStock(world, [stock(1, 329)], hero, false, 0n), undefined);
});
