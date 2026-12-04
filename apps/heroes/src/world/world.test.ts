import { test } from "node:test";
import assert from "node:assert/strict";
import { schnorr } from "@noble/curves/secp256k1.js";
import { hex } from "@scure/base";
import { CSVMultisigTapscript } from "@arkade-os/sdk";
import { planManifest } from "./genesis.ts";
import { instantiate, type Deps } from "./world.ts";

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
