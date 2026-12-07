import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { after, test } from "node:test";
import { join } from "node:path";
import { schnorr } from "@noble/curves/secp256k1.js";
import { hex } from "@scure/base";
import { ArkAddress } from "@arkade-os/sdk";
import { BEACON, fetchRound, timeOfRound } from "../../src/beacon.ts";
import { Mode, Roll, encode } from "@arkade/packet-state";
import * as A from "../../src/world/actions.ts";
import { p2tr } from "../../src/world/address.ts";
import { audit } from "../../src/world/audit.ts";
import { signCard, type Destination } from "../../src/world/card.ts";
import { createWorld } from "../../src/world/genesis.ts";
import * as K from "../../src/world/kernel.ts";
import { assetsOf, coin, coinsAt, held, laneCoin, packetsOf, readHero, type Coin, type Hero } from "../../src/world/ledger.ts";
import { serializeManifest, type Manifest } from "../../src/world/manifest.ts";
import { renewInBatch, spend } from "../../src/world/tx.ts";
import * as W from "../../src/world/wilds.ts";
import { openWorld, type World } from "../../src/world/world.ts";
import { keySigner, providers } from "../../tools/regtest.ts";
import { compile, refused, weighed, type Compiled } from "./lib/ark.ts";
import { evidenceDir, fundedWallet, runId, sleep, stack, waitFor, type FundedWallet } from "./lib/env.ts";

const RENEW_WINDOW = 43_200;
const STOCK_WINDOW = 172_800;
const STOCK = { coins: 3, sats: 3_000n, trophy: 24n };
const url = stack.arkdUrl;
const now = () => BigInt(Math.floor(Date.now() / 1000));
const evidence = new Map<string, unknown>();
const record = (name: string, value: unknown) => {
  evidence.set(name, value);
  writeFileSync(join(evidenceDir, `wilds-e2e-${runId}.json`), JSON.stringify(Object.fromEntries(evidence), (_k, v: unknown) =>
    typeof v === "bigint" ? v.toString() : v instanceof Uint8Array ? hex.encode(v) : v, 2));
};

let manifest: Manifest;
let world: World;
let settler: World;
let wildsArt: Compiled, heroArt: Compiled;
let publisher: FundedWallet, owner: FundedWallet;
let hero: Hero;
const hunts: { won: boolean; reward: bigint; depth: number }[] = [];

after(() => {
  record("hunts", { run: hunts.length, won: hunts.filter((h) => h.won).length, each: hunts });
  record("finishedAt", new Date().toISOString());
  setTimeout(() => process.exit(), 5_000);
});

test("a world is created with its Wilds stock, passes its audit, and a hero hatches", async () => {
  const deps = providers(stack);
  publisher = await fundedWallet(15_000);
  owner = await fundedWallet(15_000);
  const pub = schnorr.getPublicKey(publisher.privateKey);
  manifest = await createWorld(deps, {
    operator: url, wallet: publisher, publisher: { key: pub, sign: keySigner(publisher.privateKey) }, renewWindow: RENEW_WINDOW,
    lanes: [{ seqSupply: 100n, gen0: 100n, treasury: pub, price: 1_000n }], stock: STOCK, stockWindow: STOCK_WINDOW,
  });
  writeFileSync(join(evidenceDir, `wilds-world-${runId}.json`), serializeManifest(manifest));
  world = await openWorld(manifest, deps);
  settler = await openWorld(manifest, providers(stack));
  wildsArt = compile("wilds", fileURLToPath(new URL("../../contracts/modules/", import.meta.url)));
  heroArt = compile("hero");
  record("scripts", Object.fromEntries(["hunt", "renew", "pending"].map((fn) => [fn, world.wilds.vtxoScript.functionByName(fn)?.arkadeScript?.length])));

  const stock = await W.stockCoins(world);
  assert.equal(stock.length, STOCK.coins);
  assert.ok(stock.every((c) => BigInt(c.value) === STOCK.sats && c.trophy === STOCK.trophy));
  await audit(world);
  const controlled = { ...world, manifest: { ...manifest, wilds: { ...manifest.wilds, trophy: world.assets.hero } } };
  await assert.rejects(audit(controlled), /^Error: audit failed: 5 /);

  const program = ArkAddress.decode(await owner.getAddress()).pkScript.slice(2);
  const dest: Destination = { key: schnorr.getPublicKey(owner.privateKey), program, card: await signCard(world.worldId, program, keySigner(owner.privateKey)) };
  const funding = A.offerFunding(world, dest, 0n);
  const offer = await coin(url, await owner.send({ address: funding.address, amount: Number(funding.amount) }), 0);
  const round = A.nextRound(Number(now()));
  const summon = A.summon(world, { lane: await laneCoin(world, 0n), offer, owner: dest, round });
  const egg = await readHero(world, await coin(url, (await spend(world, summon.legs, summon.spec)).arkTxid, 0));
  const hatch = A.hatch(world, egg, await beacon(round));
  hero = await readHero(world, await coin(url, (await spend(world, hatch.legs, hatch.spec)).arkTxid, 0));
  assert.equal(hero.state.mode, Mode.IDLE);
  record("world", { genesis: manifest.genesis, trophy: manifest.wilds.trophy, stock: stock.map(expiry), hero: hero.serial });
});

