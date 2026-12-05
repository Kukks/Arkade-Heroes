import { test } from "node:test";
import assert from "node:assert/strict";
import { schnorr } from "@noble/curves/secp256k1.js";
import { hex } from "@scure/base";
import { CSVMultisigTapscript } from "@arkade-os/sdk";
import { BREED_PRICE, planManifest } from "./genesis.ts";
import { MIN_RENEW_WINDOW, parseManifest, serializeManifest, type GearSection, type Manifest } from "./manifest.ts";
import { MAX_HUNT } from "./wilds.ts";
import { openWorld, type Deps } from "./world.ts";

const m: Manifest = {
  network: "regtest",
  operator: "http://localhost:7070",
  signer: "02" + "e3".repeat(32),
  genesis: "41".repeat(32),
  publisher: "aa".repeat(32),
  renewWindow: 43_200,
  lanes: [
    { id: 0n, seqSupply: 1000n, treasury: "bb".repeat(32), price: 10_000n, script: "5120" + "cc".repeat(32), breedPrice: 5_000n },
    { id: 1n, seqSupply: 18_446_744_073_709_551_615n, treasury: "dd".repeat(32), price: 1n, script: "5120" + "ee".repeat(32), breedPrice: 330n },
  ],
  wilds: { trophy: "ab".repeat(32) + "0000", stockWindow: 86_400 },
  duel: { poolWindow: 68_400 },
  deathMatch: { poolWindow: 68_400 },
};
const json = () => JSON.parse(serializeManifest(m));

test("a manifest round-trips through its text form with bigints as decimal strings", () => {
  const text = serializeManifest(m);
  assert.match(text, /"seqSupply": "18446744073709551615"/);
  assert.deepEqual(parseManifest(JSON.parse(text)), m);
});

test("an unknown field is refused, at the top and in a lane", () => {
  assert.throws(() => parseManifest({ ...json(), extra: 1 }), /manifest: unknown field extra/);
  const j = json();
  j.lanes[1].colour = "red";
  assert.throws(() => parseManifest(j), /manifest.lanes\[1\]: unknown field colour/);
});

test("a missing field, uppercase hex and a number where a decimal string belongs are refused", () => {
  const { publisher: _, ...rest } = json();
  assert.throws(() => parseManifest(rest), /missing field publisher/);
  assert.throws(() => parseManifest({ ...json(), genesis: "AB".repeat(32) }), /manifest.genesis/);
  const j = json();
  j.lanes[0].price = 10_000;
  assert.throws(() => parseManifest(j), /manifest.lanes\[0\].price: not a string/);
});

test("the manifest requires an integer renewal window of at least six hours", () => {
  const { renewWindow: _, ...rest } = json();
  assert.throws(() => parseManifest(rest), /missing field renewWindow/);
  for (const renewWindow of [0, -1, 1, MIN_RENEW_WINDOW - 1, 0.5, "43200", Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => parseManifest({ ...rest, renewWindow }), /manifest.renewWindow: expected an integer of at least 21600$/);
  }
  assert.equal(parseManifest({ ...rest, renewWindow: MIN_RENEW_WINDOW }).renewWindow, 21_600);
});

test("the lane script commits to the world's renewal window", async () => {
  const key = schnorr.getPublicKey(new Uint8Array(32).fill(1));
  const checkpoint = CSVMultisigTapscript.encode({ timelock: { type: "blocks", value: 10n }, pubkeys: [key] });
  const deps: Deps = {
    operator: { getInfo: async () => ({
      signerPubkey: "02" + hex.encode(key), network: m.network,
      checkpointTapscript: hex.encode(checkpoint.script), unilateralExitDelay: 10n,
    }) } as Deps["operator"],
    indexer: {} as Deps["indexer"],
  };
  const manifest = await planManifest(deps, m.operator, m.genesis, key, [{
    seqSupply: 1_000n, gen0: 1_000n, treasury: key, price: 10_000n,
  }], m.renewWindow, m.wilds);
  await openWorld(manifest, deps);
  const changed = parseManifest({ ...JSON.parse(serializeManifest(manifest)), renewWindow: m.renewWindow + 1 });
  await assert.rejects(openWorld(changed, deps), /lane 0: recomputed script/);
});

