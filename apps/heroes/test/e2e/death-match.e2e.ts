import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, test } from "node:test";
import { schnorr } from "@noble/curves/secp256k1.js";
import { hex } from "@scure/base";
import { ArkAddress } from "@arkade-os/sdk";
import { BEACON, fetchRound, timeOfRound } from "../../src/beacon.ts";
import { Mode } from "@arkade/packet-state";
import { orderEntry } from "../../src/world/orders.ts";
import { resolveDeathMatch } from "../../src/engine/death-match.ts";
import { rating } from "../../src/engine/duel.ts";
import { block, levelOf } from "../../src/engine/fight.ts";
import { LOCI, hidden } from "../../src/engine/genome.ts";
import * as A from "../../src/world/actions.ts";
import { p2tr } from "../../src/world/address.ts";
import { signCard, type Destination } from "../../src/world/card.ts";
import * as DM from "../../src/world/death-match.ts";
import * as D from "../../src/world/duel.ts";
import { createWorld } from "../../src/world/genesis.ts";
import * as K from "../../src/world/kernel.ts";
import { coin, coinAt, held, holders, laneCoin, readHero, type Hero } from "../../src/world/ledger.ts";
import { build, spend, type Sent } from "../../src/world/tx.ts";
import { openWorld, type World } from "../../src/world/world.ts";
import { keySigner, providers } from "../../tools/regtest.ts";
import { compile, refused, weighed, type Compiled } from "./lib/ark.ts";
import { evidenceDir, fundedWallet, runId, sleep, stack, waitFor, type FundedWallet } from "./lib/env.ts";

const RENEW_WINDOW = 43_200;
const FULL = { low: 0, high: 0xffff_ffff };
const STAKE = 500n;
const PURSE = 1_000n;
const SHORT = 30n;
const url = stack.arkdUrl;
const now = () => BigInt(Math.floor(Date.now() / 1000));
const evidence = new Map<string, unknown>();
const record = (name: string, value: unknown) => {
  evidence.set(name, value);
  writeFileSync(join(evidenceDir, `death-match-e2e-${runId}.json`), JSON.stringify(Object.fromEntries(evidence), (_k, v: unknown) =>
    typeof v === "bigint" ? v.toString() : v instanceof Uint8Array ? hex.encode(v) : v, 2));
};
const key = () => {
  const priv = schnorr.utils.randomSecretKey();
  return { priv, pub: schnorr.getPublicKey(priv) };
};
const bytes = (v: unknown) => v as Uint8Array;
const owners = [key(), key()] as const;
const ownerOf = (h: Hero) => owners.findIndex((o) => hex.encode(o.pub) === hex.encode(bytes(h.sheet.ownerKey)));
const signerOf = (h: Hero) => keySigner(owners[ownerOf(h)]!.priv);

let world: World;
let driver: World;
let dmArt: Compiled;
let wallets: readonly FundedWallet[];
let undriven: D.Pair | undefined;

after(() => {
  record("finishedAt", new Date().toISOString());
  setTimeout(() => process.exit(), 5_000);
});

