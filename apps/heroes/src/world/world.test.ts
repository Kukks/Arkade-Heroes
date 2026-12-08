import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { schnorr } from "@noble/curves/secp256k1.js";
import { concatBytes } from "@noble/hashes/utils.js";
import { hex } from "@scure/base";
import { CSVMultisigTapscript, asset } from "@arkade-os/sdk";
import deathMatchArtifact from "../../contracts/artifacts/death_match.json" with { type: "json" };
import duelArtifact from "../../contracts/artifacts/duel.json" with { type: "json" };
import heroArtifact from "../../contracts/artifacts/hero.json" with { type: "json" };
import offerArtifact from "../../contracts/artifacts/offer.json" with { type: "json" };
import wildsArtifact from "../../contracts/artifacts/wilds.json" with { type: "json" };
import { POOL_COINS, POOL_SATS } from "./duel.ts";
import { CATALOG, STOCK, planManifest } from "./genesis.ts";
import { bidTerms, serialOf } from "./kernel.ts";
import { MINT_LANE_V2, parseManifest, serializeManifest, type Manifest, type ModuleEntry } from "./manifest.ts";
import { bidPieces, covenantOnly, instantiate, moduleAt, openWorld, programsOf, served, servedKind, type Contract, type Deps, type ModuleKind } from "./world.ts";

const key = schnorr.getPublicKey(new Uint8Array(32).fill(1));
const on = (network: string, timelock: { type: "seconds" | "blocks"; value: bigint } = { type: "seconds", value: 1024n }): Deps => ({
  operator: { getInfo: async () => ({
    signerPubkey: "02" + hex.encode(key), network, unilateralExitDelay: timelock.value,
    checkpointTapscript: hex.encode(CSVMultisigTapscript.encode({ timelock, pubkeys: [key] }).script),
  }) } as Deps["operator"],
  indexer: {} as Deps["indexer"],
});
const plan = (deps: Deps) => planManifest(deps, "http://operator", "41".repeat(32), key, [{ seqSupply: 1000n, gen0: 1000n, treasury: key, price: 10_000n }], 43_200,
  { trophy: "ab".repeat(32) + "0000", stockWindow: 50_400 });
const adding = (manifest: Manifest, ...more: ModuleEntry[]): Manifest => ({ ...manifest, modules: [...manifest.modules!, ...more] });