test("the manifest requires a Wilds section whose stock window covers the renewal window and two hunts", () => {
  const { wilds: _, ...rest } = json();
  assert.throws(() => parseManifest(rest), /missing field wilds/);
  const least = m.renewWindow + 2 * MAX_HUNT;
  const withWindow = (stockWindow: unknown) => parseManifest({ ...json(), wilds: { ...m.wilds, stockWindow } });
  for (const stockWindow of [least - 1, 0, 0.5, String(least)]) {
    assert.throws(() => withWindow(stockWindow), /manifest.wilds.stockWindow/);
  }
  assert.equal(withWindow(least).wilds.stockWindow, least);
  assert.throws(() => parseManifest({ ...json(), wilds: { ...m.wilds, trophy: "ab".repeat(32) } }), /manifest.wilds.trophy/);
});

test("each lane carries a breed price of at least a carrier, committed in its script", async () => {
  const j = json();
  delete j.lanes[0].breedPrice;
  assert.throws(() => parseManifest(j), /manifest.lanes\[0\]: missing field breedPrice/);
  for (const [breedPrice, refusal] of [["329", /lanes\[1\].breedPrice: below the 330-sat carrier/], [330, /lanes\[1\].breedPrice: not a string/]] as const) {
    const k = json();
    k.lanes[1].breedPrice = breedPrice;
    assert.throws(() => parseManifest(k), refusal);
  }
  const key = schnorr.getPublicKey(new Uint8Array(32).fill(1));
  const checkpoint = CSVMultisigTapscript.encode({ timelock: { type: "blocks", value: 10n }, pubkeys: [key] });
  const deps: Deps = {
    operator: { getInfo: async () => ({
      signerPubkey: "02" + hex.encode(key), network: m.network, checkpointTapscript: hex.encode(checkpoint.script), unilateralExitDelay: 10n,
    }) } as Deps["operator"],
    indexer: {} as Deps["indexer"],
  };
  const manifest = await planManifest(deps, m.operator, m.genesis, key, [{ seqSupply: 1_000n, gen0: 1_000n, treasury: key, price: 10_000n }], m.renewWindow, m.wilds);
  assert.equal(manifest.lanes[0]!.breedPrice, BREED_PRICE);
  const text = JSON.parse(serializeManifest(manifest));
  text.lanes[0].breedPrice = String(BREED_PRICE + 1n);
  await assert.rejects(openWorld(parseManifest(text), deps), /lane 0: recomputed script/);
});

test("a gear section is optional, round-trips, and holds four named kinds priced in whole TROPHY", () => {
  const gear: GearSection = {
    txid: "12".repeat(32), ctrl: "12".repeat(32) + "0000", script: "5120" + "34".repeat(32),
    kinds: [{ name: "Iron Blade", price: 6n }, { name: "Oak Ward", price: 6n }, { name: "Swift Boots", price: 4n }, { name: "Lucky Charm", price: 9n }],
  };
  assert.equal(parseManifest(json()).gear, undefined);
  const text = serializeManifest({ ...m, gear });
  assert.match(text, /"price": "9"/);
  assert.deepEqual(parseManifest(JSON.parse(text)), { ...m, gear });
  const refusals: [(g: ReturnType<typeof json>) => void, RegExp][] = [
    [(g) => (g.colour = "red"), /manifest.gear: unknown field colour/],
    [(g) => delete g.script, /manifest.gear: missing field script/],
    [(g) => g.kinds.pop(), /manifest.gear.kinds: not a list of 4 kinds/],
    [(g) => g.kinds.push(g.kinds[0]), /manifest.gear.kinds: not a list of 4 kinds/],
    [(g) => (g.kinds[2].name = " "), /manifest.gear.kinds\[2\].name: empty/],
    [(g) => (g.kinds[3].price = "0"), /manifest.gear.kinds\[3\].price: below 1 TROPHY/],
    [(g) => (g.kinds[0].price = 6), /manifest.gear.kinds\[0\].price: not a string/],
    [(g) => (g.ctrl = g.txid), /manifest.gear.ctrl: not 34 bytes/],
    [(g) => (g.txid = "AB".repeat(32)), /manifest.gear.txid: not 32 bytes/],
  ];
  for (const [mutate, refusal] of refusals) {
    const j = JSON.parse(text);
    mutate(j.gear);
    assert.throws(() => parseManifest(j), refusal);
  }
});
