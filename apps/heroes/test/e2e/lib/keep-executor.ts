import assert from "node:assert/strict";
import { after } from "node:test";
import { schnorr } from "@noble/curves/secp256k1.js";
import { hex } from "@scure/base";
import { ArkAddress, RestExecutorProvider } from "@arkade-os/sdk";
import { BEACON, fetchRound, timeOfRound } from "../../../src/beacon.ts";
import { Mode, Roll, Sheet, State } from "@arkade/packet-state";
import * as A from "../../../src/world/actions.ts";
import { signCard } from "../../../src/world/card.ts";
import { createWorld, issueTrophy } from "../../../src/world/genesis.ts";
import { registerKeep } from "../../../src/world/keep.ts";
import { stashDigest } from "../../../src/world/kernel.ts";
import { assetsOf, coin, coinAt, coinsAt, held, laneCoin, packetsOf, readHero, type Coin, type Hero } from "../../../src/world/ledger.ts";
import { spend, type Signer } from "../../../src/world/tx.ts";
import { assetArg, openWorld, type World } from "../../../src/world/world.ts";
import { keySigner, providers } from "../../../tools/regtest.ts";
import { keepTemplateId } from "../../../tools/register-keep.ts";
import { evidence, executorUrl, fundedWallet, saveEvidence, sleep, stack, waitFor, type FundedWallet } from "./env.ts";

const url = stack.arkdUrl;
const LATE = 900;
const now = () => Math.floor(Date.now() / 1_000);
const outpoint = (c: Pick<Coin, "txid" | "vout">) => `${c.txid}:${c.vout}`;

export async function heroAfter(world: World, step: A.Spend, vout = 0): Promise<Hero> {
  const { arkTxid } = await spend(world, step.legs, step.spec);
  return readHero(world, await coin(url, arkTxid, vout));
}

export async function beacon(round: number): Promise<Uint8Array> {
  await sleep(Math.max(0, timeOfRound(round, BEACON) + 2 - now()) * 1_000);
  const value = await waitFor(`drand round ${round}`, () => fetchRound(round).catch(() => undefined), 60_000);
  return hex.decode(value.signature);
}

async function stash(world: World, hero: Hero, wallet: FundedWallet) {
  const assetId = await issueTrophy(url, wallet, 2n);
  const bag = A.stashFunding(world, hero, assetId, 2n);
  const fundTxid = await wallet.send({ recipients: [{ ...bag, amount: Number(bag.amount) }] });
  const fund = await coin(url, fundTxid, 0);
  const notAfter = BigInt(now() + 300);
  const sig = await keySigner(wallet.privateKey)(stashDigest({
    worldId: world.worldId, serial: hero.serial, seq: hero.state.seq as bigint, notAfter,
    asset: assetArg(assetId), amount: 2n, fund: A.fundOutpoint(world, hero, fund),
  }));
  const withBag = await heroAfter(world, A.stash(world, hero, { fund, notAfter, sig }));
  assert.deepEqual(assetsOf(withBag.coin), { [world.assets.hero]: hero.serial, [assetId]: 2n });
  return withBag;
}

type AfterHatch = (world: World, hero: Hero, sign: Signer) => Promise<Hero>;

async function prepare(renewWindow: number, afterHatch?: AfterHatch) {
  const deps = providers(stack);
  const wallet = await fundedWallet(40_000);
  try {
    const sign = keySigner(wallet.privateKey);
    const key = schnorr.getPublicKey(wallet.privateKey);
    const program = ArkAddress.decode(await wallet.getAddress()).pkScript.slice(2);
    const manifest = await createWorld(deps, {
      operator: url, wallet, publisher: { key, sign }, renewWindow,
      lanes: [{ seqSupply: 10n, gen0: 10n, treasury: program, price: 1_000n }],
    });
    const world = await openWorld(manifest, deps);
    const owner = { key, program, card: await signCard(world.worldId, program, sign) };
    const funding = A.offerFunding(world, owner, 0n);
    const offer = await coin(url, await wallet.send({ address: funding.address, amount: Number(funding.amount) }), 0);
    const round = A.nextRound(now());
    const egg = await heroAfter(world, A.summon(world, { lane: await laneCoin(world, 0n), offer, owner, round }));
    const hatched = await heroAfter(world, A.hatch(world, egg, await beacon(round)));
    assert.equal(hatched.state.mode, Mode.IDLE);
    assert.equal(hatched.roll, undefined);
    const withBag = await stash(world, hatched, wallet);
    const hero = afterHatch ? await afterHatch(world, withBag, sign) : withBag;
    return { world, hero, sign };
  } finally {
    await wallet.dispose();
  }
}