test("two players stake a death match and a third party buries the loser", async () => {
  const deps = providers(stack);
  const publisher = await fundedWallet(30_000);
  const pub = schnorr.getPublicKey(publisher.privateKey);
  const manifest = await createWorld(deps, {
    operator: url, wallet: publisher, renewWindow: RENEW_WINDOW, publisher: { key: pub, sign: keySigner(publisher.privateKey) },
    lanes: [{ seqSupply: 10n, gen0: 10n, treasury: owners[0].pub, price: 10_000n }],
  });
  world = await openWorld(manifest, deps);
  driver = await openWorld(manifest, providers(stack));
  dmArt = compile("death_match", fileURLToPath(new URL("../../contracts/modules/", import.meta.url)));
  const info = await (await fetch(`${url}/v1/info`)).json() as { maxTxWeight?: string };
  record("operator", { maxTxWeight: info.maxTxWeight });
  record("scripts", Object.fromEntries(["forfeit", "reveal", "run", "bury", "renew", "pending"].map((fn) =>
    [fn, world.deathMatch.vtxoScript.functionByName(fn)?.arkadeScript?.length])));
  const pool = await DM.deathMatchCoins(world);
  record("pool", pool.map((c) => ({ txid: c.txid, vout: c.vout, value: c.value, expiresAt: c.expiresAt })));
  assert.equal(pool.length, D.POOL_COINS);
  assert.ok(pool.every((c) => BigInt(c.value) === D.POOL_SATS && c.assets.length === 0));

  wallets = [await fundedWallet(60_000), await fundedWallet(1_000)];
  const dests: Destination[] = [];
  for (const [i, o] of owners.entries()) {
    const program = ArkAddress.decode(await wallets[i]!.getAddress()).pkScript.slice(2);
    dests.push({ key: o.pub, program, card: await signCard(world.worldId, program, keySigner(o.priv)) });
  }
  const [a1, b1, a2, b2] = (await hatch(wallets[0]!, [dests[0]!, dests[1]!, dests[0]!, dests[1]!])) as [Hero, Hero, Hero, Hero];
  const [challenger, acceptor] = [await deposit(a1), await deposit(b1)];

  // Signed by hand: the client refuses a death match shorter than an hour, the kernel does not.
  const short = { module: world.deathMatch.pkScript.slice(2), stake: 0n, death: 1n, energy: 0n, length: SHORT, terms: D.duelTerms(FULL.low, FULL.high) };
  const nonce = (a2.state.sessionNonce as bigint) + 1n, expiry = now() + 600n;
  const digest = K.orderDigest({ ...short, worldId: world.worldId, serial: a2.serial, epoch: a2.state.epoch as bigint, nonce, expiry });
  const shortOrder: DM.DeathMatchOrder = { terms: short, nonce, expiry, digest, orderSig: await signerOf(a2)(digest) };
  await assert.rejects(DM.acceptDeathMatch(world, orderEntry(world, world.deathMatch.pkScript.slice(2))!, shortOrder, a2, b2, expiry, signerOf(b2)), /session length is outside the module's range/);
  undriven = await engaged(DM.engageDeathMatch(world, a2, b2, shortOrder, await acceptedByHand(shortOrder, a2, b2), now() - 2n));
  record("undriven", { deadline: undriven[0].state.sessionExpiry, serials: undriven.map((h) => h.serial) });
  const spare = D.usableDuelCoin(driver, await DM.deathMatchCoins(driver), undriven[0].state.sessionExpiry as bigint);
  assert.ok(spare);
  const [x, y] = undriven;
  await expectRefused("a burial before any fight", A.moduleStep(driver,
    { coin: spare, contract: driver.deathMatch, fn: "bury", args: [BigInt(x.slot), BigInt(y.slot)] },
    { outputs: [{ script: driver.deathMatch.pkScript, amount: BigInt(spare.value) }] },
    [{ hero: x, fn: "obeyDeath", amount: x.state.valueFloor as bigint }, { hero: y, fn: "obeyAbsorb", sheet: y.sheet, clear: true }]), "a fight under way");
  await expectRefused("a reveal of a match shorter than the minimum", DM.reveal(driver, spare, undriven, new Uint8Array(96), await D.rollsOf(driver, undriven)), "session long enough");

  const order = await DM.orderDeathMatch(world, orderEntry(world, world.deathMatch.pkScript.slice(2))!, challenger, { stake: STAKE, length: D.MIN_LENGTH, ...FULL, expiry: now() + 600n }, signerOf(challenger));
  const acceptance = await DM.acceptDeathMatch(world, orderEntry(world, world.deathMatch.pkScript.slice(2))!, order, challenger, acceptor, now() + 600n, signerOf(acceptor));
  const pair = await engaged(DM.engageDeathMatch(world, challenger, acceptor, order, acceptance, now() - 2n));
  assert.equal(D.challengerOf(pair), 0);
  assert.deepEqual(pair.map((h) => h.state.valueFloor), [challenger, acceptor].map((h) => BigInt(h.coin.value) - STAKE));
  const lead = D.usableDuelCoin(driver, await DM.deathMatchCoins(driver), pair[0].state.sessionExpiry as bigint);
  assert.ok(lead);

  let sig: Uint8Array = new Uint8Array();
  const fought = await DM.settleDeathMatch(driver, pair, { beacon: async (round) => (sig = await D.beaconAt(round)) });
  const weights = fought.steps.map((s, i) => weigh(`${s.fn} ${i}`, s));
  const want = resolveDeathMatch(
    { genome: bytes(pair[0].sheet.genome), xp: pair[0].state.xp as bigint, terms: D.duelTerms(FULL.low, FULL.high), sessionId: bytes(pair[0].state.sessionId) },
    { genome: bytes(pair[1].sheet.genome), xp: pair[1].state.xp as bigint }, sig);
  const runs = Math.ceil(want.fight.rounds / D.RUN_ROUNDS);
  record("fight", { rounds: want.fight.rounds, over: want.fight.over, winner: want.winner, dies: want.dies, steps: fought.steps.map((s) => s.fn) });
  assert.deepEqual(fought.steps.map((s) => s.fn), ["reveal", ...Array<string>(runs).fill("run"), "bury"]);
  assert.ok(fought.fn === "bury" && want.dies !== undefined && want.absorbed);

  const heroesAfter = async (s: Sent): Promise<D.Pair> => [await readHero(driver, await coin(url, s.arkTxid, 1)), await readHero(driver, await coin(url, s.arkTxid, 2))];
  const before = await heroesAfter(fought.steps.at(-2)!);
  assert.deepEqual(before.map((h) => h.serial), pair.map((h) => h.serial));
  const lost = before[want.dies]!, won = before[1 - want.dies]!;
  const changed = Array.from({ length: LOCI }, (_, i) => i).filter((i) => hidden(bytes(won.sheet.genome), i) !== hidden(want.absorbed, i));
  record("absorbed", { before: won.sheet.genome, after: want.absorbed, changed });
  const buried = fought.steps.at(-1)!;
  assert.equal((await coinAt(url, lost.coin.txid, lost.coin.vout))?.isSpent, true);
  assert.equal((await coinAt(url, lead.txid, lead.vout))?.isSpent, true, "the driver led with the coin usableDuelCoin picks");
  const heroCoins = await waitFor("the winner among the HERO holders", async () => {
    const found = await holders(url, world.assets.hero);
    return found.some((c) => c.txid === fought.winner.coin.txid && c.vout === fought.winner.coin.vout) && found;
  });
  record("hero holders", heroCoins.map((c) => ({ outpoint: `${c.txid}:${c.vout}`, held: held(c, world.assets.hero) })));
  assert.ok(!heroCoins.some((c) => held(c, world.assets.hero) === lost.serial), "no unspent coin holds the loser's HERO units");

  record("payout", fought.payout);
  assert.equal(fought.payout.script, hex.encode(p2tr(bytes(lost.sheet.ownerProgram))));
  assert.equal(BigInt(fought.payout.value), lost.state.valueFloor);
  assert.deepEqual(fought.payout.assets, []);
  const stake = await coin(url, buried.arkTxid, 3);
  record("stake", stake);
  assert.equal(stake.script, hex.encode(p2tr(bytes(won.sheet.ownerProgram))));
  assert.equal(BigInt(stake.value), STAKE);
  assert.deepEqual(stake.assets, []);
  for (const [h, c] of [[lost, fought.payout], [won, stake]] as const) {
    await waitFor(`output ${c.vout} in its owner's wallet`, async () => (await wallets[ownerOf(h)]!.getVtxos()).some((v) => v.txid === c.txid && v.vout === c.vout));
  }

  record("winner", fought.winner);
  assert.equal(fought.winner.serial, won.serial);
  assert.equal(fought.winner.state.mode, Mode.IDLE);
  assert.deepEqual(fought.winner.state, K.cleared(won.state));
  assert.deepEqual(fought.winner.sheet, { ...won.sheet, genome: want.absorbed });
  assert.equal(fought.winner.coin.value, won.coin.value);
  assert.equal(fought.pool.script, hex.encode(driver.deathMatch.pkScript));
  assert.equal(fought.pool.value, lead.value);

  // Built, never sent: the asset groups of six bag kinds per hero, priced on the measured step's signature gap.
  const revealedPair = await heroesAfter(fought.steps[0]!);
  const [entryRolls, revealRolls, beforeRolls] = [await D.rollsOf(driver, pair), await D.rollsOf(driver, revealedPair), await D.rollsOf(driver, before)];
  for (const amount of ["1000", (2n ** 64n - 1n).toString()]) {
    const bagged = (h: Hero, side: number): Hero => ({ ...h, coin: { ...h.coin, assets: [...h.coin.assets, ...Array.from({ length: DM.BAG_KINDS }, (_, k) =>
      ({ assetId: (0xb0 + 8 * side + k).toString(16).repeat(32) + "0000", amount }))] } });
    const bags = (p: D.Pair): D.Pair => [bagged(p[0], 0), bagged(p[1], 1)];
    for (const [name, s, i] of [
      ["reveal", DM.reveal(driver, fought.pool, bags(pair), sig, entryRolls), 0],
      ["run", DM.run(driver, fought.pool, bags(revealedPair), revealRolls), 1],
      ["bury", DM.bury(driver, fought.pool, bags(before), beforeRolls), weights.length - 1],
    ] as const) {
      const request = weighed((await build(driver, s.legs, s.spec)).arkTx);
      const measured = weights[i]!;
      record(`${name} with ${DM.BAG_KINDS} bag kinds per hero of ${amount} units, built only`,
        { request, estimate: request.weight + measured.final.weight - measured.request.weight });
    }
  }
});

test("a death match nobody drives is aborted after its deadline with both heroes intact", async () => {
  assert.ok(undriven, "the first test engaged it");
  const start = undriven;
  await sleep(Math.max(0, Number((start[0].state.sessionExpiry as bigint) + 2n - now())) * 1_000);
  const aborted: Hero[] = [];
  for (const h of start) {
    const s = A.abort(driver, h);
    assert.ok(s.legs.every((leg) => leg.signer === undefined));
    aborted.push(await readHero(driver, await coin(url, (await spend(driver, s.legs, s.spec)).arkTxid, 0)));
  }
  record("aborted", aborted);
  assert.deepEqual(aborted.map((h) => h.sheet), start.map((h) => h.sheet));
  assert.deepEqual(aborted.map((h) => h.state), start.map((h) => K.cleared(h.state)));
  assert.deepEqual(aborted.map((h) => h.coin.value), start.map((h) => h.coin.value));
  assert.deepEqual(aborted.map((h) => held(h.coin, world.assets.hero)), start.map((h) => h.serial));

  const [x, y] = aborted as [Hero, Hero];
  const r = rating(block(bytes(y.sheet.genome), levelOf(y.state.xp as bigint)));
  const order = await DM.orderDeathMatch(world, orderEntry(world, world.deathMatch.pkScript.slice(2))!, x, { stake: 0n, length: D.MIN_LENGTH, low: r + 1, high: r + 1, expiry: now() + 600n }, signerOf(x));
  await assert.rejects(DM.acceptDeathMatch(world, orderEntry(world, world.deathMatch.pkScript.slice(2))!, order, x, y, now() + 600n, signerOf(y)), /outside the challenger's band/);
  const pair = await engaged(DM.engageDeathMatch(world, x, y, order, await acceptedByHand(order, x, y), now() - 2n));
  const forfeited = await DM.settleDeathMatch(driver, pair);
  for (const s of forfeited.steps) weigh(s.fn, s);
  assert.ok(forfeited.fn === "forfeit");
  assert.deepEqual(forfeited.steps.map((s) => s.fn), ["forfeit"]);
  assert.deepEqual(forfeited.heroes.map((h) => h.sheet), pair.map((h) => h.sheet));
  assert.deepEqual(forfeited.heroes.map((h) => h.state), pair.map((h) => K.cleared(h.state)));
  assert.deepEqual(forfeited.heroes.map((h) => h.coin.value), pair.map((h) => h.coin.value));
});

async function engaged(s: A.Spend): Promise<D.Pair> {
  const { arkTxid } = await spend(world, s.legs, s.spec);
  const pair: D.Pair = [await readHero(driver, await coin(url, arkTxid, 0)), await readHero(driver, await coin(url, arkTxid, 1))];
  assert.ok(pair.every((h) => h.state.mode === Mode.SESSION && h.state.sessionFlags === 1n));
  assert.deepEqual(pair[0].state.sessionId, pair[1].state.sessionId);
  return pair;
}

async function acceptedByHand(order: DM.DeathMatchOrder, orderer: Hero, acceptor: Hero): Promise<D.DuelAcceptance> {
  const acceptance = { acceptTerms: new Uint8Array(32), acceptNotAfter: now() + 600n };
  return { ...acceptance, acceptSig: await signerOf(acceptor)(K.acceptDigest({
    ...acceptance, worldId: world.worldId, serial: acceptor.serial, seq: acceptor.state.seq as bigint, orderDigest: order.digest,
    ordererSheet: orderer.sheet, ordererState: orderer.state,
  })) };
}

async function deposit(h: Hero): Promise<Hero> {
  const f = A.purseFunding(world, h, PURSE);
  const fund = await coin(url, await wallets[0]!.send({ address: f.address, amount: Number(f.amount) }), 0);
  const notAfter = now() + 600n;
  const sig = await signerOf(h)(K.depositDigest({ worldId: world.worldId, serial: h.serial, seq: h.state.seq as bigint, notAfter, amount: PURSE, fund: A.fundOutpoint(world, h, fund) }));
  const d = A.deposit(world, h, { fund, notAfter, sig });
  return readHero(world, await coin(url, (await spend(world, d.legs, d.spec)).arkTxid, 0));
}

const expectRefused = (name: string, s: A.Spend, expect: string) =>
  refused(name, spend(driver, s.legs, s.spec), { art: dmArt, c: driver.deathMatch, fn: s.legs[0]!.fn }, expect,
    s.legs.map((l) => l.coin), (r) => record(name, r));

function weigh(name: string, s: Sent) {
  const w = { txid: s.arkTxid, request: weighed(s.request.arkTx), final: weighed(s.finalArkTx) };
  record(`${name} weight`, w);
  return w;
}

async function hatch(payer: FundedWallet, dests: readonly Destination[]): Promise<Hero[]> {
  let lane = await laneCoin(world, 0n);
  const eggs: { egg: Hero; round: number }[] = [];
  for (const owner of dests) {
    const f = A.offerFunding(world, owner, 0n);
    const offer = await coin(url, await payer.send({ address: f.address, amount: Number(f.amount) }), 0);
    const round = A.nextRound(Number(now()));
    const s = A.summon(world, { lane, offer, owner, round });
    const { arkTxid } = await spend(world, s.legs, s.spec);
    eggs.push({ egg: await readHero(world, await coin(url, arkTxid, 0)), round });
    lane = await coin(url, arkTxid, 1);
  }
  const heroes: Hero[] = [];
  for (const { egg, round } of eggs) {
    await sleep(Math.max(0, timeOfRound(round, BEACON) + 2 - Number(now())) * 1_000);
    const signature = hex.decode((await waitFor(`drand round ${round}`, () => fetchRound(round).catch(() => undefined), 60_000)).signature);
    const h = A.hatch(world, egg, signature);
    heroes.push(await readHero(world, await coin(url, (await spend(world, h.legs, h.spec)).arkTxid, 0)));
  }
  return heroes;
}
