import { test } from "node:test";
import assert from "node:assert/strict";
import { schnorr } from "@noble/curves/secp256k1.js";
import { hex } from "@scure/base";
import { CSVMultisigTapscript, asset } from "@arkade-os/sdk";
import { renewPool } from "../world/duel.ts";
import { CATALOG, planManifest } from "../world/genesis.ts";
import { serialOf } from "../world/kernel.ts";
import type { Coin } from "../world/ledger.ts";
import { openWorld, type Contract, type Deps, type World } from "../world/world.ts";
import { LANE_WINDOW, RENEWED_SKIP, SKIP_MARGIN, dueRenewals, publisherSigner, renewal } from "./renewals.ts";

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
const gearTxid = "12".repeat(32);
const worldOf = async (renewWindow: number, deathMatchWindow?: number, withGear = false) => openWorld(await planManifest(deps, "http://operator", "41".repeat(32), publisher,
  [{ seqSupply: 2n, gen0: 2n, treasury: signer, price: 10_000n }], renewWindow, { trophy: "ab".repeat(32) + "0000", stockWindow: renewWindow + 7_200 },
  undefined, deathMatchWindow, withGear ? { txid: gearTxid, ctrl: asset.AssetId.create(gearTxid, 0).toString(), kinds: CATALOG } : undefined), deps);
const now = 1_800_000_000;
const at = (script: string, left: number | undefined, isSpent = false): Coin => ({
  txid: "aa".repeat(32), vout: 0, value: 330, script, isSpent, isUnrolled: false, arkTxId: "", expiresAt: left === undefined ? undefined : now + left, assets: [], commitmentTxids: [],
});
const vouts = (coins: Coin[]) => coins.map((c, vout) => ({ ...c, vout }));
const control = (world: World, c: Coin): Coin => ({ ...c, assets: [{ assetId: world.assets.heroCtrl, amount: "1" }] });

test("the keeper finds the lane, stock and pool coins inside their own windows, and no spent coin, other script or coin of a batch it made", async () => {
  const world = await worldOf(43_200);
  const { lanes, wilds, duel } = world.manifest;
  const lane = lanes[0]!.script, stock = hex.encode(world.wilds.pkScript), pool = hex.encode(world.duel.pkScript);
  const batch = "cc".repeat(32);
  const coins = vouts([
    control(world, at(lane, 43_199)), control(world, at(lane, 43_200)), at(stock, wilds.stockWindow - 1), at(stock, wilds.stockWindow),
    at(pool, duel.poolWindow - 1), at(pool, duel.poolWindow), control(world, at(lane, undefined)), control(world, at(lane, 0, true)), at("51", 0),
    { ...at(pool, duel.poolWindow - 2), commitmentTxids: [batch] },
  ]);
  const due = (renewed?: Set<string>) => dueRenewals(world, coins, now, renewed).map((d) => [d.kind, d.coin.vout]);
  assert.deepEqual(due(new Set([batch])), [["lane", 6], ["lane", 0], ["stock", 2], ["pool", 4]]);
  assert.deepEqual(due(), [["lane", 6], ["lane", 0], ["stock", 2], ["pool", 9], ["pool", 4]]);
});

test("a coin of the keeper's own batch waits out the skip only if it outlives the skip and its margin", async () => {
  const world = await worldOf(43_200);
  const batch = "cc".repeat(32);
  const ofBatch = (left: number | undefined) => ({ ...at(hex.encode(world.duel.pkScript), left), commitmentTxids: [batch] });
  const coins = vouts([ofBatch(RENEWED_SKIP + SKIP_MARGIN), ofBatch(RENEWED_SKIP + SKIP_MARGIN + 1), ofBatch(undefined)]);
  assert.deepEqual(dueRenewals(world, coins, now, new Set([batch])).map((d) => d.coin.vout), [2, 0]);
});

