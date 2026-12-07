import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { after, test } from "node:test";
import { join } from "node:path";
import { schnorr } from "@noble/curves/secp256k1.js";
import { hex } from "@scure/base";
import { ArkAddress } from "@arkade-os/sdk";
import { BEACON, fetchRound, timeOfRound } from "../../src/beacon.ts";
import * as A from "../../src/world/actions.ts";
import { signCard, type Destination } from "../../src/world/card.ts";
import { bindVault, issueGenesis, issueTrophy, planManifest } from "../../src/world/genesis.ts";
import * as K from "../../src/world/kernel.ts";
import { assetsOf, coin, coinsAt, laneCoin, readHero, type Coin, type Hero } from "../../src/world/ledger.ts";
import { serializeManifest } from "../../src/world/manifest.ts";
import { spend } from "../../src/world/tx.ts";
import { MAX_HUNT } from "../../src/world/wilds.ts";
import { assetArg, openWorld, type World } from "../../src/world/world.ts";
import { keySigner, providers } from "../../tools/regtest.ts";
import { compile, refused, weighed, type Compiled } from "./lib/ark.ts";
import { evidenceDir, fundedWallet, runId, sleep, stack, waitFor, type FundedWallet } from "./lib/env.ts";

const RENEW_WINDOW = 43_200;
const PRICE = 10_000n;
const STASHED = 10n;
const PAID = 4n;
const url = stack.arkdUrl;
const now = () => BigInt(Math.floor(Date.now() / 1000));
const evidence = new Map<string, unknown>();
const record = (name: string, value: unknown) => {
  evidence.set(name, value);
  writeFileSync(join(evidenceDir, `bag-e2e-${runId}.json`), JSON.stringify(Object.fromEntries(evidence), (_k, v: unknown) =>
    typeof v === "bigint" ? v.toString() : v instanceof Uint8Array ? hex.encode(v) : v, 2));
};

let world: World;
let heroArt: Compiled;

after(() => {
  record("finishedAt", new Date().toISOString());
  setTimeout(() => process.exit(), 5_000);
});