test("a world's addresses are built for its manifest's network, and an operator on another network is refused", async () => {
  const manifest = await planManifest(on("regtest"), "http://operator", "41".repeat(32), key, [{ seqSupply: 1000n, gen0: 1000n, treasury: key, price: 10_000n }], 43_200, { trophy: "ab".repeat(32) + "0000", stockWindow: 50_400 });
  assert.match((await instantiate(manifest, on("regtest"))).offer(key, key).address, /^tark1/);
  assert.match((await instantiate({ ...manifest, network: "bitcoin" }, on("bitcoin"))).offer(key, key).address, /^ark1/);
  await assert.rejects(instantiate(manifest, on("bitcoin")), /operator network bitcoin is not the manifest's regtest/);
  await assert.rejects(instantiate({ ...manifest, network: "liquid" }, on("liquid")), /no network liquid/);
});

test("new worlds use the early renewal lane, and opening an original world keeps its scripts", async () => {
  const deps = on("regtest");
  const fresh = await plan(deps);
  const legacy = await plan({ ...deps, programs: programsOf(deps) });
  const read = (manifest: Manifest) => openWorld(parseManifest(JSON.parse(serializeManifest(manifest))), deps);
  const [current, original] = await Promise.all([read(fresh), read(legacy)]);
  assert.equal(fresh.lanes[0]!.artifact, MINT_LANE_V2);
  assert.equal(legacy.lanes[0]!.artifact, undefined);
  assert.notEqual(fresh.lanes[0]!.script, legacy.lanes[0]!.script);
  const activeRenew = current.lane(0n).vtxoScript.functionByName("renew")?.arkadeScript;
  const legacyRenew = original.lane(0n).vtxoScript.functionByName("renew")?.arkadeScript;
  assert.ok(activeRenew && legacyRenew);
  assert.notDeepEqual(activeRenew, legacyRenew);
  assert.deepEqual(current.heroScript(serialOf(0n, 0n)), original.heroScript(serialOf(0n, 0n)));
  assert.deepEqual(current.offer(key, key).pkScript, original.offer(key, key).pkScript);
  assert.deepEqual(current.vault.pkScript, original.vault.pkScript);
  for (const fn of ["summon", "spawn", "immigrate"]) {
    assert.deepEqual(current.lane(0n).vtxoScript.functionByName(fn)?.arkadeScript, original.lane(0n).vtxoScript.functionByName(fn)?.arkadeScript);
  }
  const wronglyMarked: Manifest = { ...legacy, lanes: [{ ...legacy.lanes[0]!, artifact: MINT_LANE_V2 }] };
  await assert.rejects(read(wronglyMarked), /lane 0: recomputed script/);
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

test("a BuyOffer for a bid and buyer outside the three its pieces were checked on rebuilds from them, and a buy script holding the buyer's program twice is refused", async () => {
  const manifest = await planManifest(on("regtest"), "http://operator", "41".repeat(32), key, [{ seqSupply: 1000n, gen0: 1000n, treasury: key, price: 10_000n }], 43_200, { trophy: "ab".repeat(32) + "0000", stockWindow: 50_400 });
  const world = await openWorld(manifest, on("regtest"));
  const [buyer, program] = [17, 18].map((n) => schnorr.getPublicKey(new Uint8Array(32).fill(n))) as [Uint8Array, Uint8Array];
  assert.doesNotThrow(() => world.buyOffer(bidTerms(serialOf(9n, 77n), 123_456n, 1_987_654_321n), buyer, program));
  const twice = (bid: Uint8Array, k: Uint8Array, p: Uint8Array) => ({ vtxoScript: { functionByName: () => ({ arkadeScript: concatBytes(p, p, k, bid) }) } }) as unknown as Contract;
  assert.throws(() => bidPieces(twice), /must hold its buyer's program, then key, then bid, once each/);
});

test("a manifest from before the Duel constructor cap is refused naming roundCap", async () => {
  const prior = JSON.parse(readFileSync(new URL("../../test/manifests/pre-modules.json", import.meta.url), "utf8"));
  assert.throws(() => parseManifest(prior), /manifest\.duel: missing field roundCap/);
  await assert.rejects(openWorld(prior, on("regtest")), /manifest\.duel\.roundCap/);
});

test("a manifest with roundCap and no module list opens with each kind's first script", async () => {
  const text = readFileSync(new URL("../../test/manifests/no-module-list.json", import.meta.url), "utf8").replaceAll("\r\n", "\n");
  const manifest = parseManifest(JSON.parse(text));
  assert.equal(manifest.modules, undefined);
  assert.equal(serializeManifest(manifest), text);
  const world = await openWorld(manifest, on("regtest", { type: "blocks", value: 10n }));
  assert.deepEqual([...world.modules.values()].map((m) => [m.id, m.script, m.contract === world[m.kind as ModuleKind]]), [
    ["wilds.1", "5120cdf41fc5104780312e4c614826aa5bf3da3788709534db3ee344dbe1f4aa8de6", true],
    ["duel.1", "51203e6b2e403387c32c7b3fee33bc73e401e0eaea6fa7bdb0fb2d5da225802cb3cd", true],
    ["deathMatch.1", "51201f6c3eaa20de546e2b0e3f37ebd9daf53ed1acf124f44cc9e89983519f75d4c4", true],
  ]);
});

test("planManifest lists each kind's .1 at the script it derives, with its pool, and the list reads back to the same bytes", async () => {
  const deps = on("regtest");
  const manifest = await plan(deps);
  const world = await openWorld(manifest, deps);
  assert.equal(manifest.duel.roundCap, 20);
  assert.deepEqual(manifest.modules!.find((m) => m.id === "duel.1")?.args, manifest.duel);
  assert.deepEqual(manifest.modules!.map((e) => [e.id, e.script, e.pool, e.status]), [
    ["wilds.1", hex.encode(world.wilds.pkScript), { coins: STOCK.coins, sats: STOCK.sats, trophy: STOCK.trophy }, "open"],
    ["duel.1", hex.encode(world.duel.pkScript), { coins: POOL_COINS, sats: POOL_SATS }, "open"],
    ["deathMatch.1", hex.encode(world.deathMatch.pkScript), { coins: POOL_COINS, sats: POOL_SATS }, "open"],
  ]);
  const text = serializeManifest(manifest);
  assert.equal(serializeManifest(parseManifest(JSON.parse(text))), text);
});

test("a listed module whose script is not the one this build derives is refused at open", async () => {
  const deps = on("regtest");
  const manifest = await plan(deps);
  const [wilds, duel, deathMatch] = manifest.modules!;
  const nowhere = "5120" + "00".repeat(32);
  await assert.rejects(openWorld({ ...manifest, modules: [wilds!, { ...duel!, script: nowhere }, deathMatch!] }, deps), /duel.1: recomputed script [0-9a-f]+ is not the manifest's 5120(00){32}/);
  await assert.rejects(openWorld({ ...manifest, duel: { ...manifest.duel, poolWindow: 68_401 } }, deps), new RegExp(`duel.1: recomputed script [0-9a-f]+ is not the manifest's ${duel!.script}`));
  const second = { ...duel!, id: "duel.2", args: { ...duel!.args, poolWindow: 68_401 }, script: nowhere };
  await assert.rejects(openWorld(adding(manifest, second), deps), /duel.2: recomputed script [0-9a-f]+ is not the manifest's 5120(00){32}/);
  const script = [...(await instantiate(adding(manifest, second), deps)).modules.values()].find((m) => m.id === "duel.2")!.script;
  const world = await openWorld(parseManifest(JSON.parse(serializeManifest(adding(manifest, { ...second, script })))), deps);
  const m = moduleAt(world, hex.decode(script.slice(4)));
  assert.deepEqual([m?.id, m?.contract && hex.encode(m.contract.pkScript)], ["duel.2", script]);
  assert.notEqual(script, duel!.script);
});

test("a listed module whose artifact this build lacks opens, known by its script alone and never derived", async () => {
  const deps = on("regtest");
  const manifest = await plan(deps);
  const later: ModuleEntry = {
    id: "duel.2", kind: "duel", artifact: "duel_v2", codeHash: "sha256:" + "00".repeat(32), args: { poolWindow: 68_400, roundCap: 4 },
    script: "5120" + "77".repeat(32), pool: { coins: 2, sats: 330n }, status: "open",
  };
  const world = await openWorld(parseManifest(JSON.parse(serializeManifest(adding(manifest, later)))), deps);
  const program = new Uint8Array(32).fill(0x77);
  assert.deepEqual({ ...moduleAt(world, program) }, { ...later, contract: undefined });
  assert.equal(servedKind(world, program), undefined);
  assert.deepEqual(served(world).map((m) => m.id), ["wilds.1", "duel.1", "deathMatch.1"]);
  assert.deepEqual([...(await openWorld({ ...manifest, modules: [later] }, deps)).modules.values()].map((m) => m.id), ["wilds.1", "duel.1", "deathMatch.1", "duel.2"]);
  const [wilds, duel, deathMatch] = manifest.modules!;
  await assert.rejects(openWorld({ ...manifest, modules: [wilds!, { ...duel!, artifact: "duel_v2" }, deathMatch!] }, deps), /duel.1: this build cannot derive the world's first duel/);
});

test("a listed module of this build's artifact must carry its codeHash, be of its kind and take only its fields", async () => {
  const deps = on("regtest");
  const manifest = await plan(deps);
  const duel = manifest.modules![1]!;
  const open = (e: Partial<ModuleEntry>) => openWorld(adding(manifest, { ...duel, id: "duel.2", ...e }), deps);
  await assert.rejects(open({ codeHash: "sha256:" + "00".repeat(32) }), new RegExp(`duel.2: this build's duel artifact is ${duel.codeHash}, not sha256:(00){32}`));
  await assert.rejects(open({ id: "wilds.2", kind: "wilds", args: { stockWindow: 50_400, trophy: manifest.wilds.trophy } }), /wilds.2: the duel artifact is a Duel, not a wilds/);
  await assert.rejects(open({ args: { ...duel.args, stockWindow: 86_400 } }), /duel.2: this build's duel artifact takes no stockWindow/);
  await assert.rejects(open({ args: { ...duel.args, roundCap: 6 } }), /duel.2: args.roundCap: expected a positive multiple of 4 of at most 20/);
});

test("every leaf of a module artifact is a covenant function on the operator's key, which Offer's exit and Hero's tag are not", () => {
  for (const artifact of [wildsArtifact, duelArtifact, deathMatchArtifact]) covenantOnly(artifact);
  assert.throws(() => covenantOnly(offerArtifact), /Offer.exit: not a covenant function on the operator's key/);
  assert.throws(() => covenantOnly(heroArtifact), /Hero.tag: not a covenant function on the operator's key/);
});
