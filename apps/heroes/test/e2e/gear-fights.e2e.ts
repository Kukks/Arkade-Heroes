import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, test } from "node:test";
import { schnorr } from "@noble/curves/secp256k1.js";
import { hex } from "@scure/base";
import { BEACON, fetchRound, timeOfRound } from "../../src/beacon.ts";
import { Mode } from "@arkade/packet-state";
import { orderEntry } from "../../src/world/orders.ts";
import { duelRound, rating } from "../../src/engine/duel.ts";
import { block, encodeBlock, equip, levelOf } from "../../src/engine/fight.ts";
import * as A from "../../src/world/actions.ts";
import { signCard, type Destination } from "../../src/world/card.ts";
import * as DM from "../../src/world/death-match.ts";
import * as D from "../../src/world/duel.ts";
import { kindId } from "../../src/world/forge.ts";
import { createWorld } from "../../src/world/genesis.ts";
import * as K from "../../src/world/kernel.ts";
import { coinAt, coinsAt, held, laneCoin, readHero, type Coin, type Hero } from "../../src/world/ledger.ts";
import { build, spend, type Sent } from "../../src/world/tx.ts";
import { assetArg, openWorld, type World } from "../../src/world/world.ts";
import { keySigner, providers } from "../../tools/regtest.ts";
import { compile, refused, weighed } from "./lib/ark.ts";
import { evidenceDir, fundedWallet, runId, sleep, stack, type FundedWallet } from "./lib/env.ts";

const RENEW_WINDOW = 43_200;
const FULL = { low: 0, high: 0xffff_ffff };
const BLADE = 1, BOOTS = 3, CHARM = 4;
const MAX_UNITS = (2n ** 64n - 1n).toString();
const url = stack.arkdUrl;
const now = () => BigInt(Math.floor(Date.now() / 1000));
const evidence = new Map<string, unknown>();
const record = (name: string, value: unknown) => {
  evidence.set(name, value);
  writeFileSync(join(evidenceDir, `gear-fights-e2e-${runId}.json`), JSON.stringify(Object.fromEntries(evidence), (_k, v: unknown) =>
    typeof v === "bigint" ? v.toString() : v instanceof Uint8Array ? hex.encode(v) : v, 2));
};
const key = () => {
  const priv = schnorr.utils.randomSecretKey();
  return { priv, pub: schnorr.getPublicKey(priv) };
};
const bytes = (v: unknown) => v as Uint8Array;
const owners = [key(), key()] as const;
const signerOf = (h: Hero) => keySigner(owners.find((o) => hex.encode(o.pub) === hex.encode(bytes(h.sheet.ownerKey)))!.priv);
const blockOf = (h: Hero) => block(bytes(h.sheet.genome), levelOf(h.state.xp as bigint));
const equipped = (h: Hero, kind: number) => hex.encode(encodeBlock(equip(blockOf(h), kind)));

let world: World;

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
  await sleep(Math.max(0, timeOfRound(round, BEACON) + 2 - Number(now())) * 1_000);
  return hex.decode((await until(`drand round ${round}`, () => fetchRound(round).catch(() => undefined))).signature);
}

interface Stage {
  readonly heroes: D.Pair;
  readonly rolls: [Uint8Array, Uint8Array];
  readonly pool: Coin;
}

