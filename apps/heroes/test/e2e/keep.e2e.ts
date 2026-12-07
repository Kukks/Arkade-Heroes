import assert from "node:assert/strict";
import { after, test } from "node:test";
import { schnorr } from "@noble/curves/secp256k1.js";
import { hex } from "@scure/base";
import { ArkAddress } from "@arkade-os/sdk";
import { BEACON, fetchRound, timeOfRound } from "../../src/beacon.ts";
import { Mode } from "@arkade/packet-state";
import * as A from "../../src/world/actions.ts";
import { signCard } from "../../src/world/card.ts";
import { createWorld, issueTrophy } from "../../src/world/genesis.ts";
import { keepDigest } from "../../src/world/keep.ts";
import { bumpDigest, stashDigest } from "../../src/world/kernel.ts";
import { assetsOf, coin, coinAt, coinsAt, laneCoin, readHero } from "../../src/world/ledger.ts";
import { register, renewInBatch, spend } from "../../src/world/tx.ts";
import { assetArg, openWorld, programsOf, type World } from "../../src/world/world.ts";
import { keySigner, providers } from "../../tools/regtest.ts";
import { compile, refused } from "./lib/ark.ts";
import { evidence, fundedWallet, saveEvidence, sleep, stack, waitFor } from "./lib/env.ts";

const url = stack.arkdUrl;
const now = () => Math.floor(Date.now() / 1_000);

after(() => {
  evidence.finishedAt = new Date().toISOString();
  saveEvidence();
  setTimeout(() => process.exit(), 5_000);
});

async function spendHero(world: World, step: A.Spend) {
  const { arkTxid } = await spend(world, step.legs, step.spec);
  return readHero(world, await coin(url, arkTxid, 0));
}

async function setup() {
  const art = compile("hero");
  const providersForWorld = providers(stack);
  const deps = { ...providersForWorld, programs: { ...programsOf(providersForWorld), hero: art.program } };
  const wallet = await fundedWallet(40_000);
  try {
    const sign = keySigner(wallet.privateKey);
    const key = schnorr.getPublicKey(wallet.privateKey);
    const program = ArkAddress.decode(await wallet.getAddress()).pkScript.slice(2);
    const manifest = await createWorld(deps, {
      operator: url, wallet, publisher: { key, sign }, renewWindow: 172_800,
      lanes: [{ seqSupply: 10n, gen0: 10n, treasury: program, price: 1_000n }],
    });
    const world = await openWorld(manifest, deps);
    evidence.world = manifest.genesis;
    const owner = { key, program, card: await signCard(world.worldId, program, sign) };
    const funding = A.offerFunding(world, owner, 0n);
    const offer = await coin(url, await wallet.send({ address: funding.address, amount: Number(funding.amount) }), 0);
    const round = A.nextRound(now());
    const egg = await spendHero(world, A.summon(world, { lane: await laneCoin(world, 0n), offer, owner, round }));
    await sleep(Math.max(0, timeOfRound(round, BEACON) + 2 - now()) * 1_000);
    const beacon = await waitFor(`drand round ${round}`, () => fetchRound(round).catch(() => undefined), 60_000);
    const hatched = await spendHero(world, A.hatch(world, egg, hex.decode(beacon.signature)));
    assert.equal(hatched.state.mode, Mode.IDLE);
    assert.equal(hatched.roll, undefined);

    const notAfter = BigInt(now() + 900);
    const target = { worldId: world.worldId, serial: hatched.serial, notAfter };
    const epoch = hatched.state.epoch as bigint;
    const consent = { notAfter, sig: await sign(keepDigest({ ...target, epoch })) };
    const assetId = await issueTrophy(url, wallet, 2n);
    const bag = A.stashFunding(world, hatched, assetId, 2n);
    const fund = await coin(url, await wallet.send({ recipients: [{ ...bag, amount: Number(bag.amount) }] }), 0);
    const seq = hatched.state.seq as bigint;
    const sig = await sign(stashDigest({ ...target, seq, asset: assetArg(assetId), amount: 2n, fund: A.fundOutpoint(world, hatched, fund) }));
    const hero = await spendHero(world, A.stash(world, hatched, { fund, notAfter, sig }));
    assert.equal(hero.state.seq, seq + 1n);
    assert.equal(hero.state.epoch, epoch);
    assert.deepEqual(assetsOf(hero.coin), { [world.assets.hero]: hero.serial, [assetId]: 2n });
    return { art, world, hero, consent, sign };
  } finally {
    await wallet.dispose();
  }
}

test("with the wallet closed, consent renews the hero after its sequence advances and is refused after its epoch advances", async () => {
  const { art, world, hero, consent, sign } = await setup();
  assert.ok(hero.coin.expiresAt !== undefined && A.dueForRenewal(world, hero.coin, now()));
  const keep = A.keepHero(world, hero, consent);
  const batch = await renewInBatch(world, keep.legs, keep.packets);
  evidence.batch = batch;
  saveEvidence();
  assert.ok(batch.commitmentTxid, `batch: ${batch.error} ${JSON.stringify(batch.events)}`);
  const renewed = await waitFor("the renewed hero", async () => (await coinsAt(url, [hero.coin.script], true))
    .find((c) => (c.txid !== hero.coin.txid || c.vout !== hero.coin.vout) && c.commitmentTxids.includes(batch.commitmentTxid!)), 30_000);
  const kept = await readHero(world, renewed);
  evidence.renewed = { before: hero, after: kept };
  saveEvidence();
  assert.equal((await coinAt(url, hero.coin.txid, hero.coin.vout))?.isSpent, true);
  assert.equal(renewed.script, hero.coin.script);
  assert.ok(renewed.expiresAt !== undefined && renewed.expiresAt > hero.coin.expiresAt);
  assert.equal(renewed.value, hero.coin.value);
  assert.deepEqual(assetsOf(renewed), assetsOf(hero.coin));
  assert.deepEqual([kept.sheet, kept.state, kept.roll], [hero.sheet, hero.state, hero.roll]);

  const notAfter = BigInt(now() + 600);
  const seq = kept.state.seq as bigint;
  const sig = await sign(bumpDigest({ worldId: world.worldId, serial: kept.serial, seq, notAfter }));
  const bumped = await spendHero(world, A.bump(world, kept, { notAfter, sig }));
  assert.equal(bumped.state.epoch, (hero.state.epoch as bigint) + 1n);
  assert.ok(BigInt(now()) < consent.notAfter);
  const stale = A.keepHero(world, bumped, consent);
  await refused("consent from before the bump", register(world, stale.legs, stale.packets),
    { art, c: world.hero(bumped.serial), fn: "keep" }, "owner consented", [bumped.coin], (result) => {
      evidence.bump = { hero: bumped, refusal: result };
      saveEvidence();
    });
});