test("a hero's bag through the operator: stash, read back, unstash, the six-kind cap, replay", async () => {
  const deps = providers(stack);
  const publisher = await fundedWallet(20_000);
  const pub = schnorr.getPublicKey(publisher.privateKey);
  const plan = { seqSupply: 10n, gen0: 10n, treasury: pub, price: PRICE };
  const genesis = await issueGenesis(deps, publisher, pub, [plan]);
  const trophy = await issueTrophy(url, await fundedWallet(1_000), 1n);
  const manifest = await planManifest(deps, url, genesis, pub, [plan], RENEW_WINDOW, { trophy, stockWindow: RENEW_WINDOW + 2 * MAX_HUNT });
  world = await openWorld(manifest, deps);
  writeFileSync(join(evidenceDir, `bag-world-${runId}.json`), serializeManifest(manifest));
  record("operator", { maxTxWeight: (await world.operator.getInfo()).maxTxWeight });
  heroArt = compile("hero");
  const bind = bindVault(world, await coin(url, genesis, 0), world.lane(0n).pkScript, keySigner(publisher.privateKey));
  await spend(world, bind.legs, bind.spec);

  const owner = schnorr.utils.randomSecretKey();
  const ownerKey = schnorr.getPublicKey(owner);
  const wallet = await fundedWallet(100_000);
  const program = ArkAddress.decode(await wallet.getAddress()).pkScript.slice(2);
  let hero = await hatchedHero({ key: ownerKey, program, card: await signCard(world.worldId, program, keySigner(owner)) }, wallet);
  const notAfter = now() + 3600n;
  const target = (h: Hero) => ({ worldId: world.worldId, serial: h.serial, seq: h.state.seq as bigint, notAfter });
  const sign = (digest: Uint8Array) => schnorr.sign(digest, owner);
  const fundScript = hex.encode(world.fund(ownerKey).pkScript);
  const fundCoins = async (fundings: readonly ReturnType<typeof A.stashFunding>[]) => {
    const [first, ...rest] = fundings.map((f) => ({ address: f.address, amount: Number(f.amount), assets: f.assets }));
    const txid = await wallet.send(first!, ...rest);
    return waitFor("the Fund coins", async () => {
      const found = (await coinsAt(url, [fundScript], true)).filter((c) => c.txid === txid);
      return found.length === fundings.length && found;
    });
  };
  const stashing = (h: Hero, fund: Coin) => {
    const [unit] = fund.assets;
    const sig = sign(K.stashDigest({ ...target(h), asset: assetArg(unit!.assetId), amount: BigInt(unit!.amount), fund: A.fundOutpoint(world, h, fund) }));
    return A.stash(world, h, { fund, notAfter, sig });
  };
  const carrying = (coins: readonly Coin[], assetId: string) => coins.find((c) => c.assets[0]?.assetId === assetId)!;

  const gem = await wallet.assetManager.issue({ amount: 100n });
  record("issue", gem);
  const [fund] = await fundCoins([A.stashFunding(world, hero, gem.assetId, STASHED)]);
  let before = hero;
  hero = (await operate("stash", stashing(hero, fund!))).hero;
  assert.deepEqual(assetsOf(hero.coin), { [world.assets.hero]: hero.serial, [gem.assetId]: STASHED });
  assert.equal(BigInt(hero.coin.value), BigInt(before.coin.value) + K.CARRIER);
  assert.equal(hero.coin.script, before.coin.script);
  assert.deepEqual(hero.sheet, before.sheet);
  assert.deepEqual(hero.state, { ...before.state, seq: (before.state.seq as bigint) + 1n });

  const payout = { assetId: gem.assetId, amount: PAID, toProgram: program, notAfter };
  const unstashSig = sign(K.unstashDigest({ ...target(hero), asset: assetArg(gem.assetId), amount: PAID, toProgram: program }));
  before = hero;
  const unstashed = await operate("unstash", A.unstash(world, hero, { ...payout, sig: unstashSig }));
  hero = unstashed.hero;
  assert.deepEqual(assetsOf(hero.coin), { [world.assets.hero]: hero.serial, [gem.assetId]: STASHED - PAID });
  assert.equal(BigInt(hero.coin.value), BigInt(before.coin.value) - K.CARRIER);
  assert.deepEqual(hero.state, { ...before.state, seq: (before.state.seq as bigint) + 1n });
  const received = await waitFor("the wallet lists the unstashed units",
    async () => (await wallet.getVtxos()).find((v) => v.txid === unstashed.arkTxid && v.vout === 1), 30_000);
  record("wallet received", received);
  assert.equal(received.value, Number(K.CARRIER));
  assert.deepEqual(received.assets, [{ assetId: gem.assetId, amount: PAID }]);

  const kinds: string[] = [];
  for (let i = 0; i < K.BAG_KINDS; i++) kinds.push((await wallet.assetManager.issue({ amount: 1n })).assetId);
  record("more kinds", kinds);
  const funds = await fundCoins(kinds.map((id) => A.stashFunding(world, hero, id, 1n)));
  for (const id of kinds.slice(0, -1)) hero = (await operate(`stash ${id}`, stashing(hero, carrying(funds, id)))).hero;
  assert.equal(Object.keys(assetsOf(hero.coin)).length, 1 + K.BAG_KINDS);
  const seventh = kinds.at(-1)!;
  assert.throws(() => A.stashFunding(world, hero, seventh, 1n), /at most six kinds/);
  await expectRefused("a seventh kind", stashing(hero, carrying(funds, seventh)), "at most six kinds in the bag");

  await expectRefused("the spent unstash signature on the current coin", A.unstash(world, hero, { ...payout, sig: unstashSig }), "owner signed");
});

async function hatchedHero(owner: Destination, wallet: FundedWallet): Promise<Hero> {
  const funding = A.offerFunding(world, owner, 0n);
  const offer = await coin(url, await wallet.send({ address: funding.address, amount: Number(funding.amount) }), 0);
  const round = A.nextRound(Number(now()));
  const summon = A.summon(world, { lane: await laneCoin(world, 0n), offer, owner, round });
  const egg = await readHero(world, await coin(url, (await spend(world, summon.legs, summon.spec)).arkTxid, 0));
  await sleep(Math.max(0, timeOfRound(round, BEACON) + 2 - Number(now())) * 1_000);
  const beacon = await waitFor(`drand round ${round}`, () => fetchRound(round).catch(() => undefined), 60_000);
  return (await operate("hatch", A.hatch(world, egg, hex.decode(beacon.signature)))).hero;
}

async function operate(name: string, s: A.Spend) {
  const { arkTxid, finalArkTx } = await spend(world, s.legs, s.spec);
  const hero = await readHero(world, await coin(url, arkTxid, 0));
  record(name, { arkTxid, inputs: s.legs.map((l) => l.coin), value: hero.coin.value, assets: hero.coin.assets, state: hero.state, size: weighed(finalArkTx) });
  return { arkTxid, hero };
}

const expectRefused = (name: string, s: A.Spend, expect: string) => {
  const leg = s.legs[0]!;
  return refused(name, spend(world, s.legs, s.spec), { art: heroArt, c: leg.contract, fn: leg.fn }, expect,
    s.legs.map((l) => l.coin), (r) => record(name, r));
};