test("in a world whose window is longer than a day, a lane waits for its contract's one-day window", async () => {
  const world = await worldOf(172_800);
  const lane = world.manifest.lanes[0]!.script;
  assert.deepEqual(dueRenewals(world, vouts([control(world, at(lane, LANE_WINDOW - 1)), control(world, at(lane, LANE_WINDOW))]), now).map((d) => d.coin.vout), [0]);
});

test("each kind renews through its own contract's renew, whose script checks the publisher's key; the pool's is renewPool", async () => {
  const world = await worldOf(43_200);
  const sign = async () => new Uint8Array(64);
  const pool = at(hex.encode(world.duel.pkScript), 0);
  assert.deepEqual(renewPool(world.duel, pool, sign), { legs: [{ coin: pool, contract: world.duel, fn: "renew", signer: sign }] });
  for (const [kind, contract] of [["lane", world.lane(0n)], ["stock", world.wilds], ["pool", world.duel]] as const) {
    const coin = at(hex.encode(contract.pkScript), 0);
    assert.deepEqual(renewal(world, { kind, coin }, sign).legs, [{ coin, contract, fn: "renew", signer: sign }], kind);
    assert.ok(hex.encode(contract.vtxoScript.functionByName("renew")!.arkadeScript!).includes(world.manifest.publisher), kind);
  }
});

test("among every contract a world with a Forge names, the publisher's key is in six leaves only: the vault's bind and the lane's, Forge's, stock's and both pools' renew", async () => {
  const world = await worldOf(43_200, undefined, true);
  const other = schnorr.getPublicKey(new Uint8Array(32).fill(3));
  const made: Record<string, Contract> = { lane: world.lane(0n), hero: world.hero(serialOf(0n, 0n)), offer: world.offer(other, other), fund: world.fund(other) };
  const plain = ["manifest", "worldId", "assets", "heroScript", "heroConstants", "client", "operator", "indexer"];
  const contracts = Object.entries(world).filter(([name]) => !plain.includes(name)).map(([name, v]) => [name, made[name] ?? v] as [string, Contract]);
  const holding = contracts.flatMap(([name, c]) => {
    assert.ok(c?.vtxoScript, `${name}: a contract, made above, or listed as plain`);
    assert.equal(c.vtxoScript.compiled.length, c.vtxoScript.scripts.length, `${name}: every leaf is a function`);
    return c.vtxoScript.compiled.filter((f) => [f.leafScript, f.arkadeScript ?? new Uint8Array(0), ...f.signerKeys]
      .some((b) => hex.encode(b).includes(world.manifest.publisher))).map((f) => `${name}.${f.name}`);
  });
  assert.deepEqual(holding.sort(), ["deathMatch.renew", "duel.renew", "forge.renew", "lane.renew", "vault.bind", "wilds.renew"]);
});

test("the DeathMatch pool's coins, whose renew checks the publisher's key as the Duel pool's does, are renewed like the Duel pool's, inside their own window", async () => {
  const world = await worldOf(43_200, 70_000);
  const { duel, deathMatch } = world.manifest;
  const match = hex.encode(world.deathMatch.pkScript), pool = hex.encode(world.duel.pkScript);
  assert.ok(hex.encode(world.deathMatch.vtxoScript.functionByName("renew")!.arkadeScript!).includes(world.manifest.publisher));
  const coins = vouts([
    at(match, 0), at(pool, duel.poolWindow), at(match, deathMatch.poolWindow - 1), at(match, deathMatch.poolWindow), at(match, duel.poolWindow), at(pool, duel.poolWindow - 1),
  ]);
  const due = dueRenewals(world, coins, now);
  assert.deepEqual(due.map((d) => [d.coin.script === match ? "deathMatch" : d.kind, d.coin.vout]), [["deathMatch", 0], ["pool", 5], ["deathMatch", 4], ["deathMatch", 2]]);
  const sign = async () => new Uint8Array(64);
  assert.deepEqual(renewal(world, due[0]!, sign).legs, [{ coin: coins[0], contract: world.deathMatch, fn: "renew", signer: sign }]);
});

