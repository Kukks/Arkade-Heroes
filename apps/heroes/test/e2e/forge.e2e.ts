import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { after, test } from "node:test";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { schnorr } from "@noble/curves/secp256k1.js";
import { base64, hex } from "@scure/base";
import { ArkAddress, Transaction } from "@arkade-os/sdk";
import { EVMNET, fetchRound, timeOfRound } from "@arkade/beacon";
import { openForgeFinishes } from "../../src/server/forge-finishes.ts";
import * as A from "../../src/world/actions.ts";
import { audit } from "../../src/world/audit.ts";
import { signCard, type Destination } from "../../src/world/card.ts";
import { FORGE_COINS, forgeCoins, forgeItem, itemsOf, kindId, leafKeys, renewForge, signForge } from "../../src/world/forge.ts";
import { CATALOG, createWorld, stockSats } from "../../src/world/genesis.ts";
import * as K from "../../src/world/kernel.ts";
import { assetsOf, coinAt, coinsAt, held, holders, laneCoin, readHero, type Coin, type Hero } from "../../src/world/ledger.ts";
import { serializeManifest, type GearSection, type Manifest } from "../../src/world/manifest.ts";
import { renewInBatch, spend } from "../../src/world/tx.ts";
import * as W from "../../src/world/wilds.ts";
import { assetArg, openWorld, type World } from "../../src/world/world.ts";
import { keySigner, providers } from "../../tools/regtest.ts";
import { compile, refused, weighed } from "./lib/ark.ts";
import { evidenceDir, fundedWallet, runId, sleep, stack, type FundedWallet } from "./lib/env.ts";

const RENEW_WINDOW = 43_200;
const TEST_PRICE = 3n;
const KINDS = [{ ...CATALOG[0]!, price: TEST_PRICE }, ...CATALOG.slice(1)];
const STOCK = { coins: 2, sats: stockSats(24n), trophy: 24n };
const url = stack.arkdUrl;
const now = () => BigInt(Math.floor(Date.now() / 1000));
const evidence = new Map<string, unknown>();
const record = (name: string, value: unknown) => {
  evidence.set(name, value);
  writeFileSync(join(evidenceDir, `forge-e2e-${runId}.json`), JSON.stringify(Object.fromEntries(evidence), (_k, v: unknown) =>
    typeof v === "bigint" ? v.toString() : v instanceof Uint8Array ? hex.encode(v) : v, 2));
};

let manifest: Manifest;
let gear: GearSection;
let world: World;
let publisher: FundedWallet;

after(() => {
  record("finishedAt", new Date().toISOString());
  setTimeout(() => process.exit(), 5_000);
});

// The operator is shared and the laptop can pause, so no wait here gives up on the clock.
async function until<T>(what: string, fn: () => Promise<T | undefined | null | false>): Promise<T> {
  for (let n = 1; ; n++) {
    const v = await fn();
    if (v) return v;
    if (n % 120 === 0) console.log(`still waiting for ${what}`);
    await sleep(500);
  }
}

const listed = (txid: string, vout: number) => until(`${txid}:${vout}`, () => coinAt(url, txid, vout));

async function beacon(round: number): Promise<Uint8Array> {
  await sleep(Math.max(0, timeOfRound(round, EVMNET) + 2 - Number(now())) * 1_000);
  return hex.decode((await until(`drand round ${round}`, () => fetchRound(round).catch(() => undefined))).signature);
}

const trophySupply = async () => (await holders(url, manifest.wilds.trophy, "any")).filter((c) => !c.isSpent).reduce((s, c) => s + held(c, manifest.wilds.trophy), 0n);

