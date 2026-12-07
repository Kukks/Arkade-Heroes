import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { after, test } from "node:test";
import { join } from "node:path";
import { schnorr } from "@noble/curves/secp256k1.js";
import { base64, hex } from "@scure/base";
import { ArkAddress, Transaction } from "@arkade-os/sdk";
import { BEACON, fetchRound, timeOfRound } from "../../src/beacon.ts";
import * as A from "../../src/world/actions.ts";
import { p2tr } from "../../src/world/address.ts";
import { signCard, type Destination } from "../../src/world/card.ts";
import { bindVault, issueGenesis, issueTrophy, planManifest } from "../../src/world/genesis.ts";
import * as K from "../../src/world/kernel.ts";
import { coin, coinAt, laneCoin, readHero, type Coin, type Hero } from "../../src/world/ledger.ts";
import { serializeManifest } from "../../src/world/manifest.ts";
import { build, spend } from "../../src/world/tx.ts";
import { MAX_HUNT } from "../../src/world/wilds.ts";
import { openWorld, type World } from "../../src/world/world.ts";
import { keySigner, providers } from "../../tools/regtest.ts";
import { compile, refused, weighed, type Compiled } from "./lib/ark.ts";
import { evidenceDir, fundedWallet, runId, sleep, stack, waitFor, type FundedWallet } from "./lib/env.ts";

const RENEW_WINDOW = 43_200;
const PRICE = 10_000n;
const FIRST = 600_000n;
const WITHDRAWN = 100_000n;
const ENERGY = 3n;
const TWIN = 1_000n;
const url = stack.arkdUrl;
const now = () => BigInt(Math.floor(Date.now() / 1000));
const evidence = new Map<string, unknown>();
const record = (name: string, value: unknown) => {
  evidence.set(name, value);
  writeFileSync(join(evidenceDir, `purse-e2e-${runId}.json`), JSON.stringify(Object.fromEntries(evidence), (_k, v: unknown) =>
    typeof v === "bigint" ? v.toString() : v instanceof Uint8Array ? hex.encode(v) : v, 2));
};

let world: World;
let heroArt: Compiled;

after(() => {
  record("finishedAt", new Date().toISOString());
  setTimeout(() => process.exit(), 5_000);
});

