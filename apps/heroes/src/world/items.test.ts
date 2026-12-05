import { test } from "node:test";
import assert from "node:assert/strict";
import { schnorr } from "@noble/curves/secp256k1.js";
import { base64, hex } from "@scure/base";
import { CSVMultisigTapscript, Transaction } from "@arkade-os/sdk";
import type { Spend } from "./actions.ts";
import { p2tr } from "./address.ts";
import { planManifest } from "./genesis.ts";
import {
  ITEM_FLOOR, NO_ASSET, cancelItemOffer, decodeItemTerms, fillItems, itemFunding, itemOffer, itemTermsJson, itemTermsRefusal, mirror, type ItemCoin, type ItemTerms,
} from "./items.ts";
import { CARRIER } from "./kernel.ts";
import { unitsAt } from "./ledger.ts";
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
const now = () => Math.floor(Date.now() / 1000);
const coin = (script: Uint8Array, value: bigint, assets: readonly { assetId: string; amount: bigint }[], expiresAt = now() + 86_400): ItemCoin["coin"] => {
  const prev = new Transaction({ allowUnknownOutputs: true });
  prev.addInput({ txid: new Uint8Array(32).fill(prevs.size + 1), index: 0 });
  prev.addOutput({ script, amount: value });
  prevs.set(prev.id, base64.encode(prev.toPSBT()));
  return { txid: prev.id, vout: 0, value: Number(value), script: hex.encode(script), expiresAt, assets: assets.map(({ assetId, amount }) => ({ assetId, amount: String(amount) })) };
};

const item = assetIds("4a".repeat(32)).seq;
const other = assetIds("4b".repeat(32)).seq;
const seller = { key: schnorr.getPublicKey(new Uint8Array(32).fill(2)), program: new Uint8Array(32).fill(3) };
const buyer = { key: schnorr.getPublicKey(new Uint8Array(32).fill(4)), program: new Uint8Array(32).fill(5) };
const notAfter = BigInt(now() + 3_600);
const ask: ItemTerms = { giveAsset: item, giveAmount: 3n, wantAsset: NO_ASSET, wantAmount: 0n, wantValue: 2_000n, makerKey: seller.key, makerProgram: seller.program, notAfter };
const bid = mirror(ask, CARRIER, { ...buyer, notAfter });
const funded = (world: World, terms: ItemTerms, value: bigint, extra: { assetId: string; amount: bigint }[] = [], expiresAt?: number) =>
  ({ coin: coin(itemOffer(world, terms).pkScript, value, [...itemFunding(world, terms, value).assets, ...extra], expiresAt), terms });
const built = async (world: World, s: Spend) => Transaction.fromPSBT(base64.decode((await build(world, s.legs, s.spec)).arkTx));
const paid = (tx: Transaction) => [0, 1].map((i) => [hex.encode(tx.getOutput(i).script!), tx.getOutput(i).amount, unitsAt(tx, item, i)]);

test("an ask and its mirror bid fill each other in either order: each maker paid at its own index, the units crossing", async () => {
  const world = await offlineWorld();
  const [s, b] = [funded(world, ask, CARRIER), funded(world, bid.terms, bid.value)];
  const sold = [hex.encode(p2tr(seller.program)), 2_000n, 0n], bought = [hex.encode(p2tr(buyer.program)), CARRIER, 3n];
  assert.deepEqual(paid(await built(world, fillItems(world, s, b))), [sold, bought]);
  assert.deepEqual(paid(await built(world, fillItems(world, b, s))), [bought, sold]);
});

test("mirroring the mirror gives back the ask and its coin's value", () => {
  assert.deepEqual(mirror(bid.terms, bid.value, { ...seller, notAfter }), { terms: ask, value: CARRIER });
});

test("the page builds no fill of offers that do not cross, coins that are short or hold more, one program twice, or a coin near expiry", async () => {
  const world = await offlineWorld();
  const s = funded(world, ask, CARRIER), b = funded(world, bid.terms, bid.value);
  const cases: [() => unknown, RegExp][] = [
    [() => fillItems(world, s, funded(world, mirror({ ...ask, giveAmount: 2n }, CARRIER, { ...buyer, notAfter }).terms, bid.value)), /do not cross/],
    [() => fillItems(world, s, funded(world, bid.terms, bid.value - 1n)), /sats the offers want/],
    [() => fillItems(world, funded(world, ask, CARRIER, [{ assetId: other, amount: 1n }]), b), /holds other units/],
    [() => fillItems(world, s, funded(world, mirror(ask, CARRIER, { ...buyer, program: seller.program, notAfter }).terms, bid.value)), /one program/],
    [() => fillItems(world, s, { ...b, coin: { ...b.coin, script: s.coin.script } }), /not at its offer's address/],
    [() => fillItems(world, funded(world, ask, CARRIER, [], now() + ITEM_FLOOR + 60), b), /too near expiry/],
    [() => fillItems(world, s, b, Number(notAfter) - 60), /too near expiry/],
  ];
  for (const [f, error] of cases) assert.throws(f, error);
  const t = now();
  assert.ok(fillItems(world, funded(world, ask, CARRIER, [], t + ITEM_FLOOR + 61), b, t));
});

test("a cancel takes the coin back whole to the maker's program, every unit it holds with it", async () => {
  const world = await offlineWorld();
  const tx = await built(world, cancelItemOffer(world, funded(world, ask, CARRIER, [{ assetId: other, amount: 1n }]), async () => new Uint8Array(64)));
  assert.deepEqual([hex.encode(tx.getOutput(0).script!), tx.getOutput(0).amount, unitsAt(tx, item, 0), unitsAt(tx, other, 0)], [hex.encode(p2tr(seller.program)), CARRIER, 3n, 1n]);
});

test("terms of sats for sats, one asset both ways, a payment under the carrier or an uncanonical asset are refused; the wire form reads back", () => {
  const cases: [Partial<ItemTerms>, RegExp][] = [
    [{ giveAsset: NO_ASSET, giveAmount: 0n }, /gives or wants units/],
    [{ wantAsset: item, wantAmount: 1n }, /give and want one asset/],
    [{ giveAmount: 0n }, /giveAsset and giveAmount/],
    [{ giveAsset: item.toUpperCase() }, /giveAsset and giveAmount/],
    [{ wantValue: CARRIER - 1n }, /wantValue/],
    [{ notAfter: 1n << 32n }, /notAfter/],
  ];
  for (const [change, error] of cases) assert.match(itemTermsRefusal({ ...ask, ...change }) ?? "", error);
  assert.deepEqual(decodeItemTerms(itemTermsJson(ask)), ask);
  assert.equal(decodeItemTerms({ ...itemTermsJson(ask), giveAmount: "03" }), "giveAmount: not a decimal integer string");
});
