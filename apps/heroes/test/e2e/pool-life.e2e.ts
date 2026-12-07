// A duel and a death match led by a pool coin older than their heroes, so the life the steps carry is that coin's own expiry.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { schnorr } from "@noble/curves/secp256k1.js";
import { hex } from "@scure/base";
import { ArkAddress } from "@arkade-os/sdk";
import { BEACON, fetchRound, timeOfRound } from "../../src/beacon.ts";
import { Mode } from "@arkade/packet-state";
import * as A from "../../src/world/actions.ts";
import { signCard, type Destination } from "../../src/world/card.ts";
import { orderEntry } from "../../src/world/orders.ts";
import * as DM from "../../src/world/death-match.ts";
import * as D from "../../src/world/duel.ts";
import { createWorld } from "../../src/world/genesis.ts";
import { MAX_SESSION } from "../../src/world/kernel.ts";
import { coin, laneCoin, packetsOf, readHero, type Coin, type Hero } from "../../src/world/ledger.ts";
import { spend } from "../../src/world/tx.ts";
import { openWorld, type World } from "../../src/world/world.ts";
import { keySigner, providers } from "../../tools/regtest.ts";
import { evidenceDir, fundedWallet, runId, sleep, stack, waitFor, type FundedWallet } from "./lib/env.ts";

const RENEW_WINDOW = 43_200;
const AGE = 600;
const SLACK = 300n;
const FULL = { low: 0, high: 0xffff_ffff };
const url = stack.arkdUrl;
const now = () => BigInt(Math.floor(Date.now() / 1000));
const evidence = new Map<string, unknown>();
const record = (name: string, value: unknown) => {
  evidence.set(name, value);
  writeFileSync(join(evidenceDir, `pool-life-e2e-${runId}.json`), JSON.stringify(Object.fromEntries(evidence), (_k, v: unknown) =>
    typeof v === "bigint" ? v.toString() : v instanceof Uint8Array ? hex.encode(v) : v, 2));
};
const key = () => {
  const priv = schnorr.utils.randomSecretKey();
  return { priv, pub: schnorr.getPublicKey(priv) };
};
const owners = [key(), key()] as const;
const signerOf = (h: Hero) => keySigner(owners.find((o) => hex.encode(o.pub) === hex.encode(h.sheet.ownerKey as Uint8Array))!.priv);
const expiry = (c: Coin) => BigInt(c.expiresAt!);
const u32 = (p: Uint8Array | undefined) => (p?.length === 4 ? BigInt(new DataView(p.buffer, p.byteOffset, 4).getUint32(0, true)) : undefined);
const beacon = (round: number) => waitFor(`drand round ${round}`, async () =>
  Date.now() / 1000 > timeOfRound(round, BEACON) && fetchRound(round).then((r) => hex.decode(r.signature), () => undefined), Infinity);

let world: World;
let heroes: Hero[];
let old: { duel: Coin; deathMatch: Coin };

after(() => {
  record("finishedAt", new Date().toISOString());
  setTimeout(() => process.exit(), 5_000);
});

test("setup: a wallet older than the world pays a pool coin to each module, and four heroes hatch from the world's lane", async () => {
  const elder = await fundedWallet(2_000);
  await sleep(AGE * 1_000);
  const publisher = await fundedWallet(30_000);
  const deps = providers(stack);
  world = await openWorld(await createWorld(deps, {
    operator: url, wallet: publisher, renewWindow: RENEW_WINDOW, publisher: { key: schnorr.getPublicKey(publisher.privateKey), sign: keySigner(publisher.privateKey) },
    lanes: [{ seqSupply: 10n, gen0: 10n, treasury: owners[0].pub, price: 10_000n }],
  }), deps);
  const txid = await elder.send({ address: world.duel.address, amount: Number(D.POOL_SATS) }, { address: world.deathMatch.address, amount: Number(D.POOL_SATS) });
  old = { duel: await coin(url, txid, 0), deathMatch: await coin(url, txid, 1) };
  const payer = await fundedWallet(60_000);
  const program = ArkAddress.decode(await payer.getAddress()).pkScript.slice(2);
  const dests: Destination[] = [];
  for (const o of owners) dests.push({ key: o.pub, program, card: await signCard(world.worldId, program, keySigner(o.priv)) });
  heroes = await hatch(payer, [dests[0]!, dests[1]!, dests[0]!, dests[1]!]);
  record("setup", { pool: { duel: old.duel.expiresAt, deathMatch: old.deathMatch.expiresAt }, heroes: heroes.map((h) => h.coin.expiresAt) });
  for (const c of [old.duel, old.deathMatch]) assert.ok(heroes.every((h) => expiry(c) < expiry(h.coin)), "the pool coin expires before the heroes");
});