/** Reveals at the beacon, then runs, and for a death match buries, until the session ends; each stage is what a step started from. */
async function drive(deathMatch: boolean, pair: D.Pair) {
  let pool = D.usableDuelCoin(world, deathMatch ? await DM.deathMatchCoins(world) : await D.duelCoins(world), pair[0].state.sessionExpiry as bigint);
  assert.ok(pool, "a pool coin outlives the session by the renewal window");
  const sig = await beacon(duelRound(pair[0].state.sessionStart as bigint));
  const stages: Stage[] = [];
  const steps: { fn: string; sent: Sent }[] = [];
  let heroes = pair;
  for (;;) {
    const rolls = await D.rollsOf(world, heroes);
    stages.push({ heroes, rolls, pool });
    const fn = deathMatch ? DM.nextStep(heroes, rolls, D.wielded(world, heroes, rolls)).fn : rolls[0][8] === 0 ? "reveal" : "run";
    const s = fn === "reveal" ? (deathMatch ? DM.reveal : D.reveal)(world, pool, heroes, sig, rolls)
      : fn === "run" ? (deathMatch ? DM.run(world, pool, heroes, rolls) : D.run(world, pool, heroes, rolls, world.manifest.duel.roundCap))
      : fn === "bury" ? DM.bury(world, pool, heroes, rolls) : assert.fail(`the records call for ${fn}`);
    const sent = await spend(world, s.legs, s.spec);
    steps.push({ fn, sent });
    pool = await listed(sent.arkTxid, 0);
    if (fn === "bury") return { sig, stages, steps };
    heroes = [await readHero(world, await listed(sent.arkTxid, 1)), await readHero(world, await listed(sent.arkTxid, 2))];
    if (heroes[0].state.mode !== Mode.SESSION) return { sig, stages, steps, heroes };
  }
}

