import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, test } from "node:test";
import { schnorr } from "@noble/curves/secp256k1.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { hex } from "@scure/base";
import { BEACON, fetchRound, timeOfRound } from "../../src/beacon.ts";
import { Mode } from "@arkade/packet-state";
import { orderEntry } from "../../src/world/orders.ts";
import { rating, resolveDuel } from "../../src/engine/duel.ts";
import { block, fight, levelOf } from "../../src/engine/fight.ts";
import * as A from "../../src/world/actions.ts";
import { p2tr } from "../../src/world/address.ts";
import { signCard, type Destination } from "../../src/world/card.ts";
import * as D from "../../src/world/duel.ts";
import { createWorld } from "../../src/world/genesis.ts";
import * as K from "../../src/world/kernel.ts";
import { coin, laneCoin, readHero, type Hero } from "../../src/world/ledger.ts";
import { spend, type Sent } from "../../src/world/tx.ts";
import { openWorld, type World } from "../../src/world/world.ts";
import { keySigner, providers } from "../../tools/regtest.ts";
import { compile, refused, weighed } from "./lib/ark.ts";
import { evidenceDir, fundedWallet, runId, sleep, stack, waitFor, type FundedWallet } from "./lib/env.ts";

const RENEW_WINDOW = 43_200;
const FULL = { low: 0, high: 0xffff_ffff };
const STAKE = 1_000n;
const PURSE = 10_000n;
const FIGHTS = 4;
const url = stack.arkdUrl;
const now = () => BigInt(Math.floor(Date.now() / 1000));
const evidence = new Map<string, unknown>();
const record = (name: string, value: unknown) => {
  evidence.set(name, value);
  writeFileSync(join(evidenceDir, `duel-stake-e2e-${runId}.json`), JSON.stringify(Object.fromEntries(evidence), (_k, v: unknown) =>
    typeof v === "bigint" ? v.toString() : v instanceof Uint8Array ? hex.encode(v) : v, 2));
};
const key = () => {
  const priv = schnorr.utils.randomSecretKey();
  return { priv, pub: schnorr.getPublicKey(priv) };
};
const bytes = (v: unknown) => v as Uint8Array;

let world: World;

after(() => {
  record("finishedAt", new Date().toISOString());
  setTimeout(() => process.exit(), 5_000);
});

