import { test } from "node:test";
import assert from "node:assert/strict";
import { schnorr } from "@noble/curves/secp256k1.js";
import { hex } from "@scure/base";
import { CSVMultisigTapscript } from "@arkade-os/sdk";
import { BREED_PRICE, planManifest } from "./genesis.ts";
import { MIN_RENEW_WINDOW, MINT_LANE_V2, WORLD_WIDE, parseManifest, serializeManifest, type GearSection, type Manifest } from "./manifest.ts";
import { MAX_HUNT } from "./wilds.ts";
import { functionHash, instantiate, openWorld, type Deps } from "./world.ts";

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
  duel: { poolWindow: 68_400, roundCap: 20 },
  deathMatch: { poolWindow: 68_400 },
};
const json = () => JSON.parse(serializeManifest(m));

test("a manifest round-trips through its text form with bigints as decimal strings", () => {
  const text = serializeManifest(m);
  assert.match(text, /"seqSupply": "18446744073709551615"/);
  assert.deepEqual(parseManifest(JSON.parse(text)), m);
});

test("the optional lane artifact round-trips and only accepts a known version", () => {
  const j = json();
  j.lanes[1].artifact = MINT_LANE_V2;
  const manifest = parseManifest(j);
  assert.equal(manifest.lanes[0]!.artifact, undefined);
  assert.equal(manifest.lanes[1]!.artifact, MINT_LANE_V2);
  assert.deepEqual(JSON.parse(serializeManifest(manifest)), j);
  for (const artifact of ["mint_lane", "mint_lane_v3", null]) {
    j.lanes[1].artifact = artifact;
    assert.throws(() => parseManifest(j), /manifest\.lanes\[1\]\.artifact: expected mint_lane_v2/);
  }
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

test("a lane whose source range differs from its script, or from its embedded source manifest, is refused", async () => {
  const key = schnorr.getPublicKey(new Uint8Array(32).fill(1));
  const checkpoint = CSVMultisigTapscript.encode({ timelock: { type: "blocks", value: 10n }, pubkeys: [key] });
  const deps: Deps = {
    operator: { getInfo: async () => ({
      signerPubkey: "02" + hex.encode(key), network: m.network,
      checkpointTapscript: hex.encode(checkpoint.script), unilateralExitDelay: 10n,
    }) } as Deps["operator"],
    indexer: {} as Deps["indexer"],
  };
  const lane = { seqSupply: 10n, gen0: 10n, treasury: key, price: 10_000n };
  const source = await planManifest(deps, m.operator, m.genesis, key, [lane], m.renewWindow, m.wilds);
  const src = await openWorld(source, deps);
  const plan = { ...lane, id: 2n, source };
  const manifest = await planManifest(deps, m.operator, "42".repeat(32), key, [plan], m.renewWindow, m.wilds);
  await openWorld(manifest, deps);
  const floor = 1n << 32n;
  const changed = {
    ...manifest,
    lanes: [{
      ...manifest.lanes[0]!,
      source: { hero: src.assets.hero, retireHash: hex.encode(functionHash(src.hero(floor), "retire")), floor, ceil: floor + 10n },
    }],
  };
  await assert.rejects(openWorld(changed, deps), /lane 2: recomputed script/);
  const recomputed = { ...changed, lanes: [{ ...changed.lanes[0]!, script: hex.encode((await instantiate(changed, deps)).lane(2n).pkScript) }] };
  await assert.rejects(openWorld(recomputed, deps), /lane 2: source manifest does not reproduce the committed values/);

  const read = parseManifest(JSON.parse(serializeManifest(manifest)));
  assert.deepEqual(read, manifest);
  assert.equal(serializeManifest(read), serializeManifest(manifest));
  assert.equal(read.lanes[0]!.id, 2n);
  assert.deepEqual(read.sources, [source]);
  const switched = await planManifest(deps, m.operator, "43".repeat(32), key, [lane], m.renewWindow, m.wilds);
  await assert.rejects(openWorld({ ...read, sources: [switched] }, deps), /lane 2: no manifest for source/);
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

test("a duel section with roundCap 6 is refused for ending between runs", () => {
  const j = json();
  j.duel.roundCap = 6;
  assert.throws(() => parseManifest(j), /manifest\.duel\.roundCap: expected a positive multiple of 4 of at most 20/);
});

test("a duel section with roundCap 24 is refused for exceeding the replay ceiling", () => {
  const j = json();
  j.duel.roundCap = 24;
  assert.throws(() => parseManifest(j), /manifest\.duel\.roundCap: expected a positive multiple of 4 of at most 20/);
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

const duelHash = "sha256:" + "6e".repeat(32);
const listed: Manifest = {
  ...m,
  modules: [
    { id: "duel.1", kind: "duel", artifact: "duel", codeHash: duelHash, args: m.duel, script: "5120" + "d1".repeat(32), pool: { coins: 2, sats: 330n }, status: "open" },
    { id: "duel.2", kind: "duel", artifact: "duel", codeHash: duelHash, args: { poolWindow: 68_400, roundCap: 4 }, script: "5120" + "d2".repeat(32), pool: { coins: 2, sats: 330n }, status: "closing" },
    { id: "wilds.2", kind: "wilds", artifact: "wilds", codeHash: "sha256:" + "9c".repeat(32), args: { stockWindow: 86_400, trophy: m.wilds.trophy }, script: "5120" + "a2".repeat(32), pool: { coins: 2, sats: 11_550n, trophy: 100n }, status: "closed" },
  ],
};
const listedJson = () => JSON.parse(serializeManifest(listed));

test("a manifest listing modules reads back as written, to the same bytes whatever the key order it was read in", () => {
  const text = serializeManifest(listed);
  assert.deepEqual(parseManifest(JSON.parse(text)), listed);
  const reversed = (o: object) => Object.fromEntries(Object.entries(o).reverse());
  const j = JSON.parse(text);
  j.modules = j.modules.map((e: Record<string, object>) => reversed({ ...e, args: reversed(e.args!), pool: reversed(e.pool!) }));
  assert.equal(serializeManifest(parseManifest(j)), text);
});

test("an entry whose args name a world-wide field is refused", () => {
  for (const field of WORLD_WIDE) {
    const j = listedJson();
    j.modules[1].args[field] = 1;
    assert.throws(() => parseManifest(j), new RegExp(String.raw`manifest.modules\[1\].args.${field}: a world-wide field`));
  }
});

test("a duplicate id is refused, and so is a second entry at one script", () => {
  const j = listedJson();
  j.modules[2] = { ...j.modules[1], script: "5120" + "d3".repeat(32) };
  assert.throws(() => parseManifest(j), /manifest.modules\[2\].id: duel.2 is listed twice/);
  const k = listedJson();
  k.modules[1].script = k.modules[0].script;
  assert.throws(() => parseManifest(k), /manifest.modules\[1\].script: also the script of duel.1/);
});

test("a duel entry's roundCap that is not a positive multiple of 4, or is above 20, is refused", () => {
  const withCap = (roundCap: unknown) => {
    const j = listedJson();
    j.modules[1].args.roundCap = roundCap;
    return parseManifest(j);
  };
  for (const roundCap of [0, -4, 2, 6, 18, 24, 4.5, "4", null]) assert.throws(() => withCap(roundCap), /manifest.modules\[1\].args.roundCap: expected a positive multiple of 4 of at most 20/);
  for (const roundCap of [4, 12, 20]) assert.equal(withCap(roundCap).modules![1]!.args.roundCap, roundCap);
});

test("a manifest whose section and listed entry of the same id hold different args is refused", () => {
  const j = listedJson();
  j.modules[0].args.poolWindow = 68_401;
  assert.throws(() => parseManifest(j), /manifest.modules\[0\].args: not the manifest.duel section duel.1 is made from/);
  const k = listedJson();
  k.duel.poolWindow = 68_401;
  assert.throws(() => parseManifest(k), /manifest.modules\[0\].args: not the manifest.duel section duel.1 is made from/);
});

test("each field of a listed entry is checked", () => {
  const refusals: [(e: Record<string, any>) => void, RegExp][] = [
    [(e) => (e.colour = "red"), /manifest.modules\[1\]: unknown field colour/],
    [(e) => delete e.pool, /manifest.modules\[1\]: missing field pool/],
    [(e) => (e.id = "duel.02"), /manifest.modules\[1\].id: not duel.<n>/],
    [(e) => (e.id = "wilds.2"), /manifest.modules\[1\].id: not duel.<n>/],
    [(e) => (e.kind = "duel-match"), /manifest.modules\[1\].kind: not a name of letters and digits/],
    [(e) => (e.artifact = "../duel"), /manifest.modules\[1\].artifact: not an artifact name/],
    [(e) => (e.codeHash = "6e".repeat(32)), /manifest.modules\[1\].codeHash: not sha256:/],
    [(e) => (e.args = []), /manifest.modules\[1\].args: not an object/],
    [(e) => (e.args.poolWindow = 43_199 + 21_600), /manifest.modules\[1\].args.poolWindow: expected an integer/],
    [(e) => delete e.args.roundCap, /manifest.modules\[1\].args.roundCap: expected a positive multiple of 4 of at most 20/],
    [(e) => (e.script = "0020" + "d2".repeat(32)), /manifest.modules\[1\].script: not a taproot output script/],
    [(e) => (e.script = "5120" + "d2".repeat(31)), /manifest.modules\[1\].script: not 34 bytes/],
    [(e) => (e.pool.coins = -1), /manifest.modules\[1\].pool.coins: not a count of coins/],
    [(e) => (e.pool.sats = 330), /manifest.modules\[1\].pool.sats: not a string/],
    [(e) => (e.status = "retired"), /manifest.modules\[1\].status: not open, closing or closed/],
  ];
  for (const [mutate, refusal] of refusals) {
    const j = listedJson();
    mutate(j.modules[1]);
    assert.throws(() => parseManifest(j), refusal);
  }
  const j = listedJson();
  j.modules[2].args.stockWindow = m.renewWindow;
  assert.throws(() => parseManifest(j), /manifest.modules\[2\].args.stockWindow: expected an integer/);
  assert.throws(() => parseManifest({ ...listedJson(), modules: {} }), /manifest.modules: not an array/);
});
