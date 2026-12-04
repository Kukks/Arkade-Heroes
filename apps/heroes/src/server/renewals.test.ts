import { test } from "node:test";
import assert from "node:assert/strict";
import { schnorr } from "@noble/curves/secp256k1.js";
import { hex } from "@scure/base";
import { CSVMultisigTapscript } from "@arkade-os/sdk";
import { renewPool } from "../world/duel.ts";
import { planManifest } from "../world/genesis.ts";
import { serialOf } from "../world/kernel.ts";
import type { Coin } from "../world/ledger.ts";
import { openWorld, type Deps } from "../world/world.ts";
import { LANE_WINDOW, dueRenewals, publisherSigner, renewal } from "./renewals.ts";

const secret = new Uint8Array(32).fill(7);
const publisher = schnorr.getPublicKey(secret);
const signer = schnorr.getPublicKey(new Uint8Array(32).fill(1));
const deps: Deps = {
  operator: { getInfo: async () => ({
    signerPubkey: "02" + hex.encode(signer), network: "regtest", unilateralExitDelay: 10n,
    checkpointTapscript: hex.encode(CSVMultisigTapscript.encode({ timelock: { type: "blocks", value: 10n }, pubkeys: [signer] }).script),
  }) } as Deps["operator"],
  indexer: {} as Deps["indexer"],
};
const worldOf = async (renewWindow: number) => openWorld(await planManifest(deps, "http://operator", "41".repeat(32), publisher,
  [{ seqSupply: 2n, gen0: 2n, treasury: signer, price: 10_000n }], renewWindow, { trophy: "ab".repeat(32) + "0000", stockWindow: renewWindow + 7_200 }), deps);
const now = 1_800_000_000;
const at = (script: string, left: number | undefined, isSpent = false): Coin => ({
  txid: "aa".repeat(32), vout: 0, value: 330, script, isSpent, arkTxId: "", expiresAt: left === undefined ? undefined : now + left, assets: [], commitmentTxids: [],
});
const vouts = (coins: Coin[]) => coins.map((c, vout) => ({ ...c, vout }));

test("the keeper finds the lane, stock and pool coins inside their own windows, and no spent coin, other script or coin of a batch it made", async () => {
  const world = await worldOf(43_200);
  const { lanes, wilds, duel } = world.manifest;
  const lane = lanes[0]!.script, stock = hex.encode(world.wilds.pkScript), pool = hex.encode(world.duel.pkScript);
  const batch = "cc".repeat(32);
  const coins = vouts([
    at(lane, 43_199), at(lane, 43_200), at(stock, wilds.stockWindow - 1), at(stock, wilds.stockWindow),
    at(pool, duel.poolWindow - 1), at(pool, duel.poolWindow), at(lane, undefined), at(lane, 0, true), at("51", 0),
    { ...at(pool, 0), commitmentTxids: [batch] },
  ]);
  const due = (renewed?: Set<string>) => dueRenewals(world, coins, now, renewed).map((d) => [d.kind, d.coin.vout]);
  assert.deepEqual(due(new Set([batch])), [["lane", 0], ["stock", 2], ["pool", 4], ["lane", 6]]);
  assert.deepEqual(due(), [["lane", 0], ["stock", 2], ["pool", 4], ["lane", 6], ["pool", 9]]);
});

test("in a world whose window is longer than a day, a lane waits for its contract's one-day window", async () => {
  const world = await worldOf(172_800);
  const lane = world.manifest.lanes[0]!.script;
  assert.deepEqual(dueRenewals(world, vouts([at(lane, LANE_WINDOW - 1), at(lane, LANE_WINDOW)]), now).map((d) => d.coin.vout), [0]);
});

test("each kind renews through its own contract's renew, whose script checks the publisher's key; the pool's is renewPool", async () => {
  const world = await worldOf(43_200);
  const sign = async () => new Uint8Array(64);
  const pool = at(hex.encode(world.duel.pkScript), 0);
  assert.deepEqual(renewPool(world, pool, sign), { legs: [{ coin: pool, contract: world.duel, fn: "renew", signer: sign }] });
  for (const [kind, contract] of [["lane", world.lane(0n)], ["stock", world.wilds], ["pool", world.duel]] as const) {
    const coin = at(hex.encode(contract.pkScript), 0);
    assert.deepEqual(renewal(world, { kind, coin }, sign).legs, [{ coin, contract, fn: "renew", signer: sign }], kind);
    assert.ok(hex.encode(contract.vtxoScript.functionByName("renew")!.arkadeScript!).includes(world.manifest.publisher), kind);
  }
});

test("the publisher's key is in four leaves only: the vault's bind and the lane's, stock's and pool's renew", async () => {
  const world = await worldOf(43_200);
  const other = schnorr.getPublicKey(new Uint8Array(32).fill(3));
  const contracts = { vault: world.vault, lane: world.lane(0n), hero: world.hero(serialOf(0n, 0n)), wilds: world.wilds, duel: world.duel, offer: world.offer(other, other), fund: world.fund(other) };
  const holding = Object.entries(contracts).flatMap(([name, c]) => {
    assert.equal(c.vtxoScript.compiled.length, c.vtxoScript.scripts.length, `${name}: every leaf is a function`);
    return c.vtxoScript.compiled.filter((f) => [f.leafScript, f.arkadeScript ?? new Uint8Array(0), ...f.signerKeys]
      .some((b) => hex.encode(b).includes(world.manifest.publisher))).map((f) => `${name}.${f.name}`);
  });
  assert.deepEqual(holding, ["vault.bind", "lane.renew", "wilds.renew", "duel.renew"]);
});

test("the publisher key is hex, space around it ignored, and must be the manifest's publisher; no refusal repeats what it was given", async () => {
  const text = hex.encode(secret);
  const pub = hex.encode(publisher);
  const sign = publisherSigner(` ${text.toUpperCase()}\n`, pub);
  const m = new Uint8Array(32).fill(9);
  assert.ok(schnorr.verify(await sign(m), m, publisher));
  const refusals = [
    ["03".repeat(32), /not the key of the manifest's publisher/], [text.slice(1), /not 32 bytes of hex/], [`${text}00`, /not 32 bytes of hex/],
    ["zz".repeat(32), /not 32 bytes of hex/], ["00".repeat(32), /not a secret key/], ["ff".repeat(32), /not a secret key/],
  ] as const;
  for (const [i, [bad, why]] of refusals.entries()) {
    assert.throws(() => publisherSigner(bad, pub), (e: Error) => why.test(e.message) && !e.message.includes(bad), `refusal ${i}`);
  }
});
