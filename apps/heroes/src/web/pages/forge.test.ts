import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, rmdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { schnorr, secp256k1 } from "@noble/curves/secp256k1.js";
import { base64, hex } from "@scure/base";
import { SigHash } from "@scure/btc-signer";
import { tapLeafHash } from "@scure/btc-signer/payment.js";
import { CSVMultisigTapscript, DefaultVtxo, Extension, SingleKey, Transaction, arkade, asset, type ExtendedVirtualCoin } from "@arkade-os/sdk";
import { FIRST_DUEL_ROUND_CAP, rating } from "../../engine/duel.ts";
import { GEAR, K, block, equip, levelOf } from "../../engine/fight.ts";
import { p2tr } from "../../world/address.ts";
import type { Destination } from "../../world/card.ts";
import { FORGE_COINS, MAX_BUYER_COINS, MAX_GROUPS, buildForge, forgeItem, forgeSpec, kindId, signForge, type Forging } from "../../world/forge.ts";
import { api } from "../../server/api.ts";
import { openForgeFinishes } from "../../server/forge-finishes.ts";
import type { Offers } from "../../server/offers.ts";
import { CATALOG, planManifest } from "../../world/genesis.ts";
import type { Coin } from "../../world/ledger.ts";
import { openWorld, type Deps, type World } from "../../world/world.ts";
import { finishForges, keepForge, startedForges } from "../forges.ts";
import { acceptorChance } from "../duels.ts";
import { Game } from "../game.ts";
import { plain } from "../plain.ts";
import { assetLabel, type Player } from "../wallet.ts";
import {
  ANSWER_DIFFERS, BUSY, CLOSED, COIN_DIFFERS, FORGE_FLOOR, NOT_SIGNED, NO_FORGE, blocked, chooseCoins, digestIdentity, effectOf, forgeDigests, forgeLines, forgeNotice, forgeRefusal,
  forgeState, forgeWhat, gearPreview, readForge, rowsOf,
} from "./forge.ts";
import { TRIAL_COUNT, gearTrials, trialReplay, type TrialSetup } from "./gearTrials.ts";

const opSeed = new Uint8Array(32).fill(1);
const opKey = schnorr.getPublicKey(opSeed);
const prevs = new Map<string, string>();
const deps: Deps = {
  operator: { getInfo: async () => ({
    signerPubkey: "02" + hex.encode(opKey), network: "regtest", unilateralExitDelay: 1024n,
    checkpointTapscript: hex.encode(CSVMultisigTapscript.encode({ timelock: { type: "seconds", value: 1024n }, pubkeys: [opKey] }).script),
  }) } as Deps["operator"],
  indexer: { getVirtualTxs: async (txids: string[]) => ({ txs: txids.map((id) => prevs.get(id)!) }) } as unknown as Deps["indexer"],
};
/** The id of a transaction paying `value` and `units` to `script`, which the indexer above serves. */
const paid = (script: Uint8Array, value: number, units: readonly [string, bigint][] = []) => {
  const prev = new Transaction({ allowUnknownOutputs: true });
  prev.addInput({ txid: new Uint8Array(32).fill(prevs.size + 1), index: 0 });
  prev.addOutput({ script, amount: BigInt(value) });
  if (units.length) {
    prev.addOutput(Extension.create([asset.Packet.create(units.map(([id, n]) =>
      asset.AssetGroup.create(asset.AssetId.fromString(id), null, [], [asset.AssetOutput.create(0, n)], [])))]).txOut());
  }
  prevs.set(prev.id, base64.encode(prev.toPSBT()));
  return prev.id;
};
const trophy = "ab".repeat(32) + "0000";
const gearTxid = "12".repeat(32);
const gearCtrl = asset.AssetId.create(gearTxid, 0).toString();
const ready = planManifest(deps, "http://operator", "41".repeat(32), opKey, [{ seqSupply: 1000n, gen0: 1000n, treasury: opKey, price: 10_000n }], 43_200,
  { trophy, stockWindow: 50_400 }, undefined, undefined, { txid: gearTxid, ctrl: gearCtrl, kinds: CATALOG })
  .then((m) => openWorld(m, deps));
const now = 1_800_000_000;
const holding = (n: bigint | string, ...more: [string, bigint][]) =>
  ({ assets: [{ assetId: trophy, amount: n }, ...more.map(([assetId, amount]) => ({ assetId, amount }))] });
/** GEAR_CTRL and one item: the groups a forge moves beside the buyer's coins'. */
const alsoMoves = [gearCtrl, kindId({ txid: gearTxid }, 3)];
const junk = (n: number): [string, bigint][] => Array.from({ length: n }, (_, i) => [kindId({ txid: "99".repeat(32) }, i + 1), 1n]);

