import { test } from "node:test";
import assert from "node:assert/strict";
import { schnorr } from "@noble/curves/secp256k1.js";
import { base64, hex } from "@scure/base";
import { CSVMultisigTapscript, Extension, Transaction, asset } from "@arkade-os/sdk";
import { Mode } from "@arkade/packet-state";
import { cancelFund, stashFunding, type Spend } from "./actions.ts";
import { p2tr } from "./address.ts";
import { planManifest } from "./genesis.ts";
import { CARRIER, eggSheet, eggState, serialOf } from "./kernel.ts";
import { unitsAt, type Coin, type Hero } from "./ledger.ts";
import { build } from "./tx.ts";
import { assetIds, openWorld, type Deps, type World } from "./world.ts";

const key = schnorr.getPublicKey(new Uint8Array(32).fill(1));
const prevs = new Map<string, string>();
const deps: Deps = {
  operator: { getInfo: async () => ({
    signerPubkey: "02" + hex.encode(key), network: "regtest", unilateralExitDelay: 10n,
    checkpointTapscript: hex.encode(CSVMultisigTapscript.encode({ timelock: { type: "blocks", value: 10n }, pubkeys: [key] }).script),
  }) } as Deps["operator"],
  indexer: { getVirtualTxs: async (txids: string[]) => ({ txs: txids.map((id) => prevs.get(id)!) }) } as unknown as Deps["indexer"],
};
const offlineWorld = async () =>
  openWorld(await planManifest(deps, "http://operator", "41".repeat(32), key, [{ seqSupply: 2n, gen0: 2n, treasury: key, price: 10_000n }], 43_200, { trophy: "ab".repeat(32) + "0000", stockWindow: 50_400 }), deps);
const coin = (script: Uint8Array, value: number, assets: [string, bigint][]): Coin => {
  const prev = new Transaction({ allowUnknownOutputs: true });
  prev.addInput({ txid: new Uint8Array(32).fill(prevs.size + 1), index: 0 });
  prev.addOutput({ script, amount: BigInt(value) });
  prevs.set(prev.id, base64.encode(prev.toPSBT()));
  return {
    txid: prev.id, vout: 0, value, script: hex.encode(script), isSpent: false, isUnrolled: false, arkTxId: "", expiresAt: undefined, commitmentTxids: [],
    assets: assets.map(([assetId, n]) => ({ assetId, amount: String(n) })),
  };
};
const kinds = [...Object.values(assetIds("42".repeat(32))), ...Object.values(assetIds("43".repeat(32)))];
const serial = serialOf(0n, 1n);
const hero = (world: World, bag: string[]): Hero => ({
  serial, slot: 0, coin: coin(world.heroScript(serial), 5_330, [[world.assets.hero, serial], ...bag.map((id): [string, bigint] => [id, 1n])]),
  sheet: eggSheet(serial, key, key), state: { ...eggState(serial, 0n), mode: Mode.IDLE },
});

const payout = schnorr.getPublicKey(new Uint8Array(32).fill(2));
const unsigned = async () => new Uint8Array(64);
const built = async (world: World, s: Spend) => Transaction.fromPSBT(base64.decode((await build(world, s.legs, s.spec)).arkTx));
const assetPacket = (tx: Transaction) => Extension.fromTx(tx).getPackets().find((x) => x.type() === asset.Packet.PACKET_TYPE);

/** The units the transaction's asset packet takes from input `vin`. */
function listedFrom(tx: Transaction, vin: number) {
  const p = assetPacket(tx);
  return (p ? asset.Packet.fromBytes(p.serialize()).groups : [])
    .flatMap((g) => g.inputs.filter((i) => i.vin === vin).map((i) => [g.assetId?.toString(), i.amount]));
}

test("a Fund coin the bag cannot take goes back whole through cancelFund, its units onto the funder's output", async () => {
  const world = await offlineWorld();
  const five = hero(world, kinds.slice(1, 6));
  const [sixth, seventh] = [kinds[6]!, kinds[7]!];
  assert.ok(stashFunding(world, five, sixth, 1n) && stashFunding(world, five, seventh, 1n));
  const stranded = coin(world.fund(key).pkScript, Number(CARRIER), [[seventh, 1n]]);
  const tx = await built(world, cancelFund(world, stranded, key, payout, unsigned));
  assert.deepEqual(listedFrom(tx, 0), [[seventh, 1n]]);
  assert.equal(hex.encode(tx.getOutput(0).script!), hex.encode(p2tr(payout)));
  assert.equal(unitsAt(tx, seventh, 0), 1n);
});

test("cancelFund returns every kind a Fund coin carries, and a sats-only coin's spend carries no asset packet", async () => {
  const world = await offlineWorld();
  const two = coin(world.fund(key).pkScript, Number(CARRIER), [[kinds[1]!, 7n], [kinds[2]!, 3n]]);
  const tx = await built(world, cancelFund(world, two, key, payout, unsigned));
  assert.deepEqual(listedFrom(tx, 0), [[kinds[1], 7n], [kinds[2], 3n]]);
  assert.deepEqual([unitsAt(tx, kinds[1]!, 0), unitsAt(tx, kinds[2]!, 0)], [7n, 3n]);
  const sats = coin(world.fund(key).pkScript, 700, []);
  assert.equal(assetPacket(await built(world, cancelFund(world, sats, key, payout, unsigned))), undefined);
});