export async function runKeepExecutor(label: string, renewWindow: number, afterHatch?: AfterHatch) {
  assert.ok(executorUrl, "HEROES_E2E_EXECUTOR names the executor on the test operator");
  const templateId = await keepTemplateId();
  const executor = new RestExecutorProvider(executorUrl);
  const { world, hero, sign } = await prepare(renewWindow, afterHatch);
  const source = hero.coin;
  const sourceId = outpoint(source);
  const address = world.hero(hero.serial).address;
  assert.ok(source.expiresAt !== undefined, "the source coin has an expiry");
  const due = source.expiresAt - renewWindow;
  if (!afterHatch) assert.ok(due <= now(), "the freshly hatched hero is already in its renewal window");
  const seen = { before: hero, walletClosed: true, due, registeredAt: now() };
  evidence[label] = seen;
  saveEvidence();
  const end = Math.max(now(), due) + LATE;
  const d = await registerKeep(world, hero, sign, executorUrl, templateId, BigInt(end + 60));
  assert.equal(d.status, "active");
  assert.equal(d.templateId, templateId);
  assert.deepEqual(d.inputs.map((i) => [i.address, i.script]), [[address, source.script]]);
  const watched = await waitFor(`executor schedule for ${sourceId}`, async () => {
    const view = await executor.getDelegation(address);
    assert.equal(view.delegation.id, d.id);
    return view.coins.find((c) => c.outpoint === sourceId && c.due !== undefined);
  });
  assert.equal(watched.due, due);
  evidence[label] = { ...seen, delegationId: d.id, watched };
  saveEvidence();
  console.log(`${label}: executor watches ${sourceId}, due ${new Date(due * 1_000).toISOString()}`);

  await sleep(Math.max(0, due - now()) * 1_000);
  let replacement: Coin | undefined;
  let latest = watched;
  while (now() < end) {
    const view = await executor.getDelegation(address);
    const old = view.coins.find((c) => c.outpoint === sourceId);
    if (old) latest = old;
    if (old?.status === "spent") {
      replacement = (await coinsAt(url, [source.script], true)).find((c) => outpoint(c) !== sourceId && held(c, world.assets.hero) === hero.serial);
      if (replacement) break;
    }
    await sleep(5_000);
  }
  evidence[label] = { ...seen, delegationId: d.id, watched, latest };
  saveEvidence();
  assert.ok(replacement, `executor did not renew ${sourceId} by ${new Date(end * 1_000).toISOString()}; due ${new Date(due * 1_000).toISOString()}`);
  const renewed = await readHero(world, replacement);
  evidence[label] = { ...seen, delegationId: d.id, watched, latest, renewed };
  saveEvidence();
  assert.equal((await coinAt(url, source.txid, source.vout))?.isSpent, true);
  assert.equal(replacement.script, source.script);
  assert.equal(replacement.value, source.value);
  assert.deepEqual(assetsOf(replacement), assetsOf(source));
  assert.ok(replacement.expiresAt !== undefined && replacement.expiresAt > source.expiresAt);
  assert.equal(replacement.vout, 0);
  assert.equal(renewed.slot, 0);
  assert.deepEqual([renewed.sheet, renewed.state], [hero.sheet, hero.state]);
  assert.equal(renewed.roll, undefined);
  const [before, after] = await Promise.all([packetsOf(url, source.txid), packetsOf(url, replacement.txid)]);
  for (const layout of [Sheet, State]) {
    const offset = hero.slot * layout.size;
    assert.deepEqual(after[layout.type], before[layout.type]!.slice(offset, offset + layout.size));
  }
  assert.equal(after[Roll.type], undefined);
}

after(() => {
  evidence.finishedAt = new Date().toISOString();
  saveEvidence();
});