const buyerPriv = new Uint8Array(32).fill(7), buyerKey = schnorr.getPublicKey(buyerPriv);
const vtxo = new DefaultVtxo.Script({ pubKey: buyerKey, serverPubKey: opKey, csvTimelock: DefaultVtxo.Script.DEFAULT_TIMELOCK });
/** A buyer coin as the listing has it, paid by a transaction holding `held` at that output; `held` defaults to the listing. */
const buyerCoin = (says: readonly [string, bigint][], o: { held?: readonly [string, bigint][]; value?: number; paid?: number; to?: Uint8Array } = {}) => ({
  txid: paid(o.to ?? vtxo.pkScript, o.paid ?? o.value ?? 330, o.held ?? says), vout: 0, value: o.value ?? 330,
  script: hex.encode(vtxo.pkScript), assets: says.map(([assetId, amount]) => ({ assetId, amount })),
  status: { confirmed: false }, createdAt: new Date(), isUnrolled: false,
  forfeitTapLeafScript: vtxo.forfeit(), proofTapLeafScript: vtxo.forfeit(), tapTree: vtxo.encode(),
}) as ExtendedVirtualCoin;

test("each kind's effect is its entry in the engine's GEAR table, in words", () => {
  assert.deepEqual([1, 2, 3, 4].map((k) => effectOf(k)), ["attack +4%", "defence +8%", "initiative +2", "fortune +2"]);
  assert.equal(effectOf(1, [{ stat: "atk", pct: 4, flat: 2 }]), "attack +4% and +2");
  for (const k of [0, 5, 1.5]) assert.equal(effectOf(k), "no effect");
});

test("the fitting shows actual rounded stats, rating and the first level that changes a bonus", () => {
  const genome = new Uint8Array(32);
  assert.deepEqual(gearPreview(genome, 0n, 1).next, { level: 10, bonus: 1 });
  for (const xp of [0n, 2_499n, 2_500n, 50_000n, 240_100n]) {
    const level = levelOf(xp), bare = block(genome, level);
    for (const [i, { stat }] of GEAR.entries()) {
      const next = equip(bare, i + 1), view = gearPreview(genome, xp, i + 1);
      assert.deepEqual([view.before, view.after, view.rating, view.equipped], [bare[stat], next[stat], rating(bare), rating(next)]);
      for (let l = level + 1; l <= K.LEVEL_CAP; l++) {
        const base = block(genome, l);
        const gain = equip(base, i + 1)[stat] - base[stat];
        if (gain === view.after - view.before) continue;
        assert.deepEqual(view.next, { level: l, bonus: gain });
        break;
      }
      if (level === K.LEVEL_CAP || !GEAR[i]!.pct) assert.equal(view.next, undefined);
    }
  }
});

function sample(setup: TrialSetup) {
  const trials = gearTrials(setup);
  let step = trials.next();
  while (!step.done) step = trials.next();
  return step.value;
}

test("the mirror trial matches the Arena acceptor for every item and its bare baseline", () => {
  const genome = new Uint8Array(32), xp = 0n;
  const hero = { serial: 1n, slot: 0, coin: listed({ script: "", ctrl: gearCtrl }), sheet: { genome }, state: { xp } };
  const you = { genome, level: levelOf(xp) };
  const rows = sample({ you, rival: you, side: 1, rounds: FIRST_DUEL_ROUND_CAP });
  const wins = rows.map(r => r.wins);
  assert.equal(wins.length, GEAR.length + 1);
  assert.equal(wins[0], wins[1], "the 4% attack boost rounds to zero for this hero");
  assert.deepEqual(rows[1], rows[0]);
  wins.forEach((n, kind) => assert.equal(n, acceptorChance(hero, hero, FIRST_DUEL_ROUND_CAP, 0, kind) * TRIAL_COUNT));
});

test("short gear trials match both Arena roles and replay every changed result on the same draw", () => {
  const level = 15, xp = BigInt(level * level * K.LEVEL_DIV);
  const you = { genome: new Uint8Array(32), level }, rival = { genome: new Uint8Array(32).fill(3), level };
  const hero = (genome: Uint8Array, serial: bigint) => ({
    serial, slot: 0, coin: listed({ script: "", ctrl: gearCtrl }), sheet: { genome }, state: { xp },
  });
  const mine = hero(you.genome, 1n), theirs = hero(rival.genome, 2n);
  for (const side of [0, 1] as const) {
    const setup = { you, rival, side, rounds: 4 };
    const original = structuredClone(setup);
    const rows = sample(setup);
    assert.ok(rows[3]!.gained.length > 1 && rows[3]!.lost.length > 1);
    for (const [kind, { wins, gained, lost }] of rows.entries()) {
      const chance = side === 1 ? acceptorChance(theirs, mine, 4, 0, kind) : 1 - acceptorChance(mine, theirs, 4, kind, 0);
      assert.equal(wins, chance * TRIAL_COUNT);
      assert.equal(wins, rows[0]!.wins + gained.length - lost.length);
      assert.equal(new Set([...gained, ...lost]).size, gained.length + lost.length);
      for (const draw of [...gained, ...lost]) {
        const bare = trialReplay(setup, draw, 0), worn = trialReplay(setup, draw, kind);
        assert.deepEqual(worn.rounds[0]!.rolls, bare.rounds[0]!.rolls);
        assert.equal(worn.corners[side].item, kind);
        assert.equal(worn.corners[1 - side]!.item, undefined);
        assert.equal(bare.winner === side, lost.includes(draw));
        assert.equal(worn.winner === side, gained.includes(draw));
        assert.ok(worn.rounds.length <= 4 && bare.rounds.length <= 4);
      }
    }
    assert.deepEqual(setup, original);
  }
});