test("a hunt wins TROPHY, its owner forges an item at the test price and stashes it in the hero's bag", async () => {
  const deps = providers(stack);
  publisher = await fundedWallet(15_000);
  const owner = await fundedWallet(15_000);
  const pub = schnorr.getPublicKey(publisher.privateKey);
  manifest = await createWorld(deps, {
    operator: url, wallet: publisher, publisher: { key: pub, sign: keySigner(publisher.privateKey) }, renewWindow: RENEW_WINDOW,
    lanes: [{ seqSupply: 100n, gen0: 100n, treasury: pub, price: 1_000n }], stock: STOCK, gear: { kinds: KINDS },
  });
  writeFileSync(join(evidenceDir, `forge-world-${runId}.json`), serializeManifest(manifest));
  world = await openWorld(manifest, deps);
  gear = manifest.gear!;
  await audit(world);
  const forges = await forgeCoins(world);
  assert.equal(forges.length, FORGE_COINS);
  record("world", {
    genesis: manifest.genesis, gear, forges: forges.map((c) => ({ txid: c.txid, vout: c.vout, value: c.value, expiresAt: c.expiresAt })),
    scriptBytes: Object.fromEntries(["forge", "renew", "pending"].map((fn) => [fn, world.forge!.vtxoScript.functionByName(fn)?.arkadeScript?.length])),
  });

  const ownerScript = ArkAddress.decode(await owner.getAddress()).pkScript;
  const ownerKey = schnorr.getPublicKey(owner.privateKey);
  const dest: Destination = { key: ownerKey, program: ownerScript.slice(2), card: await signCard(world.worldId, ownerScript.slice(2), keySigner(owner.privateKey)) };
  const funding = A.offerFunding(world, dest, 0n);
  const offer = await listed(await owner.send({ address: funding.address, amount: Number(funding.amount) }), 0);
  const round = A.nextRound(Number(now()));
  const summon = A.summon(world, { lane: await laneCoin(world, 0n), offer, owner: dest, round });
  const egg = await readHero(world, await listed((await spend(world, summon.legs, summon.spec)).arkTxid, 0));
  const hatch = A.hatch(world, egg, await beacon(round));
  let hero: Hero = await readHero(world, await listed((await spend(world, hatch.legs, hatch.spec)).arkTxid, 0));

  let loot: { arkTxid: string; reward: bigint } | undefined;
  for (let i = 0; !loot; i++) {
    assert.ok(i < 12, "a hunt at depth 0 won within twelve hunts");
    const t = now();
    const entered = await W.enterHunt(world, hero, { element: i % W.ELEMENTS, depth: 0, length: 600n, t, notAfter: t + 300n, sign: keySigner(owner.privateKey) });
    const hunter = await W.readHunter(world, await listed((await spend(world, entered.legs, entered.spec)).arkTxid, 0));
    const signature = await beacon(W.huntRound(hunter.state.sessionStart as bigint));
    const p = W.resolveHunt(hunter, signature);
    const stock = W.usableStock(world, await W.stockCoins(world), hunter, p.won, p.reward);
    assert.ok(stock, "a stock coin that can settle the hunt");
    const s = W.hunt(world, stock, hunter, signature);
    const settled = await spend(world, s.legs, s.spec);
    hero = await readHero(world, await listed(settled.arkTxid, 1));
    record(`hunt ${i}`, { arkTxid: settled.arkTxid, won: p.won, reward: p.reward });
    if (p.won) loot = { arkTxid: settled.arkTxid, reward: p.reward };
  }
  assert.ok(loot.reward >= TEST_PRICE, `a won hunt pays ${loot.reward}`);
  const won = await until("the owner's wallet lists the loot", async () => (await owner.getSpendableVtxos()).find((c) => c.txid === loot.arkTxid && c.vout === 2));

  const forgeArt = compile("forge", fileURLToPath(new URL("../../contracts/modules/", import.meta.url)));
  const ninth = { ...world, manifest: { ...manifest, gear: { ...gear, kinds: gear.kinds.map((k, i) => (i === 3 ? { ...k, price: TEST_PRICE } : k)) } } };
  await refused("Lucky Charm for the test price", forgeItem(ninth, { forge: forges[0]!, kind: 4, coins: [won], to: ownerScript }, owner.identity),
    { art: forgeArt, c: world.forge!, fn: "forge" }, "price burned", [forges[0]!, won], (r) => record("Lucky Charm for the test price", r));

  const supplyBefore = await trophySupply();
  // What the operator's answer signs, input by input and checkpoint by checkpoint, beside the keys each leaf names.
  let sent: { arkTx: string; checkpoints: string[] } | undefined;
  let answer: { finalArkTx?: string; signedCheckpointTxs: string[] } | undefined;
  const operator = Object.create(world.operator) as World["operator"];
  operator.submitTx = async (arkTx: string, checkpoints: string[]) => {
    sent = { arkTx, checkpoints };
    answer = await world.operator.submitTx(arkTx, checkpoints);
    return answer as Awaited<ReturnType<World["operator"]["submitTx"]>>;
  };
  // Whether the ledger lists a forge's outputs before the operator finalizes it: what the page's retry drops a kept forge on.
  let before: unknown;
  operator.finalizeTx = async (arkTxid: string, checkpoints: string[]) => {
    before = { next: !!(await coinAt(url, arkTxid, 0)), item: !!(await coinAt(url, arkTxid, 1)), lootSpent: (await coinAt(url, won.txid, won.vout))?.isSpent };
    return world.operator.finalizeTx(arkTxid, checkpoints);
  };
  const forgingWorld = { ...world, operator };
  const forged = await signForge(forgingWorld, { forge: forges[0]!, kind: 1, coins: [won], to: ownerScript }, owner.identity);
  const dbPath = join(evidenceDir, `forge-finishes-${runId}.sqlite`);
  let time = Date.now();
  const db = new DatabaseSync(dbPath);
  try {
    const finishes = openForgeFinishes(db, forgingWorld, () => time);
    await until("the operator lists the pending Forge purchase", async () => {
      const state = await finishes.enqueue(forged);
      if (state === "unlisted") return false;
      assert.equal(state, "queued");
      return true;
    });
  } finally {
    db.close();
  }
  time += 5_000;
  const restarted = new DatabaseSync(dbPath);
  try {
    const finishes = openForgeFinishes(restarted, forgingWorld, () => time);
    assert.deepEqual(await finishes.finish(), [{ arkTxid: forged.arkTxid, ok: true }]);
  } finally {
    restarted.close();
  }
  record("before finalize", before);
  const psbt = (s: string) => Transaction.fromPSBT(base64.decode(s));
  const signs = (tx: Transaction, i: number) => (tx.getInput(i).tapScriptSig ?? []).map(([d]) => hex.encode(d.pubKey));
  const ours = psbt(sent!.arkTx);
  record("answer signatures", {
    arkTx: Array.from({ length: ours.inputsLength }, (_, i) => ({ input: i, leafNames: leafKeys(ours, i).keys, answerSigns: signs(psbt(answer!.finalArkTx!), i) })),
    checkpoints: sent!.checkpoints.map((cp, i) => ({
      checkpoint: psbt(cp).id, leafNames: leafKeys(psbt(cp), 0).keys, answerSigns: signs(psbt(answer!.signedCheckpointTxs[i]!), 0),
    })),
  });
  const [next, item] = [await listed(forged.arkTxid, 0), await listed(forged.arkTxid, 1)];
  await until("the loot spent", async () => (await coinAt(url, won.txid, won.vout))?.isSpent);
  const supplyAfter = await trophySupply();
  const { maxTxWeight } = await world.operator.getInfo();
  record("forge", {
    arkTxid: forged.arkTxid, weight: weighed(forged.finalArkTx), maxTxWeight, supply: { before: supplyBefore, after: supplyAfter },
    forge: [forges[0], next].map((c) => ({ txid: c!.txid, vout: c!.vout, value: c!.value, assets: c!.assets })), item: { value: item.value, assets: item.assets },
  });
  assert.equal(next.script, gear.script);
  assert.equal(next.value, forges[0]!.value);
  assert.deepEqual(assetsOf(next), { [gear.ctrl]: 1n });
  assert.deepEqual(itemsOf(gear, item), [{ kind: 1, name: KINDS[0]!.name, units: 1n }]);
  assert.equal(item.script, hex.encode(ownerScript));
  assert.equal(item.value, won.value);
  assert.equal(held(item, manifest.wilds.trophy), loot.reward - TEST_PRICE);
  assert.equal(supplyAfter, supplyBefore - TEST_PRICE);
  assert.equal((await forgeCoins(world)).length, FORGE_COINS);

  const itemId = kindId(gear, 1);
  await until("the owner's wallet lists the item", async () => (await owner.getSpendableVtxos()).find((c) => c.txid === forged.arkTxid && c.vout === 1));
  const toBag = A.stashFunding(world, hero, itemId, 1n);
  const fundTxid = await owner.send({ address: toBag.address, amount: Number(toBag.amount), assets: toBag.assets });
  const fundScript = hex.encode(world.fund(ownerKey).pkScript);
  const fund: Coin = await until("the Fund coin", async () => (await coinsAt(url, [fundScript], true)).find((c) => c.txid === fundTxid));
  const notAfter = now() + 3_600n;
  const sig = schnorr.sign(K.stashDigest({
    worldId: world.worldId, serial: hero.serial, seq: hero.state.seq as bigint, notAfter, asset: assetArg(itemId), amount: 1n, fund: A.fundOutpoint(world, hero, fund),
  }), owner.privateKey);
  const stash = A.stash(world, hero, { fund, notAfter, sig });
  const stashed = await spend(world, stash.legs, stash.spec);
  hero = await readHero(world, await listed(stashed.arkTxid, 0));
  record("stash", { arkTxid: stashed.arkTxid, hero: { serial: hero.serial, value: hero.coin.value, assets: hero.coin.assets } });
  assert.deepEqual(itemsOf(gear, hero.coin), [{ kind: 1, name: KINDS[0]!.name, units: 1n }]);
  await audit(world);
});

test("the publisher renews a Forge coin in a batch to the same script, value and control unit", async () => {
  const [old] = await forgeCoins(world);
  assert.ok(old);
  const batch = await renewInBatch(world, renewForge(world.forge!, old, keySigner(publisher.privateKey)).legs);
  record("forge renewal", batch);
  assert.ok(batch.commitmentTxid, `batch: ${batch.error} ${JSON.stringify(batch.events)}`);
  const renewed = await until("the renewed Forge coin", async () =>
    (await coinsAt(url, [old.script])).find((c) => !c.isSpent && c.commitmentTxids.includes(batch.commitmentTxid!)));
  record("forge renewed", { old: { expiresAt: old.expiresAt }, renewed: { txid: renewed.txid, vout: renewed.vout, expiresAt: renewed.expiresAt } });
  assert.equal(renewed.value, old.value);
  assert.deepEqual(assetsOf(renewed), assetsOf(old));
  assert.ok(renewed.expiresAt! > old.expiresAt!);
  await audit(world);
});
