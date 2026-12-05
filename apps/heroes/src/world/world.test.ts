import { test } from "node:test";
import assert from "node:assert/strict";
import { schnorr } from "@noble/curves/secp256k1.js";
import { hex } from "@scure/base";
import { CSVMultisigTapscript, asset } from "@arkade-os/sdk";
import { CATALOG, planManifest } from "./genesis.ts";
import { instantiate, openWorld, type Deps } from "./world.ts";

const key = schnorr.getPublicKey(new Uint8Array(32).fill(1));
const on = (network: string): Deps => ({
  operator: { getInfo: async () => ({
    signerPubkey: "02" + hex.encode(key), network, unilateralExitDelay: 1024n,
    checkpointTapscript: hex.encode(CSVMultisigTapscript.encode({ timelock: { type: "seconds", value: 1024n }, pubkeys: [key] }).script),
  }) } as Deps["operator"],
  indexer: {} as Deps["indexer"],
});

test("a world's addresses are built for its manifest's network, and an operator on another network is refused", async () => {
  const manifest = await planManifest(on("regtest"), "http://operator", "41".repeat(32), key, [{ seqSupply: 1000n, gen0: 1000n, treasury: key, price: 10_000n }], 43_200, { trophy: "ab".repeat(32) + "0000", stockWindow: 50_400 });
  assert.match((await instantiate(manifest, on("regtest"))).offer(key, key).address, /^tark1/);
  assert.match((await instantiate({ ...manifest, network: "bitcoin" }, on("bitcoin"))).offer(key, key).address, /^ark1/);
  await assert.rejects(instantiate(manifest, on("bitcoin")), /operator network bitcoin is not the manifest's regtest/);
  await assert.rejects(instantiate({ ...manifest, network: "liquid" }, on("liquid")), /no network liquid/);
});

test("openWorld recomputes the Forge from the world's TROPHY and prices, and takes GEAR_CTRL only as group 0 of the gear genesis", async () => {
  const deps = on("regtest");
  const txid = "12".repeat(32);
  const manifest = await planManifest(deps, "http://operator", "41".repeat(32), key, [{ seqSupply: 1000n, gen0: 1000n, treasury: key, price: 10_000n }], 43_200,
    { trophy: "ab".repeat(32) + "0000", stockWindow: 50_400 }, undefined, undefined, { txid, ctrl: asset.AssetId.create(txid, 0).toString(), kinds: CATALOG });
  const gear = manifest.gear!;
  assert.equal(hex.encode((await openWorld(manifest, deps)).forge!.pkScript), gear.script);
  const repriced = { ...manifest, gear: { ...gear, kinds: gear.kinds.map((k, i) => (i === 3 ? { ...k, price: k.price - 1n } : k)) } };
  await assert.rejects(openWorld(repriced, deps), /forge: recomputed script [0-9a-f]+ is not the manifest's 5120/);
  await assert.rejects(openWorld({ ...manifest, wilds: { ...manifest.wilds, trophy: "cd".repeat(32) + "0000" } }, deps), /forge: recomputed script/);
  const kind1 = asset.AssetId.create(txid, 1).toString();
  await assert.rejects(openWorld({ ...manifest, gear: { ...gear, ctrl: kind1 } }, deps), new RegExp(`gear: control asset ${kind1} is not group 0 of ${txid}`));
});
