import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { after, test } from "node:test";
import { join } from "node:path";
import { schnorr } from "@noble/curves/secp256k1.js";
import { hex } from "@scure/base";
import { ArkAddress, arkade } from "@arkade-os/sdk";
import { BEACON, fetchRound, timeOfRound } from "../../src/beacon.ts";
import readerArtifact from "../artifacts/reader.json" with { type: "json" };
import * as A from "../../src/world/actions.ts";
import { p2tr } from "../../src/world/address.ts";
import { signCard, type Destination } from "../../src/world/card.ts";
import { bindVault, issueGenesis, issueTrophy, planManifest } from "../../src/world/genesis.ts";
import * as K from "../../src/world/kernel.ts";
import { coin, coinAt, heroesOf, laneCoin, readHero, type Coin, type Hero } from "../../src/world/ledger.ts";
import { serializeManifest } from "../../src/world/manifest.ts";
import { spend } from "../../src/world/tx.ts";
import { MAX_HUNT } from "../../src/world/wilds.ts";
import { functionHash, openWorld, type World } from "../../src/world/world.ts";
import { keySigner, providers } from "../../tools/regtest.ts";
import { compile, refused, type Compiled } from "./lib/ark.ts";
import { evidenceDir, fundedWallet, runId, sleep, stack, waitFor, type FundedWallet } from "./lib/env.ts";

const PRICE = 10_000n;
const url = stack.arkdUrl;
const now = () => BigInt(Math.floor(Date.now() / 1000));
const evidence = new Map<string, unknown>();
const record = (name: string, value: unknown) => {
  evidence.set(name, value);
  writeFileSync(join(evidenceDir, `retire-e2e-${runId}.json`), JSON.stringify(Object.fromEntries(evidence), (_k, v: unknown) =>
    typeof v === "bigint" ? v.toString() : v instanceof Uint8Array ? hex.encode(v) : v, 2));
};

let world: World;
let heroArt: Compiled;

after(() => {
  record("finishedAt", new Date().toISOString());
  setTimeout(() => process.exit(), 5_000);
});