test("hunts settle exactly as resolveHunt predicts, by a party that does not own the hero", async () => {
  const depths = [0, 8, 1];
  for (let i = 0; i < depths.length || (!hunts.some((h) => h.won) && i < 7); i++) {
    const depth = depths[i] ?? 0;
    const { hunter, round, signature } = await enterHunt(`hunt ${i}`, i % W.ELEMENTS, depth, 600n);
    const predicted = W.resolveHunt(hunter, signature);
    const stock = pickStock(await W.stockCoins(settler), hunter, predicted);
    if (i === 0) {
      const earlier = await beacon(round - 1);
      await expectRefused("settled with the signature of another round", W.hunt(settler, stock, hunter, earlier), 0, /Quicknet\.verify\(/);
    }
    if (predicted.won && !hunts.some((h) => h.won)) {
      const s = W.hunt(settler, stock, hunter, signature);
      const thief = p2tr(schnorr.getPublicKey(schnorr.utils.randomSecretKey()));
      const outputs = s.spec.outputs.map((o, vout) => (vout === 2 ? { ...o, script: thief } : o));
      await expectRefused("won hunt with the loot paid to the settler", { ...s, spec: { ...s.spec, outputs } }, 0, "loot to the owner");
    }
    const settled = await settle(`hunt ${i} settled`, hunter, signature, stock);
    hunts.push({ won: predicted.won, reward: predicted.reward, depth });
    if (i === 0) {
      const again = W.hunt(settler, settled.stock, { ...settled.hero, terms: hunter.terms }, signature);
      await expectRefused("the same hunt settled a second time", again, 0, "hero in a session");
    }
    hero = settled.hero;
  }
  assert.ok(hunts.length >= 3);
});

test("a hunt nobody settles is aborted after its deadline and the hero is idle again", async () => {
  const t = now();
  const entered = await W.enterHunt(world, hero, { element: 3, depth: 2, length: 20n, t, notAfter: t + 300n, sign: keySigner(owner.privateKey) });
  const active = await readHero(world, await coin(url, (await spend(world, entered.legs, entered.spec)).arkTxid, 0));
  assert.equal(active.state.mode, Mode.SESSION);
  await sleep(Math.max(0, Number((active.state.sessionExpiry as bigint) + 2n - now())) * 1_000);
  const abort = A.abort(settler, active);
  const { arkTxid } = await spend(settler, abort.legs, abort.spec);
  hero = await readHero(world, await coin(url, arkTxid, 0));
  assert.equal(hero.state.mode, Mode.IDLE);
  assert.deepEqual(hero.state, K.cleared(active.state));
  record("aborted", { arkTxid, deadline: active.state.sessionExpiry });
});

test("a stock coin renewed by the publisher still settles a hunt", async () => {
  const [old] = await W.stockCoins(world);
  assert.ok(old);
  const batch = await renewInBatch(world, W.renewStock(world.wilds, old, keySigner(publisher.privateKey)).legs);
  record("stock renewal", batch);
  assert.ok(batch.commitmentTxid, `batch: ${batch.error} ${JSON.stringify(batch.events)}`);
  const renewed = await waitFor("renewed stock", async () =>
    (await coinsAt(url, [old.script])).find((c) => !c.isSpent && c.commitmentTxids.includes(batch.commitmentTxid!)), 30_000);
  assert.equal(renewed.value, old.value);
  assert.deepEqual(assetsOf(renewed), assetsOf(old));
  assert.ok(renewed.expiresAt! > old.expiresAt!);
  const { hunter, signature } = await enterHunt("hunt on renewed stock", 5, 0, 600n);
  const predicted = W.resolveHunt(hunter, signature);
  const [stock] = await W.stockCoins(settler).then((all) => all.filter((c) => c.txid === renewed.txid && c.vout === renewed.vout));
  assert.ok(stock && pickStock([stock], hunter, predicted) === stock);
  hero = (await settle("hunt on renewed stock settled", hunter, signature, stock)).hero;
  hunts.push({ won: predicted.won, reward: predicted.reward, depth: 0 });
});

const expiry = (c: Coin) => ({ txid: c.txid, vout: c.vout, value: c.value, expiresAt: c.expiresAt });

async function beacon(round: number): Promise<Uint8Array> {
  await sleep(Math.max(0, timeOfRound(round, BEACON) + 2 - Number(now())) * 1_000);
  return hex.decode((await waitFor(`drand round ${round}`, () => fetchRound(round).catch(() => undefined), 60_000)).signature);
}

async function enterHunt(name: string, element: number, depth: number, length: bigint) {
  const t = now();
  const e = await W.enterHunt(world, hero, { element, depth, length, t, notAfter: t + 300n, sign: keySigner(owner.privateKey) });
  const { arkTxid } = await spend(world, e.legs, e.spec);
  const hunter = await W.readHunter(settler, await coin(url, arkTxid, 0));
  const round = W.huntRound(hunter.state.sessionStart as bigint);
  record(name, { entry: arkTxid, start: hunter.state.sessionStart, deadline: hunter.state.sessionExpiry, round, element, depth });
  return { hunter, round, signature: await beacon(round) };
}

function pickStock(coins: readonly W.Stock[], hunter: W.Hunter, p: { won: boolean; reward: bigint }) {
  const stock = W.usableStock(settler, coins, hunter, p.won, p.reward);
  assert.ok(stock, "a stock coin that can settle the hunt");
  return stock;
}

async function settle(name: string, hunter: W.Hunter, signature: Uint8Array, stock: W.Stock) {
  const p = W.resolveHunt(hunter, signature);
  const s = W.hunt(settler, stock, hunter, signature);
  assert.ok(s.legs.every((leg) => leg.signer === undefined));
  const sent = await spend(settler, s.legs, s.spec);
  const [stockOut, heroOut, loot] = await Promise.all(s.spec.outputs.map((_o, vout) => coin(url, sent.arkTxid, vout)));
  assert.ok(stockOut && heroOut);
  const settled = await readHero(world, heroOut);
  const trophy = manifest.wilds.trophy;
  const deadline = Number(hunter.state.sessionExpiry as bigint);
  record(name, {
    arkTxid: sent.arkTxid, won: p.won, reward: p.reward, round: p.round, fight: p.fight.state, played: p.fight.played,
    size: weighed(sent.finalArkTx), maxTxWeight: (await world.operator.getInfo()).maxTxWeight,
    stock: [expiry(stock), expiry(stockOut)], hero: [expiry(hunter.coin), expiry(heroOut)], deadline, loot: loot && { ...expiry(loot), assets: loot.assets },
  });
  assert.equal(settled.state.mode, Mode.IDLE);
  assert.deepEqual(settled.state, K.cleared(hunter.state));
  assert.deepEqual(settled.sheet, hunter.sheet);
  assert.equal(heroOut.value, hunter.coin.value);
  assert.ok(heroOut.expiresAt! >= deadline + RENEW_WINDOW, `hero expiry ${heroOut.expiresAt} < ${deadline} + ${RENEW_WINDOW}`);
  assert.equal(hex.encode((await packetsOf(url, sent.arkTxid))[Roll.type]!), hex.encode(encode(Roll, p.outcome)));
  assert.equal(stockOut.script, stock.script);
  assert.equal(BigInt(stockOut.value), BigInt(stock.value) - (p.won ? K.CARRIER : 0n));
  assert.equal(held(stockOut, trophy), stock.trophy - p.reward);
  if (p.won) {
    assert.ok(loot);
    assert.equal(loot.script, hex.encode(p2tr(hunter.sheet.ownerProgram as Uint8Array)));
    assert.equal(BigInt(loot.value), K.CARRIER);
    assert.deepEqual(assetsOf(loot), { [trophy]: p.reward });
  } else assert.equal(s.spec.outputs.length, 2);
  return { hero: settled, stock: { ...stockOut, trophy: held(stockOut, trophy) } };
}

const expectRefused = (name: string, s: A.Spend, vin: number, expect: string | RegExp) => {
  const leg = s.legs[vin]!;
  return refused(name, spend(settler, s.legs, s.spec), { art: leg.contract === settler.wilds ? wildsArt : heroArt, c: leg.contract, fn: leg.fn }, expect,
    s.legs.map((l) => l.coin), (r) => record(name, r));
};
