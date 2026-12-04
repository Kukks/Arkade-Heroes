import { test, after } from "node:test";
import assert from "node:assert/strict";
import { hex } from "@scure/base";
import { schnorr } from "@noble/curves/secp256k1.js";
import { ArkAddress } from "@arkade-os/sdk";
import * as A from "../../src/world/actions.ts";
import { audit } from "../../src/world/audit.ts";
import { signCard } from "../../src/world/card.ts";
import { createWorld } from "../../src/world/genesis.ts";
import { serialOf } from "../../src/world/kernel.ts";
import { assetsOf, coin, coinsAt, laneCoin, type Coin } from "../../src/world/ledger.ts";
import { spend } from "../../src/world/tx.ts";
import { openWorld } from "../../src/world/world.ts";
import { keySigner, providers } from "../../tools/regtest.ts";
import { evidence, fundedWallet, saveEvidence, stack, waitFor } from "./lib/env.ts";
import { compile, refused } from "./lib/ark.ts";

const url = stack.arkdUrl;
const now = () => Math.floor(Date.now() / 1000);

after(() => {
  evidence.finishedAt = new Date().toISOString();
  saveEvidence();
  setTimeout(() => process.exit(), 5_000);
});

test("a lane with a supply of 2 summons both its heroes, burning its last SEQ and GEN0, and refuses a third summon", async () => {
  const arts = { vault: compile("genesis_vault"), lane: compile("mint_lane"), hero: compile("hero"), offer: compile("offer") };
  const deps = { ...providers(stack), programs: { vault: arts.vault.program, lane: arts.lane.program, hero: arts.hero.program, offer: arts.offer.program } };
  const publisher = await fundedWallet(30_000);
  const buyer = await fundedWallet(10_000);
  const publisherKey = schnorr.getPublicKey(publisher.privateKey);
  const manifest = await createWorld(deps, {
    operator: url, wallet: publisher, renewWindow: 86_400, publisher: { key: publisherKey, sign: keySigner(publisher.privateKey) },
    lanes: [{ seqSupply: 2n, gen0: 2n, treasury: publisherKey, price: 1_000n }],
  });
  const world = await openWorld(manifest, deps);
  await audit(world);
  evidence.world = manifest.genesis;

  const key = schnorr.getPublicKey(buyer.privateKey);
  const program = ArkAddress.decode(await buyer.getAddress()).pkScript.slice(2);
  const owner = { key, program, card: await signCard(world.worldId, program, keySigner(buyer.privateKey)) };
  const offerScript = hex.encode(world.offer(key, program).pkScript);
  const offers: Coin[] = [];
  for (let i = 0; i < 3; i++) {
    const f = A.offerFunding(world, owner, 0n);
    const txid = await buyer.send({ address: f.address, amount: Number(f.amount) });
    offers.push(await waitFor(`offer ${txid}`, async () => (await coinsAt(url, [offerScript])).find((c) => c.txid === txid && !c.isSpent), 20_000));
  }

  let lane = await laneCoin(world, 0n);
  for (const minted of [0n, 1n]) {
    const s = A.summon(world, { lane, offer: offers[Number(minted)]!, owner, round: A.nextRound(now()) });
    const sent = await spend(world, s.legs, s.spec);
    const egg = await coin(url, sent.arkTxid, 0);
    const next = await coin(url, sent.arkTxid, 1);
    evidence[`summon${minted}`] = { summon: sent.arkTxid, assets: s.spec.assets, egg, lane: next };
    saveEvidence();
    assert.deepEqual(assetsOf(egg), { [world.assets.hero]: serialOf(0n, minted) });
    lane = next;
  }
  assert.deepEqual(assetsOf(lane), { [world.assets.heroCtrl]: 1n });

  assert.throws(() => A.summon(world, { lane, offer: offers[2]!, owner, round: A.nextRound(now()) }), /lane 0 is empty: no SEQ left to burn for a summon/);
  // The builder refuses the empty lane, so the operator is shown that coin claimed to hold one more SEQ and GEN0.
  const claimed = { ...lane, assets: [...lane.assets, { assetId: world.assets.seq, amount: "1" }, { assetId: world.assets.gen0, amount: "1" }] };
  const third = () => A.summon(world, { lane: claimed, offer: offers[2]!, owner, round: A.nextRound(now()) });
  const at = { art: arts.lane, c: world.lane(0n), fn: "summon" };
  const record = (arm: string) => (r: object) => {
    evidence[arm] = r;
    saveEvidence();
  };
  const s = third();
  await refused("thirdSummon", spend(world, s.legs, s.spec), at,
    new RegExp(`ASSET_INPUT_INVALID .*${world.assets.seq} but asset not found in tx input 0`), [lane, offers[2]!], record("thirdSummon"));
  const u = third();
  const unclaimed = { ...u.spec, assets: (u.spec.assets ?? []).filter((a) => a.assetId !== world.assets.seq && a.assetId !== world.assets.gen0) };
  await refused("thirdSummonClaimingNoCounter", spend(world, u.legs, unclaimed), at, /lookup\(seqAsset\)/, [lane, offers[2]!], record("thirdSummonClaimingNoCounter"));
});