test("a gear replay rejects draws and items outside the trial", () => {
  const you = { genome: new Uint8Array(32), level: 0 };
  const setup: TrialSetup = { you, rival: you, side: 0, rounds: 4 };
  for (const draw of [-1, 0.1, TRIAL_COUNT]) assert.throws(() => trialReplay(setup, draw, 0), RangeError);
  for (const kind of [-1, 0.1, GEAR.length + 1]) assert.throws(() => trialReplay(setup, 0, kind), RangeError);
});

test("the buyer's coins are the fewest that hold the price, largest first; too little names what is missing; more than MAX_BUYER_COINS is refused", () => {
  const a = holding(2n), b = holding("5"), c = holding(3n), bare = { assets: [] }, other = { assets: [{ assetId: "cd".repeat(34), amount: 9n }] };
  assert.deepEqual(chooseCoins([a, bare, b, c, other], trophy, 4n, alsoMoves), { coins: [b] });
  assert.deepEqual(chooseCoins([a, b, c], trophy, 7n, alsoMoves), { coins: [b, c] });
  assert.deepEqual(chooseCoins([a, b, c], trophy, 10n, alsoMoves), { coins: [b, c, a] });
  assert.deepEqual(chooseCoins([a, bare, other], trophy, 6n, alsoMoves), { missing: 4n });
  assert.deepEqual(chooseCoins([], trophy, 4n, alsoMoves), { missing: 4n });
  const ones = Array.from({ length: MAX_BUYER_COINS + 2 }, () => holding(1n));
  assert.deepEqual(chooseCoins(ones, trophy, BigInt(MAX_BUYER_COINS), alsoMoves), { coins: ones.slice(0, MAX_BUYER_COINS) });
  assert.deepEqual(chooseCoins(ones, trophy, BigInt(MAX_BUYER_COINS + 1), alsoMoves), { spread: MAX_BUYER_COINS + 1 });
  assert.equal(blocked({ missing: 2n }), "2 TROPHY missing");
  assert.equal(blocked({ spread: 8 }), `This takes 8 of your TROPHY coins; a forge takes at most ${MAX_BUYER_COINS}.`);
  assert.equal(blocked({ coins: [b] }), null);
});

