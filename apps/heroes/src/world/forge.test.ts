import { test } from "node:test";
import assert from "node:assert/strict";
import { schnorr } from "@noble/curves/secp256k1.js";
import { hex } from "@scure/base";
import { CSVMultisigTapscript, asset, type ExtendedVirtualCoin } from "@arkade-os/sdk";
import { MAX_BUYER_COINS, forgeSpec, itemsOf, kindId, type Forging } from "./forge.ts";
import { CATALOG, planManifest } from "./genesis.ts";
import type { Coin } from "./ledger.ts";
import { openWorld, type Deps } from "./world.ts";

const key = schnorr.getPublicKey(new Uint8Array(32).fill(1));
const deps: Deps = {
  operator: { getInfo: async () => ({
    signerPubkey: "02" + hex.encode(key), network: "regtest", unilateralExitDelay: 1024n,
    checkpointTapscript: hex.encode(CSVMultisigTapscript.encode({ timelock: { type: "seconds", value: 1024n }, pubkeys: [key] }).script),
  }) } as Deps["operator"],
  indexer: {} as Deps["indexer"],
};
const trophy = "ab".repeat(32) + "0000";
const bag = "cd".repeat(32) + "0000";
const gearTxid = "12".repeat(32);
const ready = planManifest(deps, "http://operator", "41".repeat(32), key, [{ seqSupply: 1000n, gen0: 1000n, treasury: key, price: 10_000n }], 43_200,
  { trophy, stockWindow: 50_400 }, undefined, undefined, { txid: gearTxid, ctrl: asset.AssetId.create(gearTxid, 0).toString(), kinds: CATALOG })
  .then((m) => openWorld(m, deps));
const to = hex.decode("5120" + "77".repeat(32));

const forgeCoin = (script: string, ctrl: string, units = "1"): Coin => ({
  txid: "fe".repeat(32), vout: 0, value: 330, script, isSpent: false, isUnrolled: false, arkTxId: "", expiresAt: undefined, assets: [{ assetId: ctrl, amount: units }], commitmentTxids: [],
});
const buyer = (value: number, ...assets: [string, bigint][]) =>
  ({ txid: "bb".repeat(32), vout: 0, value, assets: assets.map(([assetId, amount]) => ({ assetId, amount })) }) as unknown as ExtendedVirtualCoin;

test("a forge keeps the Forge and its GEAR_CTRL unit at output 0, burns the price and pays the item and everything else to output 1", async () => {
  const w = await ready;
  const g = w.manifest.gear!;
  const blade = kindId(g, 1);
  const spec = forgeSpec(w, { forge: forgeCoin(g.script, g.ctrl), kind: 1, coins: [buyer(1_000, [trophy, 4n], [bag, 2n]), buyer(500, [trophy, 3n], [blade, 1n])], to });
  assert.deepEqual(spec.outputs, [{ script: w.forge!.pkScript, amount: 330n }, { script: to, amount: 1_500n }]);
  assert.deepEqual(spec.assets, [
    { assetId: g.ctrl, inputs: [{ vin: 0, amount: 1n }], outputs: [{ vout: 0, amount: 1n }] },
    { assetId: blade, inputs: [{ vin: 2, amount: 1n }], outputs: [{ vout: 1, amount: 2n }] },
    { assetId: trophy, inputs: [{ vin: 1, amount: 4n }, { vin: 2, amount: 3n }], outputs: [{ vout: 1, amount: 1n }] },
    { assetId: bag, inputs: [{ vin: 1, amount: 2n }], outputs: [{ vout: 1, amount: 2n }] },
  ]);
  const exact = forgeSpec(w, { forge: forgeCoin(g.script, g.ctrl), kind: 4, coins: [buyer(330, [trophy, 9n])], to });
  assert.deepEqual(exact.assets?.slice(1), [
    { assetId: kindId(g, 4), inputs: [], outputs: [{ vout: 1, amount: 1n }] },
    { assetId: trophy, inputs: [{ vin: 1, amount: 9n }], outputs: [] },
  ]);
});

test("a forge is refused for a kind outside the catalog, a coin that is not this world's Forge, too few or many buyer coins, GEAR_CTRL among them or too little TROPHY", async () => {
  const w = await ready;
  const g = w.manifest.gear!;
  const f: Forging = { forge: forgeCoin(g.script, g.ctrl), kind: 1, coins: [buyer(330, [trophy, 9n])], to };
  for (const kind of [0, 5, 1.5]) assert.throws(() => forgeSpec(w, { ...f, kind }), new RegExp(`kind ${kind}: the catalog has kinds 1 to 4`));
  for (const forge of [forgeCoin("5120" + "77".repeat(32), g.ctrl), forgeCoin(g.script, g.ctrl, "2"), forgeCoin(g.script, kindId(g, 1))]) {
    assert.throws(() => forgeSpec(w, { ...f, forge }), /^Error: (fe){32}:0 is not a Forge coin of this world$/);
  }
  assert.throws(() => forgeSpec(w, { ...f, coins: [] }), /a forge takes 1 to 7 of the buyer's coins, not 0/);
  assert.throws(() => forgeSpec(w, { ...f, coins: Array.from({ length: MAX_BUYER_COINS + 1 }, () => f.coins[0]!) }), /not 8/);
  assert.throws(() => forgeSpec(w, { ...f, coins: [buyer(330, [trophy, 9n], [g.ctrl, 1n])] }), /a buyer's coin holds GEAR_CTRL/);
  assert.throws(() => forgeSpec(w, { ...f, kind: 4, coins: [buyer(330, [trophy, 8n])] }), /Lucky Charm costs 9 TROPHY; the coins hold 8/);
  const { gear: _, ...bare } = w.manifest;
  const { forge: _forge, ...rest } = w;
  assert.throws(() => forgeSpec({ ...rest, manifest: bare }, f), /this world has no Forge/);
});

test("the item reader counts each kind of the catalog a coin holds, as the ledger or a wallet lists it", async () => {
  const g = (await ready).manifest.gear!;
  const ledger = { assets: [{ assetId: kindId(g, 4), amount: "1" }, { assetId: trophy, amount: "5" }, { assetId: kindId(g, 1), amount: "2" }, { assetId: g.ctrl, amount: "1" }] };
  assert.deepEqual(itemsOf(g, ledger), [{ kind: 1, name: "Iron Blade", units: 2n }, { kind: 4, name: "Lucky Charm", units: 1n }]);
  assert.deepEqual(itemsOf(g, { assets: [{ assetId: kindId(g, 2), amount: 3n }] }), [{ kind: 2, name: "Oak Ward", units: 3n }]);
  assert.deepEqual(itemsOf(g, { assets: [{ assetId: asset.AssetId.create("34".repeat(32), 1).toString(), amount: "1" }] }), []);
  assert.deepEqual(itemsOf(g, {}), []);
  assert.equal(kindId(g, 3), asset.AssetId.create(gearTxid, 3).toString());
});
