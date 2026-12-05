import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { schnorr } from "@noble/curves/secp256k1.js";
import { base64, hex } from "@scure/base";
import { CSVMultisigTapscript, DefaultVtxo, SingleKey, Transaction, asset, type ExtendedVirtualCoin } from "@arkade-os/sdk";
import { p2tr } from "../../world/address.ts";
import type { Destination } from "../../world/card.ts";
import { MAX_BUYER_COINS, buildForge, forgeItem, kindId, type Forging } from "../../world/forge.ts";
import { CATALOG, planManifest } from "../../world/genesis.ts";
import type { Coin } from "../../world/ledger.ts";
import { openWorld, type Deps, type World } from "../../world/world.ts";
import { Game } from "../game.ts";
import { plain } from "../plain.ts";
import { assetLabel, type Player } from "../wallet.ts";
import {
  BUSY, CLOSED, FORGE_FLOOR, NO_FORGE, blocked, chooseCoins, digestIdentity, effectOf, forgeDigests, forgeLines, forgeNotice, forgeState, forgeWhat, readForge, rowsOf,
} from "./forge.ts";

const opKey = schnorr.getPublicKey(new Uint8Array(32).fill(1));
const prevs = new Map<string, string>();
const deps: Deps = {
  operator: { getInfo: async () => ({
    signerPubkey: "02" + hex.encode(opKey), network: "regtest", unilateralExitDelay: 1024n,
    checkpointTapscript: hex.encode(CSVMultisigTapscript.encode({ timelock: { type: "seconds", value: 1024n }, pubkeys: [opKey] }).script),
  }) } as Deps["operator"],
  indexer: { getVirtualTxs: async (txids: string[]) => ({ txs: txids.map((id) => prevs.get(id)!) }) } as unknown as Deps["indexer"],
};
/** The id of a transaction paying `value` to `script`, which the indexer above serves. */
const paid = (script: Uint8Array, value: number) => {
  const prev = new Transaction({ allowUnknownOutputs: true });
  prev.addInput({ txid: new Uint8Array(32).fill(prevs.size + 1), index: 0 });
  prev.addOutput({ script, amount: BigInt(value) });
  prevs.set(prev.id, base64.encode(prev.toPSBT()));
  return prev.id;
};
const trophy = "ab".repeat(32) + "0000";
const gearTxid = "12".repeat(32);
const ready = planManifest(deps, "http://operator", "41".repeat(32), opKey, [{ seqSupply: 1000n, gen0: 1000n, treasury: opKey, price: 10_000n }], 43_200,
  { trophy, stockWindow: 50_400 }, undefined, undefined, { txid: gearTxid, ctrl: asset.AssetId.create(gearTxid, 0).toString(), kinds: CATALOG })
  .then((m) => openWorld(m, deps));
const now = 1_800_000_000;
const holding = (n: bigint | string, ...more: [string, bigint][]) =>
  ({ assets: [{ assetId: trophy, amount: n }, ...more.map(([assetId, amount]) => ({ assetId, amount }))] });

test("each kind's effect is its entry in the engine's GEAR table, in words", () => {
  assert.deepEqual([1, 2, 3, 4].map((k) => effectOf(k)), ["attack +4%", "defence +8%", "initiative +2", "fortune +2"]);
  assert.equal(effectOf(1, [{ stat: "atk", pct: 4, flat: 2 }]), "attack +4% and +2");
  for (const k of [0, 5, 1.5]) assert.equal(effectOf(k), "no effect");
});