test("a hero's purse through the operator: deposit, cap, cancel, withdraw, train, bump, replay", async () => {
  const deps = providers(stack);
  const publisher = await fundedWallet(20_000);
  const pub = schnorr.getPublicKey(publisher.privateKey);
  const plan = { seqSupply: 10n, gen0: 10n, treasury: pub, price: PRICE };
  const genesis = await issueGenesis(deps, publisher, pub, [plan]);
  const trophy = await issueTrophy(url, await fundedWallet(1_000), 1n);
  const manifest = await planManifest(deps, url, genesis, pub, [plan], RENEW_WINDOW, { trophy, stockWindow: RENEW_WINDOW + 2 * MAX_HUNT });
  world = await openWorld(manifest, deps);
  writeFileSync(join(evidenceDir, `purse-world-${runId}.json`), serializeManifest(manifest));
  record("operator", { maxTxWeight: (await world.operator.getInfo()).maxTxWeight });
  heroArt = compile("hero");
  const bind = bindVault(world, await coin(url, genesis, 0), world.lane(0n).pkScript, keySigner(publisher.privateKey));
  await spend(world, bind.legs, bind.spec);

  const owner = schnorr.utils.randomSecretKey();
  const ownerKey = schnorr.getPublicKey(owner);
  const wallet = await fundedWallet(1_100_000);
  const program = ArkAddress.decode(await wallet.getAddress()).pkScript.slice(2);
  let hero = await hatchedHero({ key: ownerKey, program, card: await signCard(world.worldId, program, keySigner(owner)) }, wallet);
  const notAfter = now() + 3600n;
  const target = (h: Hero) => ({ worldId: world.worldId, serial: h.serial, seq: h.state.seq as bigint, notAfter });
  const sign = (digest: Uint8Array) => schnorr.sign(digest, owner);
  const fundCoin = async (address: string, amount: bigint) => {
    const c = await coin(url, await wallet.send({ address, amount: Number(amount) }), 0);
    assert.equal(c.script, hex.encode(world.fund(ownerKey).pkScript));
    return c;
  };

  const depositing = (h: Hero, fund: Coin, signedFor = fund) =>
    A.deposit(world, h, { fund, notAfter, sig: sign(K.depositDigest({ ...target(h), amount: BigInt(fund.value), fund: A.fundOutpoint(world, h, signedFor) })) });
  const funding = A.purseFunding(world, hero, FIRST);
  const first = await fundCoin(funding.address, funding.amount);
  let before = hero;
  const firstDeposit = depositing(hero, first);
  const input1 = Transaction.fromPSBT(base64.decode((await build(world, firstDeposit.legs, firstDeposit.spec)).arkTx)).getInput(1);
  assert.deepEqual(A.fundOutpoint(world, hero, first), { txid: input1.txid!.slice().reverse(), vout: BigInt(input1.index!) });
  hero = (await operate("deposit", firstDeposit)).hero;
  assert.equal(BigInt(hero.coin.value), BigInt(before.coin.value) + FIRST);
  assert.equal(hero.coin.script, before.coin.script);
  assert.deepEqual(hero.sheet, before.sheet);
  assert.deepEqual(hero.state, { ...before.state, seq: (before.state.seq as bigint) + 1n });

  const [signedFor, sentWith] = [await fundCoin(world.fund(ownerKey).address, TWIN), await fundCoin(world.fund(ownerKey).address, TWIN)];
  await expectRefused("a deposit signed for another Fund coin of the same amount", depositing(hero, sentWith, signedFor), "owner signed");

  const over = K.CARRIER + K.PURSE_CAP - BigInt(hero.coin.value) + 1n;
  assert.throws(() => A.purseFunding(world, hero, over), /within the purse cap/);
  const second = await fundCoin(world.fund(ownerKey).address, over);
  await expectRefused("deposit one sat over the cap", depositing(hero, second), "within the purse cap");

  const cancel = A.cancelFund(world, second, ownerKey, program, keySigner(owner));
  const cancelled = await spend(world, cancel.legs, cancel.spec);
  const back = await coin(url, cancelled.arkTxid, 0);
  record("cancel the Fund coin", { arkTxid: cancelled.arkTxid, fund: second, back });
  assert.equal(back.script, hex.encode(p2tr(program)));
  assert.equal(BigInt(back.value), over);
  assert.equal((await coinAt(url, second.txid, second.vout))?.isSpent, true);

  const payout = { amount: WITHDRAWN, toProgram: program, notAfter };
  const withdrawSig = sign(K.withdrawDigest({ ...target(hero), ...payout }));
  before = hero;
  const withdrawal = await operate("withdraw", A.withdraw(world, hero, { ...payout, sig: withdrawSig }));
  hero = withdrawal.hero;
  assert.equal(BigInt(hero.coin.value), BigInt(before.coin.value) - WITHDRAWN);
  assert.deepEqual(hero.state, { ...before.state, seq: (before.state.seq as bigint) + 1n });
  const received = await waitFor("the wallet lists the withdrawal",
    async () => (await wallet.getVtxos()).find((v) => v.txid === withdrawal.arkTxid && v.vout === 1), 30_000);
  record("wallet received", received);
  assert.equal(BigInt(received.value), WITHDRAWN);

  before = hero;
  const t = now();
  hero = (await operate("train", A.train(world, hero, { energy: ENERGY, t, notAfter, sig: sign(K.trainDigest({ ...target(hero), energy: ENERGY })) }))).hero;
  const stored = before.state.energyAt as bigint, earliest = t - K.ENERGY_CAP * K.ENERGY_RATE;
  assert.equal(hero.state.xp, (before.state.xp as bigint) + ENERGY * K.XP_PER_ENERGY);
  assert.equal(hero.state.energyAt, (stored > earliest ? stored : earliest) + ENERGY * K.ENERGY_RATE);
  assert.deepEqual(hero.state, { ...before.state, xp: hero.state.xp, energyAt: hero.state.energyAt, seq: (before.state.seq as bigint) + 1n });
  assert.equal(BigInt(hero.coin.value), BigInt(before.coin.value));

  before = hero;
  hero = (await operate("bump", A.bump(world, hero, { notAfter, sig: sign(K.bumpDigest(target(hero))) }))).hero;
  assert.equal(hero.state.epoch, (before.state.epoch as bigint) + 1n);
  assert.deepEqual(hero.state, { ...before.state, epoch: hero.state.epoch, seq: (before.state.seq as bigint) + 1n });

  await expectRefused("the spent withdrawal signature on the current coin", A.withdraw(world, hero, { ...payout, sig: withdrawSig }), "owner signed");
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
  record(name, { arkTxid, inputs: s.legs.map((l) => l.coin), value: hero.coin.value, state: hero.state, size: weighed(finalArkTx) });
  return { arkTxid, hero };
}

const expectRefused = (name: string, s: A.Spend, expect: string) => {
  const leg = s.legs[0]!;
  return refused(name, spend(world, s.legs, s.spec), { art: heroArt, c: leg.contract, fn: leg.fn }, expect,
    s.legs.map((l) => l.coin), (r) => record(name, r));
};