test("Forge coins holding their GEAR_CTRL unit renew in the lanes' first rank and window through Forge.renew; a Forge-address coin without one unit is left out", async () => {
  const world = await worldOf(43_200, undefined, true);
  const gear = world.manifest.gear!;
  const lane = world.manifest.lanes[0]!.script, stock = hex.encode(world.wilds.pkScript), pool = hex.encode(world.duel.pkScript);
  const holding = (units: string) => (c: Coin): Coin => ({ ...c, assets: [{ assetId: gear.ctrl, amount: units }] });
  const forge = holding("1");
  const coins = vouts([
    { ...at(stock, 9_000), assets: [{ assetId: world.manifest.wilds.trophy, amount: "5" }] }, forge(at(gear.script, 43_199)), forge(at(gear.script, 43_200)),
    at(gear.script, 0), control(world, at(lane, 20_000)), forge(at(gear.script, 10)), holding("2")(at(gear.script, 5)), at(pool, 100),
  ]);
  assert.deepEqual(dueRenewals(world, coins, now).map((d) => [d.kind, d.coin.vout]), [["forge", 5], ["lane", 4], ["forge", 1], ["stock", 0], ["pool", 7]]);
  const sign = async () => new Uint8Array(64);
  const [coin] = coins.slice(5);
  assert.deepEqual(renewal(world, { kind: "forge", coin: coin! }, sign).legs, [{ coin, contract: world.forge, fn: "renew", signer: sign }]);
});

test("the publisher's renewals take the lane's own coin first, ahead of coins anyone pays to the lane's, the stock's or the pool's address, and leave out a lane-address coin without the control unit", async () => {
  const world = await worldOf(43_200);
  const lane = world.manifest.lanes[0]!.script, stock = hex.encode(world.wilds.pkScript), pool = hex.encode(world.duel.pkScript);
  const paid = Array.from({ length: 999 }, (_, i) => at([lane, stock, pool][i % 3]!, 0));
  const due = dueRenewals(world, vouts([...paid, control(world, at(lane, 0))]), now);
  assert.deepEqual(
    { lanePosition: due.findIndex((d) => d.coin.vout === 999), laneCoinsWithoutControl: due.filter((d) => d.kind === "lane" && !d.coin.assets.some((a) => a.assetId === world.assets.heroCtrl)).length },
    { lanePosition: 0, laneCoinsWithoutControl: 0 },
  );
});

test("a round takes the lane coins, then the stock coins holding TROPHY, then the four soonest to expire of the other stock and pool coins, whoever paid them", async () => {
  const world = await worldOf(43_200);
  const lane = world.manifest.lanes[0]!.script, stock = hex.encode(world.wilds.pkScript), pool = hex.encode(world.duel.pkScript);
  const trophy = (c: Coin): Coin => ({ ...c, assets: [{ assetId: world.manifest.wilds.trophy, amount: "5" }] });
  const coins = vouts([
    at(lane, 10), at(stock, 20), at(pool, 30), control(world, at(lane, 40_000)), trophy(at(stock, 9_000)), trophy(at(stock, 8_000)),
    at(stock, 500), at(pool, 400), at(pool, 300), at(stock, 600), at(pool, 100), at(stock, undefined),
  ]);
  assert.deepEqual(dueRenewals(world, coins, now).map((d) => [d.kind, d.coin.vout]),
    [["lane", 3], ["stock", 5], ["stock", 4], ["stock", 11], ["stock", 1], ["pool", 2], ["pool", 10]]);
});

test("a lane a breeding tied to an older batch is due a minute from expiry, though it also descends from the keeper's last batch", async () => {
  const world = await worldOf(43_200);
  const keepers = "cc".repeat(32), older = "dd".repeat(32);
  const lane = { ...control(world, at(world.manifest.lanes[0]!.script, 60)), commitmentTxids: [keepers, older] };
  assert.deepEqual(dueRenewals(world, [lane], now, new Set([keepers])).map((d) => d.kind), ["lane"]);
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