test("the buyer's coins are the fewest that hold the price, largest first; too little names what is missing; more than MAX_BUYER_COINS is refused", () => {
  const a = holding(2n), b = holding("5"), c = holding(3n), bare = { assets: [] }, other = { assets: [{ assetId: "cd".repeat(34), amount: 9n }] };
  assert.deepEqual(chooseCoins([a, bare, b, c, other], trophy, 4n), { coins: [b] });
  assert.deepEqual(chooseCoins([a, b, c], trophy, 7n), { coins: [b, c] });
  assert.deepEqual(chooseCoins([a, b, c], trophy, 10n), { coins: [b, c, a] });
  assert.deepEqual(chooseCoins([a, bare, other], trophy, 6n), { missing: 4n });
  assert.deepEqual(chooseCoins([], trophy, 4n), { missing: 4n });
  const ones = Array.from({ length: MAX_BUYER_COINS + 2 }, () => holding(1n));
  assert.deepEqual(chooseCoins(ones, trophy, BigInt(MAX_BUYER_COINS)), { coins: ones.slice(0, MAX_BUYER_COINS) });
  assert.deepEqual(chooseCoins(ones, trophy, BigInt(MAX_BUYER_COINS + 1)), { spread: MAX_BUYER_COINS + 1 });
  assert.equal(blocked({ missing: 2n }), "2 TROPHY missing");
  assert.equal(blocked({ spread: 8 }), `This takes 8 of your TROPHY coins; a forge takes at most ${MAX_BUYER_COINS}.`);
  assert.equal(blocked({ coins: [b] }), null);
});

test("the catalog has a row per kind with the manifest's price and the wallet's count, and no count or choice before the wallet is read", async () => {
  const g = (await ready).manifest.gear!;
  const rows = rowsOf(g, trophy, [holding(4n, [kindId(g, 3), 1n]), holding(0n, [kindId(g, 3), 2n], [kindId(g, 1), 1n])]);
  assert.deepEqual(rows.map((r) => [r.kind, r.name, r.effect, r.price, r.held, blocked(r.choice!)]), [
    [1, "Iron Blade", "attack +4%", 6n, 1n, "2 TROPHY missing"],
    [2, "Oak Ward", "defence +8%", 6n, 0n, "2 TROPHY missing"],
    [3, "Swift Boots", "initiative +2", 4n, 3n, null],
    [4, "Lucky Charm", "fortune +2", 9n, 0n, "5 TROPHY missing"],
  ]);
  assert.deepEqual(rowsOf(g, trophy, undefined).map((r) => [r.name, r.held, r.choice]), CATALOG.map((k) => [k.name, undefined, undefined]));
});

const listed = (g: { script: string; ctrl: string }, o: Partial<Coin> = {}): Coin => ({
  txid: "fe".repeat(32), vout: 0, value: 330, script: g.script, isSpent: false, isUnrolled: false, arkTxId: "", expiresAt: now + 86_400,
  assets: [{ assetId: g.ctrl, amount: "1" }], commitmentTxids: [], ...o,
});
const frozen = (g: { script: string; ctrl: string }, o: Partial<Coin> = {}) => listed(g, { ...o, isUnrolled: true });

test("the Forge is open while a Forge coin can be spent now, closed once every unspent GEAR_CTRL coin is frozen, and busy otherwise", async () => {
  const g = (await ready).manifest.gear!;
  const fresh = listed(g), near = listed(g, { expiresAt: now + FORGE_FLOOR + 60 }), spent = listed(g, { isSpent: true }), cold = frozen(g);
  assert.deepEqual(forgeState(g, [spent, near, fresh], now), { kind: "open", coins: [fresh] });
  for (const c of [listed(g, { expiresAt: now + FORGE_FLOOR + 61 }), listed(g, { expiresAt: undefined })]) assert.equal(forgeState(g, [c], now).kind, "open");
  const busy = [[near], [listed(g, { arkTxId: "aa".repeat(32) })], [spent], [], [listed(g, { assets: [{ assetId: g.ctrl, amount: "2" }] })], [cold, near],
    [frozen(g, { isSpent: true })]];
  for (const coins of busy) assert.equal(forgeState(g, coins, now).kind, "busy", JSON.stringify(coins));
  for (const coins of [[cold], [cold, frozen(g, { vout: 1 }), spent]]) assert.equal(forgeState(g, coins, now).kind, "closed");
});