test("a hero attests to a reader and retires to its owner's wallet through the operator; stale signatures are refused", async () => {
  const deps = providers(stack);
  const publisher = await fundedWallet(20_000);
  const pub = schnorr.getPublicKey(publisher.privateKey);
  const plan = { seqSupply: 10n, gen0: 10n, treasury: pub, price: PRICE };
  const genesis = await issueGenesis(deps, publisher, pub, [plan]);
  const trophy = await issueTrophy(url, await fundedWallet(1_000), 1n);
  const manifest = await planManifest(deps, url, genesis, pub, [plan], 43_200, { trophy, stockWindow: 43_200 + 2 * MAX_HUNT });
  world = await openWorld(manifest, deps);
  writeFileSync(join(evidenceDir, `retire-world-${runId}.json`), serializeManifest(manifest));
  heroArt = compile("hero");
  const bind = bindVault(world, await coin(url, genesis, 0), world.lane(0n).pkScript, keySigner(publisher.privateKey));
  await spend(world, bind.legs, bind.spec);

  const owner = schnorr.utils.randomSecretKey();
  const ownerKey = schnorr.getPublicKey(owner);
  const wallet = await fundedWallet(20_000);
  const program = ArkAddress.decode(await wallet.getAddress()).pkScript.slice(2);
  let hero = await hatchedHero({ key: ownerKey, program, card: await signCard(world.worldId, program, keySigner(owner)) }, wallet);
  const notAfter = now() + 3600n;
  const target = (h: Hero) => ({ worldId: world.worldId, serial: h.serial, seq: h.state.seq as bigint, notAfter });
  const sign = (digest: Uint8Array) => schnorr.sign(digest, owner);
  const plainExit = (h: Hero) => sign(K.retireDigest({ ...target(h), destination: new Uint8Array(32), payout: program }));
  const staleExit = plainExit(hero);

  assert.ok(arkade.isCompilerArtifact(readerArtifact));
  const reader = world.client.contract(arkade.programFromArtifact(readerArtifact), { attestHash: A.attestHash(world, hero.serial), minXp: 0n });
  let readerCoin = await coin(url, await wallet.send({ address: reader.address, amount: 2_000 }), 0);
  assert.equal(readerCoin.script, hex.encode(reader.pkScript));
  const leg = (c: Coin) => ({ coin: c, contract: reader, fn: "admit", args: [0n] });
  const attest = (h: Hero, c: Coin, sig: Uint8Array) => A.attest(world, h, leg(c), { outputs: [{ script: reader.pkScript, amount: BigInt(c.value) }] }, { notAfter, sig });
  const attestSig = sign(K.attestDigest({ ...target(hero), readerHash: functionHash(reader, "admit"), reader: A.readerOutpoint(world, leg(readerCoin)) }));

  const before = hero;
  const attested = attest(hero, readerCoin, attestSig);
  const { arkTxid } = await spend(world, attested.legs, attested.spec);
  hero = await readHero(world, await coin(url, arkTxid, 0));
  readerCoin = await coin(url, arkTxid, 1);
  record("attest", { arkTxid, inputs: attested.legs.map((l) => l.coin), hero: hero.coin, state: hero.state, reader: readerCoin });
  assert.equal(hero.coin.script, before.coin.script);
  assert.equal(hero.coin.value, before.coin.value);
  assert.deepEqual(hero.coin.assets, before.coin.assets);
  assert.deepEqual(hero.sheet, before.sheet);
  assert.deepEqual(hero.state, { ...before.state, seq: (before.state.seq as bigint) + 1n });

  await expectRefused("the attest signature replayed after seq advanced", attest(hero, readerCoin, attestSig), "owner signed");
  await expectRefused("a plain-exit signature from before the attest", A.retire(world, hero, { payout: program, notAfter, sig: staleExit }), "owner signed");

  assert.ok((await heroesOf(world, ownerKey)).some((h) => h.serial === hero.serial));
  const exit = A.retire(world, hero, { payout: program, notAfter, sig: plainExit(hero) });
  const retired = await spend(world, exit.legs, exit.spec);
  const received = await waitFor("the wallet lists the retired hero's value",
    async () => (await wallet.getVtxos()).find((v) => v.txid === retired.arkTxid && v.vout === 0), 30_000);
  const paid = await coin(url, retired.arkTxid, 0);
  const left = await heroesOf(world, ownerKey);
  record("retire", { arkTxid: retired.arkTxid, hero: hero.coin, received, paid, heroesOf: left.map((h) => h.serial), skipped: left.skipped });
  assert.equal(BigInt(received.value), BigInt(hero.coin.value));
  assert.equal(paid.script, hex.encode(p2tr(program)));
  assert.ok(!paid.assets.some((a) => a.assetId === world.assets.hero));
  assert.equal((await coinAt(url, hero.coin.txid, hero.coin.vout))?.isSpent, true);
  assert.ok(!left.some((h) => h.serial === hero.serial));
});

async function hatchedHero(owner: Destination, wallet: FundedWallet): Promise<Hero> {
  const funding = A.offerFunding(world, owner, 0n);
  const offer = await coin(url, await wallet.send({ address: funding.address, amount: Number(funding.amount) }), 0);
  const round = A.nextRound(Number(now()));
  const summon = A.summon(world, { lane: await laneCoin(world, 0n), offer, owner, round });
  const egg = await readHero(world, await coin(url, (await spend(world, summon.legs, summon.spec)).arkTxid, 0));
  await sleep(Math.max(0, timeOfRound(round, BEACON) + 2 - Number(now())) * 1_000);
  const beacon = await waitFor(`drand round ${round}`, () => fetchRound(round).catch(() => undefined), 60_000);
  const hatch = A.hatch(world, egg, hex.decode(beacon.signature));
  return readHero(world, await coin(url, (await spend(world, hatch.legs, hatch.spec)).arkTxid, 0));
}

const expectRefused = (name: string, s: A.Spend, expect: string) => {
  const leg = s.legs[0]!;
  return refused(name, spend(world, s.legs, s.spec), { art: heroArt, c: leg.contract, fn: leg.fn }, expect,
    s.legs.map((l) => l.coin), (r) => record(name, r));
};
