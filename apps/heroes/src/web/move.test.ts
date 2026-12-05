import assert from "node:assert/strict";
import { test } from "node:test";
import { CSVMultisigTapscript, Transaction } from "@arkade-os/sdk";
import { schnorr } from "@noble/curves/secp256k1.js";
import { base64, hex } from "@scure/base";
import { immigrate } from "../world/actions.ts";
import { signCard } from "../world/card.ts";
import { planManifest, type LanePlan } from "../world/genesis.ts";
import { bumped, eggSheet, eggState, hatched, retireDigest, serialOf } from "../world/kernel.ts";
import { coinsOf, type Hero } from "../world/ledger.ts";
import { build } from "../world/tx.ts";
import { functionHash, openWorld, type Deps } from "../world/world.ts";

test("a hatched hero moved from the roster uses the migration inputs, outputs and witnesses", async (t) => {
  const operator = "http://operator.test";
  const serverKey = schnorr.getPublicKey(new Uint8Array(32).fill(1));
  const prevs = new Map<string, string>();
  const deps: Deps = {
    operator: { getInfo: async () => ({
      signerPubkey: "02" + hex.encode(serverKey), network: "regtest", unilateralExitDelay: 10n,
      checkpointTapscript: hex.encode(CSVMultisigTapscript.encode({ timelock: { type: "blocks", value: 10n }, pubkeys: [serverKey] }).script),
    }) } as Deps["operator"],
    indexer: { getVirtualTxs: async (txids: string[]) => ({ txs: txids.map((txid) => prevs.get(txid)!) }) } as unknown as Deps["indexer"],
  };
  const planLane = (id: bigint) => ({ id, seqSupply: 10n, gen0: 10n, treasury: serverKey, price: 10_000n });
  const manifest = (byte: string, lanes: readonly LanePlan[]) =>
    planManifest(deps, operator, byte.repeat(32), serverKey, lanes, 43_200, { trophy: "ab".repeat(32) + "0000", stockWindow: 50_400 });
  const sourceManifest = await manifest("41", [planLane(0n)]);
  const destination = await openWorld(await manifest("42", [planLane(3n), { ...planLane(2n), source: sourceManifest }]), deps);
  t.after(() => destination.client.dispose());
  const [source] = destination.sources;
  assert.ok(source);

  const notAfter = 1_850_000_000n;
  const listed = (script: Uint8Array, value: number, assets: readonly [string, bigint][]) => {
    const tx = new Transaction();
    tx.addInput({ txid: new Uint8Array(32).fill(prevs.size + 1), index: 0 });
    tx.addOutput({ script, amount: BigInt(value) });
    prevs.set(tx.id, base64.encode(tx.toPSBT()));
    return {
      outpoint: { txid: tx.id, vout: 0 }, script: hex.encode(script), amount: String(value), expiresAt: String(notAfter + 86_400n),
      assets: assets.map(([assetId, amount]) => ({ assetId, amount: String(amount) })),
    };
  };
  const serial = serialOf(0n, 1n);
  const sourcedLane = destination.lane(2n);
  const rows = [
    listed(sourcedLane.pkScript, 2_000, [[destination.assets.heroCtrl, 1n], [destination.assets.seq, 10n], [destination.assets.gen0, 10n]]),
    listed(source.heroScript(serial), 5_330, [[source.assets.hero, serial]]),
  ];
  t.mock.method(globalThis, "fetch", async (input: string) => {
    assert.equal(new URL(input).pathname, "/v1/indexer/vtxos");
    return Response.json({ vtxos: rows });
  });
  const [lane, coin] = await coinsOf(operator, rows.map(({ outpoint }) => `${outpoint.txid}:${outpoint.vout}`));
  assert.ok(lane && coin);

  const secret = new Uint8Array(32).fill(2);
  const key = schnorr.getPublicKey(secret);
  const oldProgram = schnorr.getPublicKey(new Uint8Array(32).fill(3));
  const program = schnorr.getPublicKey(new Uint8Array(32).fill(4));
  const sign = async (digest: Uint8Array) => schnorr.sign(digest, secret, new Uint8Array(32));
  const born = hatched(eggSheet(serial, key, oldProgram), eggState(serial, 1n), new Uint8Array(48).fill(5));
  const hero: Hero = { serial, slot: 0, coin, sheet: born.sheet, state: bumped(born.state) };
  const sig = await sign(retireDigest({
    worldId: source.worldId, serial, seq: hero.state.seq as bigint, notAfter,
    destination: functionHash(sourcedLane, "immigrate"), payout: destination.heroScript(serial).slice(2),
  }));
  const card = await signCard(destination.worldId, program, sign);
  const migration = immigrate(source, destination, hero, { lane, program, notAfter, card, sig });
  const expected = await build(destination, migration.legs, migration.spec);

  const { buildMove } = await import("./move.ts");
  const page = await buildMove(source, destination, hero, { lane, program, notAfter, sign });
  const actual = await build(destination, page.legs, page.spec);
  assert.ok(actual.arkTx === expected.arkTx, "the migration Ark transaction and its witness packets match");
  assert.deepEqual(actual.checkpoints, expected.checkpoints);
});