test("a duel led by the older pool coin: its reveal and continuing runs carry that coin's expiry, which every step keeps", async () => {
  const [a, b] = [heroes[0]!, heroes[1]!];
  const t = now();
  const order = await D.orderDuel(world, orderEntry(world, world.duel.pkScript.slice(2))!, a, { stake: 0n, length: lengthFor([a, b], t), ...FULL, expiry: t + SLACK }, signerOf(a));
  const pair = await engaged(D.engageDuel(world, a, b, order, await D.acceptDuel(world, orderEntry(world, world.duel.pkScript.slice(2))!, order, a, b, t + SLACK, signerOf(b)), now() - 1n));
  lives("duel life", pair, old.duel);
  const settled = await D.settleDuel(world, pair, world.manifest.duel.roundCap, { pool: old.duel, beacon });
  await carried("duel steps", settled.steps, old.duel);
  assert.ok(settled.heroes.every((h) => h.state.mode === Mode.IDLE && h.coin.expiresAt === old.duel.expiresAt));
});

test("a death match led by the older pool coin: its reveal and runs carry that coin's expiry, and the burial leads with what they leave", async () => {
  const [a, b] = [heroes[2]!, heroes[3]!];
  const t = now();
  const order = await DM.orderDeathMatch(world, orderEntry(world, world.deathMatch.pkScript.slice(2))!, a, { stake: 0n, length: lengthFor([a, b], t), ...FULL, expiry: t + SLACK }, signerOf(a));
  const pair = await engaged(DM.engageDeathMatch(world, a, b, order, await DM.acceptDeathMatch(world, orderEntry(world, world.deathMatch.pkScript.slice(2))!, order, a, b, t + SLACK, signerOf(b)), now() - 1n));
  lives("death match life", pair, old.deathMatch);
  const settled = await DM.settleDeathMatch(world, pair, { pool: old.deathMatch, beacon });
  assert.equal(settled.fn, "bury");
  await carried("death match steps", settled.steps, old.deathMatch);
  assert.equal(settled.fn === "bury" && settled.winner.coin.expiresAt, old.deathMatch.expiresAt);
});

/** A length whose deadline plus MAX_SESSION and the renewal window falls SLACK short of the heroes' expiry when ordered at `t`. */
function lengthFor(pair: readonly Hero[], t: bigint): number {
  const life = pair.map((h) => expiry(h.coin)).reduce((x, y) => (y < x ? y : x));
  return Number(life - t - MAX_SESSION - BigInt(RENEW_WINDOW) - SLACK);
}

function lives(name: string, pair: D.Pair, pool: Coin) {
  const deadline = pair[0].state.sessionExpiry as bigint, w = BigInt(RENEW_WINDOW);
  record(name, { deadline, pool: pool.expiresAt, life: D.lifeOf(world, pair) });
  assert.ok(deadline + w <= expiry(pool), "the pool coin outlives the deadline by the renewal window");
  assert.ok(expiry(pool) < D.lifeOf(world, pair), "the pool coin ends before the heroes' life");
}

async function carried(name: string, steps: readonly D.Step[], pool: Coin) {
  const rows = await Promise.all(steps.map(async (s) =>
    ({ fn: s.fn, txid: s.arkTxid, bound: u32((await packetsOf(url, s.arkTxid))[D.BOUND]), pool: (await coin(url, s.arkTxid, 0)).expiresAt })));
  record(name, rows);
  assert.equal(rows[0]?.fn, "reveal");
  for (const [i, r] of rows.entries()) {
    assert.equal(r.pool, pool.expiresAt, `${r.fn}: the pool coin keeps its expiry`);
    assert.equal(r.bound, i < rows.length - 1 ? expiry(pool) : undefined, `${r.fn}: packet ${D.BOUND}`);
  }
}

async function engaged(s: A.Spend): Promise<D.Pair> {
  const { arkTxid } = await spend(world, s.legs, s.spec);
  const pair: D.Pair = [await readHero(world, await coin(url, arkTxid, 0)), await readHero(world, await coin(url, arkTxid, 1))];
  assert.ok(pair.every((h) => h.state.mode === Mode.SESSION));
  return pair;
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
  const hatched: Hero[] = [];
  for (const { egg, round } of eggs) {
    const h = A.hatch(world, egg, await beacon(round));
    hatched.push(await readHero(world, await coin(url, (await spend(world, h.legs, h.spec)).arkTxid, 0)));
  }
  return hatched;
}