test("a coin is skipped once it would take a forge past the asset groups the script allows, and what is left says so", async () => {
  const w = await ready, g = w.manifest.gear!;
  const b = holding("5"), c = holding(3n);
  const edge = holding(9n, ...junk(MAX_GROUPS - alsoMoves.length - 1));
  const over = holding(99n, ...junk(MAX_GROUPS - alsoMoves.length));
  assert.deepEqual(chooseCoins([edge], trophy, 9n, alsoMoves), { coins: [edge] }, "a coin filling the cap exactly is taken");
  assert.deepEqual(chooseCoins([over, b, c], trophy, 7n, alsoMoves), { coins: [b, c] }, "the richest coin is skipped and the next two chosen");
  assert.deepEqual(chooseCoins([over, b], trophy, 7n, alsoMoves), { kinds: 2n });
  assert.equal(blocked({ kinds: 2n }),
    `2 TROPHY missing: your other TROPHY sits on coins holding more kinds of asset than the ${MAX_GROUPS} a forge moves.`);
  // The cap counts the groups forgeSpec emits, so neither can drift from the other.
  const coins = [buyerCoin([[trophy, 9n], ...junk(MAX_GROUPS - alsoMoves.length - 1)])];
  assert.equal(forgeSpec(w, { forge: listed(g, { txid: paid(hex.decode(g.script), 330) }), kind: 3, coins, to: p2tr(buyerKey) }).assets!.length, MAX_GROUPS);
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
const closedOf = (n: number) => new Set(Array.from({ length: n }, (_, i) => `${"fe".repeat(32)}:${i}`));

test("the Forge is open while a Forge coin can be spent now, closed once the live check found every Forge coin closed, and busy otherwise", async () => {
  const g = (await ready).manifest.gear!;
  const fresh = listed(g), near = listed(g, { expiresAt: now + FORGE_FLOOR + 60 }), spent = listed(g, { isSpent: true }), cold = frozen(g);
  assert.deepEqual(forgeState(g, [spent, near, fresh], closedOf(FORGE_COINS - 1), now), { kind: "open", coins: [fresh] });
  for (const c of [listed(g, { expiresAt: now + FORGE_FLOOR + 61 }), listed(g, { expiresAt: undefined })]) assert.equal(forgeState(g, [c], closedOf(0), now).kind, "open");
  const busy = [[near], [listed(g, { arkTxId: "aa".repeat(32) })], [spent], [], [listed(g, { assets: [{ assetId: g.ctrl, amount: "2" }] })], [cold, near]];
  for (const coins of busy) assert.equal(forgeState(g, coins, closedOf(FORGE_COINS - 1), now).kind, "busy", JSON.stringify(coins));
  for (const coins of [[], [cold]]) assert.equal(forgeState(g, coins, closedOf(FORGE_COINS), now).kind, "closed");
});

test("the Forge is read from its spendable coins alone, and a failed read says so instead of showing an empty Forge", async (t) => {
  const w = await ready, g = w.manifest.gear!;
  const row = (c: Coin) => ({
    outpoint: { txid: c.txid, vout: c.vout }, amount: String(c.value), script: c.script, isSpent: c.isSpent, isUnrolled: c.isUnrolled,
    arkTxid: c.arkTxId, expiresAt: String(c.expiresAt), assets: c.assets, commitmentTxids: [],
  });
  const asked: boolean[] = [];
  let lists: Coin[] | undefined;
  for (const quiet of ["warn", "info"] as const) t.mock.method(console, quiet, () => {});
  t.mock.method(globalThis, "fetch", async (input: string) => {
    asked.push(String(input).includes("spendableOnly=true"));
    return lists ? new Response(JSON.stringify({ vtxos: lists.map(row) })) : new Response("down", { status: 500 });
  });
  lists = [listed(g)];
  assert.equal((await readForge(w, now, closedOf(0))).kind, "open");
  lists = [];
  assert.equal((await readForge(w, now, closedOf(FORGE_COINS))).kind, "closed");
  lists = [listed(g, { arkTxId: "aa".repeat(32) })];
  assert.equal((await readForge(w, now, closedOf(FORGE_COINS - 1))).kind, "busy");
  assert.deepEqual(asked, [true, true, true]);
  lists = undefined;
  const failed = await readForge(w, now, closedOf(0)).then(() => assert.fail("a failed read resolved"), (e: unknown) => plain("Could not read the Forge", e));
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
  await assert.rejects(readForge({ ...w, manifest: bare }, now, closedOf(0)), new RegExp(NO_FORGE));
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

test("FORGE_FLOOR and MAX_GROUPS are the floor and the asset-group cap forge.ark enforces", () => {
  const source = readFileSync(new URL("../../../contracts/modules/forge.ark", import.meta.url), "utf8");
  assert.equal(Number(/const int FORGE_FLOOR = (\d+);/.exec(source)?.[1]), FORGE_FLOOR);
  assert.equal(Number(/const int MAX_GROUPS = (\d+);/.exec(source)?.[1]), MAX_GROUPS);
});

test("a forge the buyer has signed is kept, finished from a later refresh and then dropped", async (t) => {
  const kept = new Map<string, string>();
  Object.assign(globalThis, { localStorage: { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) } });
  t.after(() => { delete (globalThis as { localStorage?: unknown }).localStorage; });
  let listing: unknown[] = [];
  const handoffs: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init?: RequestInit) => {
    if (url === "/api/health") return Response.json({ ok: true });
    if (url === "/api/forge-finishes") {
      assert.equal(init?.method, "POST");
      handoffs.push(JSON.parse(String(init?.body)).arkTxid);
      return new Response(null, { status: 404 });
    }
    return Response.json({ vtxos: listing });
  });
  const w = await ready;
  const held = "aa".repeat(32), listed_ = "bb".repeat(32);
  const calls: string[] = [];
  let answer = false;
  const world = { ...w, operator: { finalizeTx: async (id: string, cps: string[]) => {
    calls.push(`${id} ${cps.join(",")}`);
    if (!answer) throw new Error("the operator did not answer");
  } } } as unknown as World;

  keepForge(world, { arkTxid: held, checkpoints: ["cp0", "cp1"] });
  assert.deepEqual(startedForges(world).map((x) => x.arkTxid), [held]);
  await finishForges(world);
  assert.deepEqual(startedForges(world).map((x) => x.arkTxid), [held], "a forge the operator did not finish is kept");
  answer = true;
  await finishForges(world);
  assert.deepEqual(startedForges(world), [], "the retry finished it, so nothing is kept");
  assert.deepEqual(calls, [`${held} cp0,cp1`, `${held} cp0,cp1`]);

  answer = false;
  listing = [{ outpoint: { txid: listed_, vout: 0 }, amount: "330", script: w.manifest.gear!.script, assets: [], commitmentTxids: [] }];
  keepForge(world, { arkTxid: listed_, checkpoints: ["cp0"] });
  await finishForges(world);
  assert.deepEqual(startedForges(world), [], "a forge the ledger already lists the outputs of is dropped");
  assert.deepEqual(handoffs, [held, held, listed_], "the page hands off its local copy while older servers still use direct finalization");
  assert.equal(startedForges({ manifest: { ...w.manifest, genesis: "cc".repeat(32) } }).length, 0, "each world keeps its own");
});

test("with no coordination server, a kept forge is finished without posting it anywhere", async (t) => {
  const kept = new Map<string, string>();
  Object.assign(globalThis, { localStorage: { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) } });
  t.after(() => { delete (globalThis as { localStorage?: unknown }).localStorage; });
  const posted: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string) => {
    posted.push(url);
    return new Response(null, { status: 404 });
  });
  const finals: string[] = [];
  const world = { ...(await ready), operator: { finalizeTx: async (id: string) => void finals.push(id) } } as unknown as World;
  keepForge(world, { arkTxid: "dd".repeat(32), checkpoints: ["cp0"] });
  await finishForges(world, Promise.resolve(false));
  assert.deepEqual(finals, ["dd".repeat(32)]);
  assert.deepEqual(posted, []);
  assert.deepEqual(startedForges(world), []);
});