test("the Forge is read from its spendable coins, from every listed coin only when none is open, and a failed read says so instead of showing an empty Forge", async (t) => {
  const w = await ready, g = w.manifest.gear!;
  const row = (c: Coin) => ({
    outpoint: { txid: c.txid, vout: c.vout }, amount: String(c.value), script: c.script, isSpent: c.isSpent, isUnrolled: c.isUnrolled,
    arkTxid: c.arkTxId, expiresAt: String(c.expiresAt), assets: c.assets, commitmentTxids: [],
  });
  const asked: boolean[] = [];
  let lists: { spendable: Coin[]; any: Coin[] } | undefined;
  for (const quiet of ["warn", "info"] as const) t.mock.method(console, quiet, () => {});
  t.mock.method(globalThis, "fetch", async (input: string) => {
    const spendable = String(input).includes("spendableOnly=true");
    asked.push(spendable);
    return lists ? new Response(JSON.stringify({ vtxos: (spendable ? lists.spendable : lists.any).map(row) })) : new Response("down", { status: 500 });
  });
  lists = { spendable: [listed(g)], any: [] };
  assert.equal((await readForge(w, now)).kind, "open");
  lists = { spendable: [], any: [frozen(g), listed(g, { isSpent: true })] };
  assert.equal((await readForge(w, now)).kind, "closed");
  lists = { spendable: [listed(g, { arkTxId: "aa".repeat(32) })], any: [listed(g, { isSpent: true }), listed(g, { arkTxId: "aa".repeat(32) })] };
  assert.equal((await readForge(w, now)).kind, "busy");
  assert.deepEqual(asked, [true, true, false, true, false]);
  lists = undefined;
  const failed = await readForge(w, now).then(() => assert.fail("a failed read resolved"), (e: unknown) => plain("Could not read the Forge", e));
  assert.deepEqual(forgeNotice({ error: failed }), { tone: "bad", text: "Could not read the Forge (HTTP 500)." });
  assert.deepEqual(forgeNotice(null), { tone: "wait", text: "Reading the Forge…" });
  assert.deepEqual(forgeNotice({ value: { kind: "busy" } }), { tone: "wait", text: BUSY });
  assert.deepEqual(forgeNotice({ value: { kind: "closed" } }), { tone: "bad", text: CLOSED });
  assert.equal(forgeNotice({ value: { kind: "open", coins: [listed(g)] } }), null);
});

test("a world without gear has no Forge: the card says so and nothing reads one", async () => {
  const w = await ready;
  const { gear: _, ...bare } = w.manifest;
  assert.equal(forgeWhat({ manifest: bare }), NO_FORGE);
  assert.notEqual(forgeWhat(w), NO_FORGE);
  await assert.rejects(readForge({ ...w, manifest: bare }, now), new RegExp(NO_FORGE));
});

test("assetLabel names a catalog item by its kind, TROPHY as TROPHY, and any other asset by its id", async () => {
  const w = await ready, g = w.manifest.gear!;
  assert.deepEqual([1, 2, 3, 4].map((k) => assetLabel(w, kindId(g, k))), CATALOG.map((k) => k.name));
  assert.equal(assetLabel(w, trophy), "TROPHY");
  assert.equal(assetLabel(w, g.ctrl), `Asset ${g.ctrl.slice(0, 8)}…`);
  const { gear: _, ...bare } = w.manifest;
  assert.equal(assetLabel({ manifest: bare }, kindId(g, 1)), `Asset ${kindId(g, 1).slice(0, 8)}…`);
});

test("the sheet's lines name each coin spent, the price burned, the item minted and everything that comes back", async () => {
  const w = await ready, g = w.manifest.gear!;
  const buyer = (value: number, ...assets: [string, bigint][]) =>
    ({ txid: "bb".repeat(32), vout: 0, value, assets: assets.map(([assetId, amount]) => ({ assetId, amount })) }) as unknown as ExtendedVirtualCoin;
  const f: Forging = { forge: listed(g), kind: 3, coins: [buyer(330, [trophy, 3n]), buyer(500, [trophy, 2n], [kindId(g, 1), 1n])], to: p2tr(opKey) };
  assert.deepEqual(forgeLines(w, f), [
    "Spends these 2 coins from your wallet: 330 sat and 3 TROPHY; 500 sat and 2 TROPHY and 1 Iron Blade.",
    "Burns exactly 4 TROPHY.",
    "Mints one Swift Boots to your wallet.",
    "Returns every other sat and unit to your wallet: 830 sat, 1 TROPHY, 1 Iron Blade.",
    "The Forge keeps its control unit.",
  ]);
  const exact = forgeLines(w, { ...f, coins: [buyer(330, [trophy, 4n], [kindId(g, 3), 2n])] });
  assert.equal(exact[0], "Spends this coin from your wallet: 330 sat and 4 TROPHY and 2 Swift Boots.");
  assert.equal(exact[3], "Returns every other sat and unit to your wallet: 330 sat, 2 Swift Boots.");
});