test("staked duels through the operator: concession, fight, forfeit, refusals, weights and a stake below the dust limit", async () => {
  const deps = providers(stack);
  const publisher = await fundedWallet(30_000);
  const pub = schnorr.getPublicKey(publisher.privateKey);
  const owners = [key(), key()];
  const settler = key();
  const manifest = await createWorld(deps, {
    operator: url, wallet: publisher, renewWindow: RENEW_WINDOW, publisher: { key: pub, sign: keySigner(publisher.privateKey) },
    lanes: [{ seqSupply: 10n, gen0: 10n, treasury: owners[0]!.pub, price: 10_000n }],
  });
  world = await openWorld(manifest, deps);
  const duelArt = compile("duel", fileURLToPath(new URL("../../contracts/modules/", import.meta.url)));
  const info = await (await fetch(`${url}/v1/info`)).json() as Record<string, unknown>;
  const maxTxWeight = Number(info.maxTxWeight);
  record("operator", info);

  const payer = await fundedWallet(100_000);
  const dests: Destination[] = [];
  for (const o of owners) dests.push({ key: o.pub, program: o.pub, card: await signCard(world.worldId, o.pub, keySigner(o.priv)) });
  const ownerOf = (h: Hero) => hex.encode(bytes(h.sheet.ownerKey));
  const signerOf = (h: Hero) => keySigner(owners.find((o) => hex.encode(o.pub) === ownerOf(h))!.priv);
  const blockOf = (h: Hero) => block(bytes(h.sheet.genome), levelOf(h.state.xp as bigint));
  const funded = async (h: Hero): Promise<Hero> => {
    const f = A.purseFunding(world, h, PURSE);
    const fund = await coin(url, await payer.send({ address: f.address, amount: Number(f.amount) }), 0);
    assert.equal(fund.script, hex.encode(world.fund(bytes(h.sheet.ownerKey)).pkScript));
    const notAfter = now() + 600n;
    const sig = await signerOf(h)(K.depositDigest({ worldId: world.worldId, serial: h.serial, seq: h.state.seq as bigint, notAfter, amount: PURSE, fund: A.fundOutpoint(world, h, fund) }));
    const s = A.deposit(world, h, { fund, notAfter, sig });
    const deposited = await readHero(world, await coin(url, (await spend(world, s.legs, s.spec)).arkTxid, 0));
    assert.equal(BigInt(deposited.coin.value), BigInt(h.coin.value) + PURSE);
    return deposited;
  };
  // How long a fight lasts depends mostly on the pair: duel with the cross-owner pair that most often needs a continuing run.
  const hatched = await hatch(payer, [...dests, ...dests, ...dests]);
  const seeds = Array.from({ length: 200 }, (_, i) => sha256(Uint8Array.of(i)));
  const scored = hatched.flatMap((c) => hatched.filter((a) => ownerOf(a) !== ownerOf(c)).map((a) => ({
    pair: [c, a] as const, outlasts: seeds.filter((s) => fight(s, blockOf(c), blockOf(a), world.manifest.duel.roundCap).rounds > D.RUN_ROUNDS).length,
  })));
  const chosen = scored.reduce((x, y) => (y.outlasts > x.outlasts ? y : x));
  record("pair", { outlasts: chosen.outlasts, of: seeds.length, serials: chosen.pair.map((h) => h.serial), scores: scored.map((s) => s.outlasts) });
  let [first, second] = [await funded(chosen.pair[0]), await funded(chosen.pair[1])];
  record("purses", [first, second].map((h) => ({ serial: h.serial, value: h.coin.value, program: h.sheet.ownerProgram })));

  const ordered = (orderer: Hero, stake: bigint, band = FULL) =>
    D.orderDuel(world, orderEntry(world, world.duel.pkScript.slice(2))!, orderer, { stake, length: D.MIN_LENGTH, ...band, expiry: now() + 600n }, signerOf(orderer));
  const signedByHand = async (order: D.DuelOrder, orderer: Hero, acceptor: Hero): Promise<D.DuelAcceptance> => {
    const acceptance = { acceptTerms: new Uint8Array(32), acceptNotAfter: now() + 600n };
    return { ...acceptance, acceptSig: await signerOf(acceptor)(K.acceptDigest({
      ...acceptance, worldId: world.worldId, serial: acceptor.serial, seq: acceptor.state.seq as bigint, orderDigest: order.digest,
      ordererSheet: orderer.sheet, ordererState: orderer.state,
    })) };
  };
  const engaged = async (orderer: Hero, acceptor: Hero, order: D.DuelOrder, acceptance: D.DuelAcceptance): Promise<D.Pair> => {
    const e = D.engageDuel(world, orderer, acceptor, order, acceptance, now() - 1n);
    const { arkTxid } = await spend(world, e.legs, e.spec);
    const pair = [await readHero(world, await coin(url, arkTxid, 0)), await readHero(world, await coin(url, arkTxid, 1))] as const;
    assert.ok(pair.every((h) => h.state.mode === Mode.SESSION && h.state.valueFloor === BigInt(h.coin.value) - order.terms.stake));
    return pair;
  };
  const agreed = async (orderer: Hero, acceptor: Hero) => {
    const order = await ordered(orderer, STAKE);
    return engaged(orderer, acceptor, order, await D.acceptDuel(world, orderEntry(world, world.duel.pkScript.slice(2))!, order, orderer, acceptor, now() + 600n, signerOf(acceptor)));
  };
  const poolFor = async (pair: D.Pair) => {
    const pool = D.usableDuelCoin(world, await D.duelCoins(world), pair[0].state.sessionExpiry as bigint);
    assert.ok(pool, "a pool coin outlives the session by the renewal window");
    return pool;
  };
  const concession = (pair: D.Pair, who: 1 | 2) => signerOf(pair[who - 1]!)(D.concessionDigest({
    worldId: world.worldId, program: world.duel.pkScript.slice(2), sessionId: bytes(pair[0].state.sessionId), serial: pair[who - 1]!.serial,
  }));
  const weights: Record<string, number> = {};
  const weigh = (name: string, s: Sent) => {
    const w = { request: weighed(s.request.arkTx), final: weighed(s.finalArkTx) };
    weights[name] = Math.max(weights[name] ?? 0, w.final.weight);
    record(`${name} weight ${s.arkTxid}`, w);
  };
  const expectRefused = (name: string, s: A.Spend, expect: string | RegExp) =>
    refused(name, spend(world, s.legs, s.spec), { art: duelArt, c: world.duel, fn: s.legs[0]!.fn }, expect, s.legs.map((l) => l.coin), (r) => record(name, r));
  const altered = (s: A.Spend, at: Record<number, Partial<A.Spend["spec"]["outputs"][number]>>): A.Spend =>
    ({ legs: s.legs, spec: { ...s.spec, outputs: s.spec.outputs.map((o, i) => ({ ...o, ...at[i] })) } });
  const settledAt = async (name: string, before: D.Pair, arkTxid: string, loser: 0 | 1): Promise<D.Pair> => {
    const winner = 1 - loser;
    const afterwards = [await readHero(world, await coin(url, arkTxid, 1)), await readHero(world, await coin(url, arkTxid, 2))] as const;
    const payout = await coin(url, arkTxid, 3);
    record(`${name} ledger`, { arkTxid, loser: before[loser]!.serial, before: before.map((h) => h.coin.value), after: afterwards.map((h) => h.coin.value),
      floor: before[loser]!.state.valueFloor, payout: { script: payout.script, value: payout.value, assets: payout.assets } });
    assert.deepEqual(afterwards.map((h) => h.serial), before.map((h) => h.serial));
    assert.deepEqual(afterwards.map((h) => h.state), before.map((h) => K.cleared(h.state)), "both heroes idle");
    assert.equal(BigInt(afterwards[loser]!.coin.value), before[loser]!.state.valueFloor, "the loser at its floor");
    assert.equal(BigInt(afterwards[loser]!.coin.value), BigInt(before[loser]!.coin.value) - STAKE);
    assert.equal(afterwards[winner]!.coin.value, before[winner]!.coin.value, "the winner keeps its value");
    assert.equal(payout.script, hex.encode(p2tr(bytes(before[winner]!.sheet.ownerProgram))), "the stake at the winner's program");
    assert.deepEqual([BigInt(payout.value), payout.assets.length], [STAKE, 0]);
    return afterwards;
  };

  let pair = await agreed(first, second);
  const honest = D.concede(world, await poolFor(pair), pair, 2, await concession(pair, 2));
  const floor = pair[1].state.valueFloor as bigint;
  await expectRefused("a settler holding the concession pays the stake to itself", altered(honest, { 3: { script: p2tr(settler.pub) } }), "stake paid to the winner");
  await expectRefused("the loser left one sat above its floor", altered(honest, { 2: { amount: floor + 1n }, 3: { amount: STAKE - 1n } }), "loser at its floor");
  const conceded = await spend(world, honest.legs, honest.spec);
  weigh("concede", conceded);
  [first, second] = await settledAt("concession", pair, conceded.arkTxid, 1);

  for (let n = 1; ; n++) {
    pair = await agreed(first, second);
    const [challenger, acceptor] = pair;
    let sig: Uint8Array = new Uint8Array();
    const beacon = async (round: number) => (sig = await D.beaconAt(round));
    const inputs: D.Pair = [acceptor, challenger];
    const fought = await D.settleDuel(world, inputs, world.manifest.duel.roundCap, { beacon });
    const want = resolveDuel({ genome: bytes(challenger.sheet.genome), xp: challenger.state.xp as bigint, terms: D.duelTerms(FULL.low, FULL.high), sessionId: bytes(challenger.state.sessionId) },
      { genome: bytes(acceptor.sheet.genome), xp: acceptor.state.xp as bigint }, sig, world.manifest.duel.roundCap);
    const runs = Math.ceil(want.fight.rounds / D.RUN_ROUNDS);
    record(`fight ${n}`, { rounds: want.fight.rounds, over: want.fight.over, winner: want.winner, steps: fought.steps.map((s) => [s.fn, s.arkTxid]) });
    assert.deepEqual(fought.steps.map((s) => s.fn), ["reveal", ...Array<string>(runs).fill("run")]);
    fought.steps.forEach((s, i) => weigh(i === 0 ? "reveal" : i < runs ? "continuing run" : "settling run", s));
    const loser = inputs[0] === (want.winner === 0 ? challenger : acceptor) ? 1 : 0;
    [second, first] = await settledAt(`fight ${n}`, inputs, fought.steps.at(-1)!.arkTxid, loser);
    if (runs > 1) break;
    assert.ok(n < FIGHTS, `${FIGHTS} fights each ended within ${D.RUN_ROUNDS} rounds: no continuing run was weighed`);
  }

  const r = rating(blockOf(second));
  const narrow = await ordered(first, STAKE, { low: r + 1, high: r + 1 });
  await assert.rejects(D.acceptDuel(world, orderEntry(world, world.duel.pkScript.slice(2))!, narrow, first, second, now() + 600n, signerOf(second)), /outside the challenger's band/);
  pair = await engaged(first, second, narrow, await signedByHand(narrow, first, second));
  const forfeited = await D.settleDuel(world, pair, world.manifest.duel.roundCap);
  assert.deepEqual(forfeited.steps.map((s) => s.fn), ["forfeit"]);
  weigh("forfeit", forfeited.steps[0]!);
  [first, second] = await settledAt("forfeit", pair, forfeited.steps[0]!.arkTxid, 1);
  record("weights", Object.fromEntries(Object.entries(weights).map(([k, w]) => [k, { weight: w, maxTxWeight, headroom: maxTxWeight - w }])));

  // Last: if the operator refuses it, these two heroes stay in the session until its deadline.
  const dust = K.CARRIER - 1n;
  const terms = { module: world.duel.pkScript.slice(2), stake: dust, death: 0n, energy: 0n, length: BigInt(D.MIN_LENGTH), terms: D.duelTerms(FULL.low, FULL.high) };
  const nonce = (first.state.sessionNonce as bigint) + 1n, expiry = now() + 600n;
  const digest = K.orderDigest({ ...terms, worldId: world.worldId, serial: first.serial, epoch: first.state.epoch as bigint, nonce, expiry });
  const small: D.DuelOrder = { terms, nonce, expiry, digest, orderSig: await signerOf(first)(digest) };
  await assert.rejects(D.acceptDuel(world, orderEntry(world, world.duel.pkScript.slice(2))!, small, first, second, now() + 600n, signerOf(second)), /stake is neither 0 nor at least the carrier/);
  pair = await engaged(first, second, small, await signedByHand(small, first, second));
  const s = D.concede(world, await poolFor(pair), pair, 2, await concession(pair, 2));
  assert.deepEqual(s.spec.outputs.map((o) => o.amount).slice(2), [pair[1].state.valueFloor, dust]);
  await expectRefused("a concession paying a stake of 329", s, /AMOUNT_TOO_LOW.*output #3 amount is below dust limit/);
});

async function hatch(payer: FundedWallet, dests: readonly Destination[]): Promise<Hero[]> {
  let lane = await laneCoin(world, 0n);
  const eggs: [Hero, number][] = [];
  for (const owner of dests) {
    const f = A.offerFunding(world, owner, 0n);
    const offer = await coin(url, await payer.send({ address: f.address, amount: Number(f.amount) }), 0);
    const round = A.nextRound(Number(now()));
    const s = A.summon(world, { lane, offer, owner, round });
    const { arkTxid } = await spend(world, s.legs, s.spec);
    eggs.push([await readHero(world, await coin(url, arkTxid, 0)), round]);
    lane = await coin(url, arkTxid, 1);
  }
  const heroes: Hero[] = [];
  for (const [egg, round] of eggs) {
    await sleep(Math.max(0, timeOfRound(round, BEACON) + 2 - Number(now())) * 1_000);
    const signature = hex.decode((await waitFor(`drand round ${round}`, () => fetchRound(round).catch(() => undefined), 60_000)).signature);
    const h = A.hatch(world, egg, signature);
    heroes.push(await readHero(world, await coin(url, (await spend(world, h.legs, h.spec)).arkTxid, 0)));
  }
  return heroes;
}