const N = secp256k1.Point.CURVE().n;
const num = (b: Uint8Array) => BigInt("0x" + hex.encode(b));
const key32 = (v: bigint) => hex.decode(v.toString(16).padStart(64, "0"));
// A leaf names a key with even y, so the operator's own key or its negation is what signs for it.
const opPriv = key32(secp256k1.Point.BASE.multiply(num(opSeed)).toAffine().y % 2n === 0n ? num(opSeed) : N - num(opSeed));
/** The key a covenant leaf names: the operator's, tweaked by the Arkade Script hash of the function being spent. */
const tweaked = (script: Uint8Array) => key32((num(opPriv) + num(arkade.arkadeScriptHash(script))) % N);

/** Signs input `i` of `tx` on its first leaf, as the operator signs what it answers with. */
function signLeaf(tx: Transaction, i: number, priv: Uint8Array): Transaction {
  const t = tx.clone();
  const prev = Array.from({ length: t.inputsLength }, (_, k) => t.getInput(k).witnessUtxo!);
  const [, leaf] = t.getInput(i).tapLeafScript![0]!;
  const script = leaf.subarray(0, -1), version = leaf[leaf.length - 1]!;
  const msg = t.preimageWitnessV1(i, prev.map((u) => u.script), SigHash.DEFAULT, prev.map((u) => u.amount), undefined, script, version);
  t.updateInput(i, { tapScriptSig: [[{ pubKey: schnorr.getPublicKey(priv), leafHash: tapLeafHash(script, version) }, schnorr.sign(msg, priv)]] }, true);
  return t;
}

/** An operator counter-signing each input and checkpoint on the leaf being spent; a slot in `skip` unsigned, one in `wrong` signed over another transaction. */
function answers(w: World, finals: { cps: string[] }, skip: ReadonlySet<string> = new Set(), wrong: ReadonlySet<string> = new Set()) {
  const forge = tweaked(w.forge!.vtxoScript.functionByName("forge")!.arkadeScript!);
  const sign = (tx: Transaction, i: number, slot: string, priv: Uint8Array) => {
    if (skip.has(slot)) return tx;
    if (!wrong.has(slot)) return signLeaf(tx, i, priv);
    const other = tx.clone(), seq = tx.getInput(i).sequence ?? 0;
    other.updateInput(i, { sequence: seq === 0 ? 1 : seq - 1 }, true);
    const t = tx.clone();
    t.updateInput(i, { tapScriptSig: signLeaf(other, i, priv).getInput(i).tapScriptSig! }, true);
    return t;
  };
  return {
    submitTx: async (tx: string, cps: string[]) => {
      let ark = Transaction.fromPSBT(base64.decode(tx));
      for (let i = 0; i < ark.inputsLength; i++) ark = sign(ark, i, `ark ${i}`, i === 0 ? forge : opPriv);
      return {
        arkTxid: ark.id,
        finalArkTx: base64.encode(ark.toPSBT()),
        signedCheckpointTxs: cps.map((c, i) =>
          base64.encode(sign(Transaction.fromPSBT(base64.decode(c)), 0, `checkpoint ${i}`, i === 0 ? forge : opPriv).toPSBT())),
      };
    },
    finalizeTx: async (_: string, cps: string[]) => { finals.cps = cps; },
  };
}