test("FORGE_FLOOR is the floor forge.ark refuses a forge within", () => {
  const source = readFileSync(new URL("../../../contracts/modules/forge.ark", import.meta.url), "utf8");
  assert.equal(Number(/const int FORGE_FLOOR = (\d+);/.exec(source)?.[1]), FORGE_FLOOR);
});

test("the digests the sheet shows are the sighashes the SDK's identity signs, and forgeItem through game.signer of them forges", async () => {
  const w = await ready, g = w.manifest.gear!;
  const priv = new Uint8Array(32).fill(7), key = schnorr.getPublicKey(priv);
  const vtxo = new DefaultVtxo.Script({ pubKey: key, serverPubKey: opKey, csvTimelock: DefaultVtxo.Script.DEFAULT_TIMELOCK });
  const coinOf = (txid: string, n: bigint) => ({
    txid, vout: 0, value: 330, script: hex.encode(vtxo.pkScript), assets: [{ assetId: trophy, amount: n }], status: { confirmed: false }, createdAt: new Date(),
    isUnrolled: false, forfeitTapLeafScript: vtxo.forfeit(), proofTapLeafScript: vtxo.forfeit(), tapTree: vtxo.encode(),
  }) as ExtendedVirtualCoin;
  const forge = listed(g, { txid: paid(hex.decode(g.script), 330) });
  const f: Forging = { forge, kind: 3, coins: [coinOf(paid(vtxo.pkScript, 330), 3n), coinOf(paid(vtxo.pkScript, 330), 1n)], to: p2tr(key) };
  const shown = await forgeDigests(w, f, key);
  assert.equal(shown.length, 4);
  assert.deepEqual((await forgeDigests(w, f, key)).map(hex.encode), shown.map(hex.encode), "the same forge, the same digests");

  const { arkTx, checkpoints } = await buildForge(w, f);
  const sdk = SingleKey.fromPrivateKey(priv);
  const sdkSigs = [
    ...[1, 2].map(async (i) => (await sdk.sign(arkTx, [i])).getInput(i).tapScriptSig!),
    ...[1, 2].map(async (i) => (await sdk.sign(checkpoints[i]!, [0])).getInput(0).tapScriptSig!),
  ];
  for (const [i, sigs] of (await Promise.all(sdkSigs)).entries()) {
    assert.equal(sigs.length, 1);
    assert.ok(schnorr.verify(sigs[0]![1], shown[i]!, key), `the SDK's signature ${i} is over the digest shown`);
  }

  const asked: string[] = [];
  const player = { sign: async (d: Uint8Array) => { asked.push(hex.encode(d)); return schnorr.sign(d, priv); } } as unknown as Player;
  const game = new Game(w, player, {} as Destination, Promise.resolve(false));
  await assert.rejects(game.signer(shown.slice(1))(shown[0]!), /not the digest the page showed/);
  let finals: string[] = [];
  const operator = {
    submitTx: async (tx: string, cps: string[]) => ({ arkTxid: Transaction.fromPSBT(base64.decode(tx)).id, finalArkTx: tx, signedCheckpointTxs: cps }),
    finalizeTx: async (_: string, cps: string[]) => { finals = cps; },
  };
  await forgeItem({ ...w, operator } as unknown as World, f, digestIdentity(key, game.signer(shown)));
  assert.deepEqual(asked.sort(), shown.map(hex.encode).sort());
  for (const [i, cp] of finals.entries()) {
    const sigs = Transaction.fromPSBT(base64.decode(cp)).getInput(0).tapScriptSig ?? [];
    assert.equal(sigs.length, i === 0 ? 0 : 1, `checkpoint ${i}: the buyer signs its own two and not the Forge's`);
  }
  await assert.rejects(digestIdentity(key, game.signer(shown)).sign(arkTx, [0]), /input 0 has no leaf this key signs/);
});