test("held items change duels and death matches through the operator, and an item a hero does not hold changes nothing", async () => {
  const deps = providers(stack);
  const publisher = await fundedWallet(40_000);
  const pub = schnorr.getPublicKey(publisher.privateKey);
  const manifest = await createWorld(deps, {
    operator: url, wallet: publisher, renewWindow: RENEW_WINDOW, publisher: { key: pub, sign: keySigner(publisher.privateKey) },
    lanes: [{ seqSupply: 10n, gen0: 10n, treasury: owners[0].pub, price: 10_000n }], gear: {},
  });
  world = await openWorld(manifest, deps);
  const gear = manifest.gear!;
  const duelArt = compile("duel", fileURLToPath(new URL("../../contracts/modules/", import.meta.url)));
  const maxTxWeight = Number((await world.operator.getInfo()).maxTxWeight);
  const scripts = (c: typeof world.duel, fns: readonly string[]) => Object.fromEntries(fns.map((fn) => [fn, c.vtxoScript.functionByName(fn)?.arkadeScript?.length]));
  record("world", {
    genesis: manifest.genesis, gear: gear.txid, maxTxWeight,
    duel: scripts(world.duel, ["concede", "forfeit", "reveal", "run"]), deathMatch: scripts(world.deathMatch, ["forfeit", "reveal", "run", "bury"]),
  });

  const payer = await fundedWallet(40_000);
  const dests: Destination[] = [];
  for (const o of owners) dests.push({ key: o.pub, program: o.pub, card: await signCard(world.worldId, o.pub, keySigner(o.priv)) });
  const [b1, b2] = (await hatch(payer, dests)) as [Hero, Hero];

  // The publisher funded the genesis, which left it one unit of each kind.
  const stashed = async (hero: Hero, kind: number): Promise<Hero> => {
    const id = kindId(gear, kind);
    const toBag = A.stashFunding(world, hero, id, 1n);
    const fundTxid = await publisher.send({ address: toBag.address, amount: Number(toBag.amount), assets: toBag.assets });
    const fundScript = hex.encode(world.fund(bytes(hero.sheet.ownerKey)).pkScript);
    const fund = await until("the Fund coin", async () => (await coinsAt(url, [fundScript], true)).find((c) => c.txid === fundTxid));
    const notAfter = now() + 3_600n;
    const sig = await signerOf(hero)(K.stashDigest({
      worldId: world.worldId, serial: hero.serial, seq: hero.state.seq as bigint, notAfter, asset: assetArg(id), amount: 1n, fund: A.fundOutpoint(world, hero, fund),
    }));
    const s = A.stash(world, hero, { fund, notAfter, sig });
    const after = await readHero(world, await listed((await spend(world, s.legs, s.spec)).arkTxid, 0));
    assert.equal(held(after.coin, id), 1n);
    return after;
  };
  let [h1, h2] = [await stashed(b1, BOOTS), await stashed(b2, CHARM)];
  const kindOf = (h: Hero) => (h.serial === h1.serial ? BOOTS : CHARM);
  record("heroes", [h1, h2].map((h) => ({ serial: h.serial, item: kindOf(h), assets: h.coin.assets, bare: equipped(h, 0), equipped: equipped(h, kindOf(h)) })));
  for (const h of [h1, h2]) assert.notEqual(equipped(h, kindOf(h)), equipped(h, 0), `hero ${h.serial}: its item changes its block`);

  const engaged = async (s: A.Spend): Promise<D.Pair> => {
    const { arkTxid } = await spend(world, s.legs, s.spec);
    const pair = [await readHero(world, await listed(arkTxid, 0)), await readHero(world, await listed(arkTxid, 1))] as const;
    assert.ok(pair.every((h) => h.state.mode === Mode.SESSION));
    return pair;
  };
  const acceptedByHand = async (orderDigest: Uint8Array, orderer: Hero, acceptor: Hero, item: number): Promise<D.DuelAcceptance> => {
    const acceptTerms = new Uint8Array(32);
    acceptTerms[0] = item;
    const acceptance = { acceptTerms, acceptNotAfter: now() + 600n };
    return { ...acceptance, acceptSig: await signerOf(acceptor)(K.acceptDigest({
      ...acceptance, worldId: world.worldId, serial: acceptor.serial, seq: acceptor.state.seq as bigint, orderDigest, ordererSheet: orderer.sheet, ordererState: orderer.state,
    })) };
  };
  const stageOne = (name: string, pair: D.Pair, rolls: readonly [Uint8Array, Uint8Array], kinds: readonly [number, number]) => {
    const written = rolls.map((r) => hex.encode(r.subarray(10, 35)));
    record(`${name}: stage-one blocks`, { written, kinds, bare: pair.map((h) => equipped(h, 0)) });
    assert.deepEqual(written, pair.map((h, i) => equipped(h, kinds[i]!)));
  };

  const order = await D.orderDuel(world, orderEntry(world, world.duel.pkScript.slice(2))!, h1, { stake: 0n, length: D.MIN_LENGTH, ...FULL, expiry: now() + 600n, item: BOOTS }, signerOf(h1));
  let pair = await engaged(D.engageDuel(world, h1, h2, order, await D.acceptDuel(world, orderEntry(world, world.duel.pkScript.slice(2))!, order, h1, h2, now() + 600n, signerOf(h2), undefined, CHARM), now() - 1n));
  const duel = await drive(false, pair);
  const geared: [number, number] = [BOOTS, CHARM];
  assert.deepEqual(D.wielded(world, pair, duel.stages[0]!.rolls), geared);
  stageOne("duel", pair, duel.stages[1]!.rolls, geared);
  record("duel steps", duel.steps.map((s) => [s.fn, s.sent.arkTxid]));
  [h1, h2] = duel.heroes!;

  // Each hero declares an item it does not hold: the acceptor the kind the challenger holds, which the builder refuses to sign.
  const plain = await D.orderDuel(world, orderEntry(world, world.duel.pkScript.slice(2))!, h1, { stake: 0n, length: D.MIN_LENGTH, ...FULL, expiry: now() + 600n }, signerOf(h1));
  await assert.rejects(D.acceptDuel(world, orderEntry(world, world.duel.pkScript.slice(2))!, plain, h1, h2, now() + 600n, signerOf(h2), undefined, BOOTS), new RegExp(`hero ${h2.serial} holds no item of kind ${BOOTS}`));
  await assert.rejects(D.orderDuel(world, orderEntry(world, world.duel.pkScript.slice(2))!, h1, { stake: 0n, length: D.MIN_LENGTH, ...FULL, expiry: now() + 600n, item: BLADE }, signerOf(h1)), /holds no item of kind 1/);
  pair = await engaged(D.engageDuel(world, h1, h2, plain, await acceptedByHand(plain.digest, h1, h2, BOOTS), now() - 1n));
  const entry = await D.rollsOf(world, pair);
  assert.deepEqual(D.wielded(world, pair, entry), [0, 0]);
  const pool = D.usableDuelCoin(world, await D.duelCoins(world), pair[0].state.sessionExpiry as bigint);
  assert.ok(pool);
  const sig = await beacon(duelRound(pair[0].state.sessionStart as bigint));
  const forged = A.moduleStep(world, { coin: pool, contract: world.duel, fn: "reveal", args: [BigInt(pair[0].slot), BigInt(pair[1].slot), sig] },
    { outputs: [{ script: world.duel.pkScript, amount: BigInt(pool.value) }] }, pair.map((hero) => ({ hero })), D.revealed(pair, sig, [0, BOOTS]));
  await refused("a reveal that equips the acceptor with the challenger's item", spend(world, forged.legs, forged.spec),
    { art: duelArt, c: world.duel, fn: "reveal" }, "stage-one records", [pool, ...pair.map((h) => h.coin)], (r) => record("a reveal equipping an item not held", r));
  const unheld = await drive(false, pair);
  stageOne("an item declared and not held", pair, unheld.stages[1]!.rolls, [0, 0]);
  [h1, h2] = unheld.heroes!;

  // The acceptor's item lifts its rating out of a band its bare rating fills, so the session can only forfeit.
  const r = rating(blockOf(h2));
  const narrow = await D.orderDuel(world, orderEntry(world, world.duel.pkScript.slice(2))!, h1, { stake: 0n, length: D.MIN_LENGTH, low: r, high: r, expiry: now() + 600n }, signerOf(h1));
  await assert.rejects(D.acceptDuel(world, orderEntry(world, world.duel.pkScript.slice(2))!, narrow, h1, h2, now() + 600n, signerOf(h2), undefined, CHARM), /outside the challenger's band/);
  pair = await engaged(D.engageDuel(world, h1, h2, narrow, await acceptedByHand(narrow.digest, h1, h2, CHARM), now() - 1n));
  const narrowRolls = await D.rollsOf(world, pair);
  const c = D.challengerOf(pair);
  assert.ok(D.inBand(narrowRolls[c].subarray(10, 42), pair[1 - c]!) && !D.inBand(narrowRolls[c].subarray(10, 42), pair[1 - c]!, D.wielded(world, pair, narrowRolls)[1 - c]));
  const forfeitPool = D.usableDuelCoin(world, await D.duelCoins(world), pair[0].state.sessionExpiry as bigint);
  assert.ok(forfeitPool);
  const f = D.forfeit(world, forfeitPool, pair);
  const forfeited = await spend(world, f.legs, f.spec);
  record("a geared acceptor outside the band forfeits", { arkTxid: forfeited.arkTxid, rating: r, equipped: rating(equip(blockOf(h2), CHARM)) });
  [h1, h2] = [await readHero(world, await listed(forfeited.arkTxid, 1)), await readHero(world, await listed(forfeited.arkTxid, 2))];
  assert.ok([h1, h2].every((h) => h.state.mode === Mode.IDLE));

  const dmOrder = await DM.orderDeathMatch(world, orderEntry(world, world.deathMatch.pkScript.slice(2))!, h1, { stake: 0n, length: D.MIN_LENGTH, ...FULL, expiry: now() + 600n, item: BOOTS }, signerOf(h1));
  const dmPair = await engaged(DM.engageDeathMatch(world, h1, h2, dmOrder, await DM.acceptDeathMatch(world, orderEntry(world, world.deathMatch.pkScript.slice(2))!, dmOrder, h1, h2, now() + 600n, signerOf(h2), undefined, CHARM), now() - 2n));
  const match = await drive(true, dmPair);
  assert.deepEqual(D.wielded(world, dmPair, match.stages[0]!.rolls), geared);
  stageOne("death match", dmPair, match.stages[1]!.rolls, geared);
  record("death match steps", match.steps.map((s) => [s.fn, s.sent.arkTxid]));
  assert.equal(match.steps.at(-1)!.fn, "bury");

  // Built, never sent: six bag kinds of the most units on each hero, its declared item among them, priced on a measured step's signature gap.
  const live = duel.steps[0]!.sent;
  const gap = weighed(live.finalArkTx).weight - weighed(live.request.arkTx).weight;
  const bagged = (h: Hero, side: number): Hero => ({ ...h, coin: { ...h.coin, assets: [
    ...h.coin.assets.filter((a) => a.assetId === world.assets.hero), { assetId: kindId(gear, kindOf(h)), amount: MAX_UNITS },
    ...Array.from({ length: DM.BAG_KINDS - 1 }, (_, k) => ({ assetId: (0xb0 + 8 * side + k).toString(16).repeat(32) + "0000", amount: MAX_UNITS })),
  ] } });
  const bags = (p: D.Pair): D.Pair => [bagged(p[0], 0), bagged(p[1], 1)];
  // A continuing run, from stage-one records whose hit points are raised so four rounds cannot decide the fight.
  const lasting = (rolls: readonly [Uint8Array, Uint8Array]) => rolls.map((x) => Uint8Array.from(x, (b, i) => (i === 35 || i === 36 ? 0xff : b))) as [Uint8Array, Uint8Array];
  const [d0, d1] = [duel.stages[0]!, duel.stages[1]!];
  const dLast = duel.stages.at(-1)!;
  const [m0, m1, mLast] = [match.stages[0]!, match.stages[1]!, match.stages.at(-1)!];
  assert.equal(D.ran(d1.heroes, lasting(d1.rolls), world.manifest.duel.roundCap).over, false);
  assert.equal(D.ran(dLast.heroes, dLast.rolls, world.manifest.duel.roundCap).over, true);
  const concession = await signerOf(d0.heroes[1])(D.concessionDigest({
    worldId: world.worldId, program: world.duel.pkScript.slice(2), sessionId: bytes(d0.heroes[0].state.sessionId), serial: d0.heroes[1].serial,
  }));
  const weights: Record<string, unknown> = {};
  for (const [name, s] of [
    ["duel concede", D.concede(world, d0.pool, bags(d0.heroes), 2, concession)],
    ["duel forfeit", D.forfeit(world, d0.pool, bags(d0.heroes))],
    ["duel reveal", D.reveal(world, d0.pool, bags(d0.heroes), duel.sig, d0.rolls)],
    ["duel continuing run", D.run(world, d1.pool, bags(d1.heroes), lasting(d1.rolls), world.manifest.duel.roundCap)],
    ["duel settling run", D.run(world, dLast.pool, bags(dLast.heroes), dLast.rolls, world.manifest.duel.roundCap)],
    ["death match forfeit", DM.forfeit(world, m0.pool, bags(m0.heroes))],
    ["death match reveal", DM.reveal(world, m0.pool, bags(m0.heroes), match.sig, m0.rolls)],
    ["death match run", DM.run(world, m1.pool, bags(m1.heroes), lasting(m1.rolls))],
    ["death match bury", DM.bury(world, mLast.pool, bags(mLast.heroes), mLast.rolls)],
  ] as const) {
    const request = weighed((await build(world, s.legs, s.spec)).arkTx);
    const estimate = request.weight + gap;
    weights[name] = { request, estimate, maxTxWeight, headroom: maxTxWeight - estimate };
    record("bagged weights, both items declared", weights);
    assert.ok(estimate <= maxTxWeight, `${name}: ${estimate} over ${maxTxWeight}`);
  }
});

async function hatch(payer: FundedWallet, dests: readonly Destination[]): Promise<Hero[]> {
  let lane = await laneCoin(world, 0n);
  const eggs: [Hero, number][] = [];
  for (const owner of dests) {
    const f = A.offerFunding(world, owner, 0n);
    const offer = await listed(await payer.send({ address: f.address, amount: Number(f.amount) }), 0);
    const round = A.nextRound(Number(now()));
    const s = A.summon(world, { lane, offer, owner, round });
    const { arkTxid } = await spend(world, s.legs, s.spec);
    eggs.push([await readHero(world, await listed(arkTxid, 0)), round]);
    lane = await listed(arkTxid, 1);
  }
  const heroes: Hero[] = [];
  for (const [egg, round] of eggs) {
    const h = A.hatch(world, egg, await beacon(round));
    heroes.push(await readHero(world, await listed((await spend(world, h.legs, h.spec)).arkTxid, 0)));
  }
  return heroes;
}