const forging = (w: World, coins?: readonly ExtendedVirtualCoin[]): Forging => ({
  forge: listed(w.manifest.gear!, { txid: paid(hex.decode(w.manifest.gear!.script), 330) }), kind: 3,
  coins: coins ?? [buyerCoin([[trophy, 3n]]), buyerCoin([[trophy, 1n]])], to: p2tr(buyerKey),
});
const asking = (w: World, shown: readonly Uint8Array[]) => {
  const asked: string[] = [];
  const player = { sign: async (d: Uint8Array) => { asked.push(hex.encode(d)); return schnorr.sign(d, buyerPriv); } } as unknown as Player;
  return { asked, game: new Game(w, player, {} as Destination, Promise.resolve(false)), shown };
};

test("the Forge handoff requires buyer checkpoint signatures and retries from SQLite after a restart", async (t) => {
  const w = await ready;
  const f = forging(w);
  const finals = { cps: [] as string[] };
  const honest = answers(w, finals);
  let published = [] as string[];
  let canFinalize = false;
  const world = { ...w, operator: {
    submitTx: async (tx: string, cps: string[]) => {
      const sent = await honest.submitTx(tx, cps);
      published = [sent.finalArkTx, ...sent.signedCheckpointTxs];
      return sent;
    },
    finalizeTx: async (id: string, cps: string[]) => {
      assert.equal(id, signed.arkTxid);
      if (!canFinalize) throw new Error("operator unavailable");
      await honest.finalizeTx(id, cps);
    },
  } } as unknown as World;
  const signed = await signForge(world, f, SingleKey.fromPrivateKey(buyerPriv));
  const transactions = new Map(published.map((p) => [Transaction.fromPSBT(base64.decode(p)).id, p]));
  t.mock.method(globalThis, "fetch", async (href: string | URL) => {
    const url = new URL(href);
    if (url.pathname === "/v1/indexer/vtxos") {
      if (url.searchParams.get("pendingOnly") !== "true") return Response.json({ vtxos: [] });
      assert.equal(url.searchParams.get("assetIds"), gearCtrl);
      return Response.json({ vtxos: [{ outpoint: { txid: f.forge.txid, vout: f.forge.vout }, script: f.forge.script, arkTxid: signed.arkTxid }] });
    }
    const p = transactions.get(url.pathname.split("/").at(-1)!);
    assert.ok(p, url.pathname);
    return Response.json({ txs: [p] });
  });

  const dir = mkdtempSync(join(tmpdir(), "heroes-forge-finish-"));
  const file = join(dir, "pending.sqlite");
  let db = new DatabaseSync(file);
  t.after(() => { db.close(); rmSync(file); rmdirSync(dir); });
  let at = 0;
  let keeper = openForgeFinishes(db, world, () => at);
  const app = api(world, {} as Offers, { blockers: () => [], heroes: () => new Map(), stale: () => false }, undefined, undefined, undefined, undefined, keeper);
  const post = (body: { arkTxid: string; checkpoints: readonly string[] }) => app.request("/api/forge-finishes", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
  assert.equal((await post({ arkTxid: signed.arkTxid, checkpoints: published.slice(1) })).status, 400, "operator PSBTs alone lack buyer signatures");
  assert.equal((await post({ ...signed, arkTxid: "65".repeat(32), checkpoints: signed.checkpoints })).status, 400, "unknown fields are rejected");
  assert.equal((await post({ arkTxid: "65".repeat(32), checkpoints: signed.checkpoints })).status, 409);

  const handoff = { arkTxid: signed.arkTxid, checkpoints: signed.checkpoints };
  assert.equal((await post(handoff)).status, 202);
  assert.equal((await post(handoff)).status, 202, "retry is idempotent");
  assert.deepEqual(await keeper.finish(), [], "the submitting page may finish first");
  at = 3_000;
  const failed = await keeper.finish();
  assert.equal(failed.length, 1);
  assert.equal(failed[0]?.ok, false);

  db.close();
  db = new DatabaseSync(file);
  keeper = openForgeFinishes(db, world, () => at);
  canFinalize = true;
  assert.deepEqual(await keeper.finish(), [], "retry backs off across server restart");
  at += 2 * 86_400_000;
  assert.deepEqual(await keeper.finish(), [{ arkTxid: signed.arkTxid, ok: true }]);
  assert.deepEqual(finals.cps, [...signed.checkpoints]);
  assert.deepEqual(await keeper.finish(), []);
});

test("a queued Forge finish is dropped once two reads in a row show the operator no longer lists it as pending", async (t) => {
  const w = await ready;
  const f = forging(w);
  const honest = answers(w, { cps: [] as string[] });
  let published = [] as string[];
  const world = { ...w, operator: {
    submitTx: async (tx: string, cps: string[]) => {
      const sent = await honest.submitTx(tx, cps);
      published = [sent.finalArkTx, ...sent.signedCheckpointTxs];
      return sent;
    },
    finalizeTx: async () => { throw new Error("operator unavailable"); },
  } } as unknown as World;
  const signed = await signForge(world, f, SingleKey.fromPrivateKey(buyerPriv));
  const transactions = new Map(published.map((p) => [Transaction.fromPSBT(base64.decode(p)).id, p]));
  let listing: "listed" | "gone" | "down" = "listed";
  t.mock.method(globalThis, "fetch", async (href: string | URL) => {
    const url = new URL(href);
    if (url.pathname === "/v1/indexer/vtxos") {
      if (url.searchParams.get("pendingOnly") !== "true") return Response.json({ vtxos: [] });
      if (listing === "down") return new Response("unavailable", { status: 503 });
      return Response.json({ vtxos: listing === "gone" ? [] : [{ outpoint: { txid: f.forge.txid, vout: f.forge.vout }, script: f.forge.script, arkTxid: signed.arkTxid }] });
    }
    const p = transactions.get(url.pathname.split("/").at(-1)!);
    assert.ok(p, url.pathname);
    return Response.json({ txs: [p] });
  });
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  let at = 0;
  const keeper = openForgeFinishes(db, world, () => at);
  assert.equal(await keeper.enqueue({ arkTxid: signed.arkTxid, checkpoints: signed.checkpoints }), "queued");
  const attempt = async (now: typeof listing) => {
    listing = now;
    at += 30_000;
    return (await keeper.finish()).length;
  };
  assert.equal(await attempt("gone"), 1);
  assert.equal(await attempt("listed"), 1, "listed again: the miss is forgotten");
  assert.equal(await attempt("gone"), 1);
  assert.equal(await attempt("down"), 1, "an unanswered read changes nothing");
  assert.equal(await attempt("gone"), 1, "the second miss in a row drops it");
  assert.equal(await attempt("listed"), 0);
});

test("the digests the sheet shows are the sighashes the SDK's identity signs, and forgeItem through game.signer of them forges", async () => {
  const w = await ready;
  const f = forging(w);
  const shown = await forgeDigests(w, f, buyerKey);
  assert.equal(shown.length, 4);
  assert.deepEqual((await forgeDigests(w, f, buyerKey)).map(hex.encode), shown.map(hex.encode), "the same forge, the same digests");

  const { arkTx, checkpoints } = await buildForge(w, f);
  const sdk = SingleKey.fromPrivateKey(buyerPriv);
  const sdkSigs = [
    ...[1, 2].map(async (i) => (await sdk.sign(arkTx, [i])).getInput(i).tapScriptSig!),
    ...[1, 2].map(async (i) => (await sdk.sign(checkpoints[i]!, [0])).getInput(0).tapScriptSig!),
  ];
  for (const [i, sigs] of (await Promise.all(sdkSigs)).entries()) {
    assert.equal(sigs.length, 1);
    assert.ok(schnorr.verify(sigs[0]![1], shown[i]!, buyerKey), `the SDK's signature ${i} is over the digest shown`);
  }

  const { asked, game } = asking(w, shown);
  await assert.rejects(game.signer(shown.slice(1))(shown[0]!), /not the digest the page showed/);
  const finals = { cps: [] as string[] };
  await forgeItem({ ...w, operator: answers(w, finals) } as unknown as World, f, digestIdentity(buyerKey, game.signer(shown)));
  assert.deepEqual(asked.sort(), shown.map(hex.encode).sort());
  for (const [i, cp] of finals.cps.entries()) {
    const signers = (Transaction.fromPSBT(base64.decode(cp)).getInput(0).tapScriptSig ?? []).map(([d]) => hex.encode(d.pubKey));
    assert.equal(signers.includes(hex.encode(buyerKey)), i > 0, `checkpoint ${i}: the buyer signs its own two and not the Forge's`);
  }
  await assert.rejects(digestIdentity(buyerKey, game.signer(shown)).sign(arkTx, [0]), /input 0 has no leaf this key signs/);
});

test("a final transaction or Forge checkpoint missing a signature its leaf names is refused: no checkpoint is signed and nothing is finalized", async () => {
  const w = await ready;
  const f = forging(w);
  const shown = await forgeDigests(w, f, buyerKey);
  // The two checkpoint digests come last of the four the sheet shows, so a refusal asks only for the first two.
  const arkOnly = shown.slice(0, 2).map(hex.encode).sort();
  const finals = { cps: [] as string[] };
  const run = async (operator: unknown) => {
    const { asked, game } = asking(w, shown);
    const e = await forgeItem({ ...w, operator } as unknown as World, f, digestIdentity(buyerKey, game.signer(shown)))
      .then(() => undefined, (x: unknown) => x);
    return { asked: asked.sort(), e: String(e) };
  };

  const echo = await run({
    submitTx: async (tx: string, cps: string[]) => ({ arkTxid: Transaction.fromPSBT(base64.decode(tx)).id, finalArkTx: tx, signedCheckpointTxs: cps }),
    finalizeTx: async () => assert.fail("an answer carrying no signature of the operator's was finalized"),
  });
  assert.match(echo.e, /final transaction: input 0 carries no signature/);
  assert.deepEqual(echo.asked, arkOnly);

  for (const slot of ["ark 0", "ark 1", "checkpoint 0"]) {
    for (const [how, operator] of [["unsigned", answers(w, finals, new Set([slot]))], ["signed over another transaction", answers(w, finals, new Set(), new Set([slot]))]] as const) {
      const r = await run(operator);
      assert.match(r.e, /lacks a signature its leaf names|carries no signature/, `${slot} ${how} is refused`);
      assert.equal(forgeRefusal(new Error(r.e.replace(/^Error: /, ""))), NOT_SIGNED, `${slot} ${how}: the page says so`);
      assert.deepEqual(r.asked, arkOnly, `${slot} ${how}: no checkpoint digest is asked for`);
    }
  }
  assert.deepEqual(finals.cps, [], "nothing was finalized");
  assert.equal(forgeRefusal(new Error("fetch failed")), null, "anything else is left to the page's own sentence");
});

test("a returned checkpoint that is not one built here is refused", async () => {
  const w = await ready;
  const f = forging(w);
  const shown = await forgeDigests(w, f, buyerKey);
  const { game } = asking(w, shown);
  const honest = answers(w, { cps: [] });
  const operator = {
    submitTx: async (tx: string, cps: string[]) => {
      const res = await honest.submitTx(tx, cps);
      return { ...res, signedCheckpointTxs: [res.signedCheckpointTxs[0]!, ...res.signedCheckpointTxs.slice(2)] };
    },
    finalizeTx: async () => assert.fail("an answer whose checkpoints are not the ones built here was finalized"),
  };
  await assert.rejects(forgeItem({ ...w, operator } as unknown as World, f, digestIdentity(buyerKey, game.signer(shown))), (e: unknown) => {
    assert.match(String(e), /returned 2 checkpoints, expected 3/);
    assert.equal(forgeRefusal(e), ANSWER_DIFFERS, "the page says the answer is not the forge it submitted");
    return true;
  });
  const wrongTxid = { ...honest, submitTx: async (tx: string, cps: string[]) => ({ ...(await honest.submitTx(tx, cps)), arkTxid: "ab".repeat(32) }) };
  await assert.rejects(forgeItem({ ...w, operator: wrongTxid } as unknown as World, f, digestIdentity(buyerKey, game.signer(shown))), (e: unknown) => {
    assert.equal(forgeRefusal(e), ANSWER_DIFFERS, "an answer naming another ark txid says the same");
    return true;
  });
});

test("a buyer coin whose own transaction does not hold what the listing says is refused before anything is built from it", async () => {
  const w = await ready;
  const boots = kindId(w.manifest.gear!, 3);
  const bad = async (coin: ExtendedVirtualCoin, expect: RegExp) => {
    const refused = (e: unknown) => {
      assert.match(String(e), expect);
      assert.equal(forgeRefusal(e), COIN_DIFFERS, "the page says one coin does not hold what the listing says");
      return true;
    };
    await assert.rejects(forgeDigests(w, forging(w, [coin]), buyerKey), refused);
    await assert.rejects(forgeItem({ ...w, operator: answers(w, { cps: [] }) } as unknown as World, forging(w, [coin]),
      digestIdentity(buyerKey, async () => new Uint8Array(64))), refused);
  };
  await bad(buyerCoin([[trophy, 4n]], { value: 330, paid: 500 }), /does not hold 330 sat at this coin's script/);
  await bad(buyerCoin([[trophy, 4n]], { to: p2tr(opKey) }), /does not hold 330 sat at this coin's script/);
  await bad(buyerCoin([[trophy, 4n]], { held: [[trophy, 9n]] }), new RegExp(`holds 9 units of ${trophy}, not the 4 listed`));
  await bad(buyerCoin([[trophy, 4n]], { held: [[trophy, 4n], [boots, 2n]] }), new RegExp(`holds 2 units of ${boots}, not the 0 listed`));
  await bad(buyerCoin([[trophy, 4n], [boots, 2n]], { held: [[trophy, 4n]] }), new RegExp(`holds 0 units of ${boots}, not the 2 listed`));
  const good = buyerCoin([[trophy, 4n], [boots, 2n]]);
  assert.equal((await forgeDigests(w, forging(w, [good]), buyerKey)).length, 2, "a coin its own transaction backs is built from");
});
