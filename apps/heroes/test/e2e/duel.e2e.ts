import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, test } from "node:test";
import { schnorr } from "@noble/curves/secp256k1.js";
import { concatBytes } from "@noble/hashes/utils.js";
import { hex } from "@scure/base";
import { ArkAddress, arkade } from "@arkade-os/sdk";
import { BEACON, fetchRound, timeOfRound } from "../../src/beacon.ts";
import { Mode, Roll } from "@arkade/packet-state";
import { orderEntry } from "../../src/world/orders.ts";
import { rating, resolveDuel } from "../../src/engine/duel.ts";
import { block, encodeState, fight, levelOf } from "../../src/engine/fight.ts";
import * as A from "../../src/world/actions.ts";
import { signCard, type Destination } from "../../src/world/card.ts";
import * as D from "../../src/world/duel.ts";
import { createWorld } from "../../src/world/genesis.ts";
import * as K from "../../src/world/kernel.ts";
import { coin, laneCoin, packetsOf, readHero, type Coin, type Hero } from "../../src/world/ledger.ts";
import { spend, type Sent } from "../../src/world/tx.ts";
import { openWorld, type World } from "../../src/world/world.ts";
import { keySigner, providers } from "../../tools/regtest.ts";
import { refused, weighed, type Compiled } from "./lib/ark.ts";
import { evidenceDir, fundedWallet, runId, sleep, stack, waitFor } from "./lib/env.ts";

const RENEW_WINDOW = 43_200;
const FULL = { low: 0, high: 0xffff_ffff };
const url = stack.arkdUrl;
const now = () => BigInt(Math.floor(Date.now() / 1000));
const evidence = new Map<string, unknown>();
const record = (name: string, value: unknown) => {
  evidence.set(name, value);
  writeFileSync(join(evidenceDir, `duel-e2e-${runId}.json`), JSON.stringify(Object.fromEntries(evidence), (_k, v: unknown) =>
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

test("duels through the operator", async () => {
  const deps = providers(stack);
  const publisher = await fundedWallet(30_000);
  const pub = schnorr.getPublicKey(publisher.privateKey);
  const owners = [key(), key()];
  const manifest = await createWorld(deps, {
    operator: url, wallet: publisher, renewWindow: RENEW_WINDOW, publisher: { key: pub, sign: keySigner(publisher.privateKey) },
    lanes: [{ seqSupply: 10n, gen0: 10n, treasury: owners[0]!.pub, price: 10_000n }],
  });
  world = await openWorld(manifest, deps);
  const duelArt = compileDuel();
  const info = await (await fetch(`${url}/v1/info`)).json() as { maxTxWeight?: string };
  record("operator", { maxTxWeight: info.maxTxWeight });
  record("scripts", Object.fromEntries(["concede", "forfeit", "reveal", "run", "renew", "pending"].map((fn) =>
    [fn, world.duel.vtxoScript.functionByName(fn)?.arkadeScript?.length])));

  const pool = await D.duelCoins(world);
  record("pool", pool.map((c) => ({ txid: c.txid, vout: c.vout, value: c.value, expiresAt: c.expiresAt, assets: c.assets })));
  assert.equal(pool.length, D.POOL_COINS);
  assert.ok(pool.every((c) => BigInt(c.value) === D.POOL_SATS && c.assets.length === 0));

  const payer = await fundedWallet(60_000);
  const program = ArkAddress.decode(await payer.getAddress()).pkScript.slice(2);
  const dests: Destination[] = [];
  for (const o of owners) dests.push({ key: o.pub, program, card: await signCard(world.worldId, program, keySigner(o.priv)) });
  const signerOf = (h: Hero) => keySigner(owners.find((o) => hex.encode(o.pub) === hex.encode(bytes(h.sheet.ownerKey)))!.priv);
  let [first, second] = (await hatch(payer, dests)) as [Hero, Hero];

  const ordered = (orderer: Hero, band: { low: number; high: number }) =>
    D.orderDuel(world, orderEntry(world, world.duel.pkScript.slice(2))!, orderer, { stake: 0n, length: D.MIN_LENGTH, ...band, expiry: now() + 600n }, signerOf(orderer));
  const engaged = async (orderer: Hero, acceptor: Hero, order: D.DuelOrder, acceptance: D.DuelAcceptance): Promise<D.Pair> => {
    const e = D.engageDuel(world, orderer, acceptor, order, acceptance, now() - 1n);
    const { arkTxid } = await spend(world, e.legs, e.spec);
    const pair = [await readHero(world, await coin(url, arkTxid, 0)), await readHero(world, await coin(url, arkTxid, 1))] as const;
    assert.ok(pair.every((h) => h.state.mode === Mode.SESSION));
    assert.deepEqual(pair[0].state.sessionId, pair[1].state.sessionId);
    return pair;
  };
  const agreed = async (orderer: Hero, acceptor: Hero) => {
    const order = await ordered(orderer, FULL);
    return engaged(orderer, acceptor, order, await D.acceptDuel(world, orderEntry(world, world.duel.pkScript.slice(2))!, order, orderer, acceptor, now() + 600n, signerOf(acceptor)));
  };
  const idle = (before: D.Pair, afterwards: D.Pair) => {
    assert.deepEqual(afterwards.map((h) => h.state), before.map((h) => K.cleared(h.state)));
    assert.deepEqual(afterwards.map((h) => h.coin.value), before.map((h) => h.coin.value));
  };
  const expectRefused = (name: string, s: A.Spend, expect: string) =>
    refused(name, spend(world, s.legs, s.spec), { art: duelArt, c: world.duel, fn: s.legs[0]!.fn }, expect,
      s.legs.map((l) => l.coin), (r) => record(name, r));
  const step = async (name: string, s: A.Spend): Promise<[Coin, Hero, Hero]> => {
    const inputs = await Promise.all(s.legs.map(({ coin: c }) => coin(url, c.txid, c.vout)));
    const sent = await spend(world, s.legs, s.spec);
    weigh(name, sent);
    const outputs = await Promise.all([0, 1, 2].map((vout) => coin(url, sent.arkTxid, vout)));
    record(`${name} expiries`, { inputs: inputs.map((c) => c.expiresAt), outputs: outputs.map((c) => c.expiresAt) });
    return [outputs[0]!, await readHero(world, outputs[1]!), await readHero(world, outputs[2]!)];
  };

  let pair = await agreed(first, second);
  const deadline = pair[0].state.sessionExpiry as bigint;
  const lead = D.usableDuelCoin(world, await D.duelCoins(world), deadline);
  assert.ok(lead, "a pool coin outlives the session by the renewal window");
  record("first duel", { deadline, pool: lead.expiresAt, heroes: pair.map((h) => h.coin.expiresAt) });
  const sid = bytes(pair[0].state.sessionId);
  const concession = (h: Hero, sessionId = sid) =>
    D.concessionDigest({ worldId: world.worldId, program: world.duel.pkScript.slice(2), sessionId, serial: h.serial });
  await expectRefused("the winner's key for the loser's side",
    D.concede(world, lead, pair, 2, await signerOf(pair[0])(concession(pair[1]))), "conceder signed");
  const elsewhere = Uint8Array.from(sid, (b, i) => (i === sid.length - 1 ? b ^ 1 : b));
  await expectRefused("the loser's key for another session",
    D.concede(world, lead, pair, 2, await signerOf(pair[1])(concession(pair[1], elsewhere))), "conceder signed");
  const [pool1, h1, h2] = await step("concession", D.concede(world, lead, pair, 2, await signerOf(pair[1])(concession(pair[1]))));
  assert.equal(pool1.script, hex.encode(world.duel.pkScript));
  assert.equal(pool1.value, lead.value);
  idle(pair, [h1, h2]);
  [first, second] = [h1, h2];

  pair = await agreed(first, second);
  const [challenger, acceptor] = pair;
  let sig: Uint8Array = new Uint8Array();
  const beacon = async (round: number) => (sig = await D.beaconAt(round));
  const fought = await D.settleDuel(world, [acceptor, challenger], world.manifest.duel.roundCap, { beacon });
  for (const [i, s] of fought.steps.entries()) weigh(`${s.fn} ${i}`, s);
  const want = resolveDuel({ genome: bytes(challenger.sheet.genome), xp: challenger.state.xp as bigint, terms: D.duelTerms(FULL.low, FULL.high), sessionId: bytes(challenger.state.sessionId) },
    { genome: bytes(acceptor.sheet.genome), xp: acceptor.state.xp as bigint }, sig, world.manifest.duel.roundCap);
  const runs = Math.ceil(want.fight.rounds / D.RUN_ROUNDS);
  record("second duel", { rounds: want.fight.rounds, over: want.fight.over, winner: want.winner, steps: fought.steps.map((s) => s.fn) });
  assert.deepEqual(fought.steps.map((s) => s.fn), ["reveal", ...Array<string>(runs).fill("run")]);
  let last: D.Pair = [acceptor, challenger];
  for (const [i, s] of fought.steps.slice(0, -1).entries()) {
    const rolls = (await packetsOf(url, s.arkTxid))[Roll.type]!;
    const [ra, rc] = [rolls.subarray(0, Roll.size), rolls.subarray(Roll.size)];
    assert.deepEqual([rc[8], ra[8], rc[40]], [i + 1, i + 1, i * D.RUN_ROUNDS], `step ${i}`);
    assert.deepEqual(concatBytes(rc.subarray(35, 40), ra.subarray(35, 40)), encodeState(fight(rc.subarray(41, 73), want.a, want.b, i * D.RUN_ROUNDS).state), `step ${i}`);
    last = [await readHero(world, await coin(url, s.arkTxid, 1)), await readHero(world, await coin(url, s.arkTxid, 2))];
    if (i === fought.steps.length - 2) {
      const o = D.ran(last, [ra, rc], world.manifest.duel.roundCap);
      assert.ok(o.over);
      assert.equal(o.winner, want.winner, "the settled winner is the engine's");
    }
  }
  idle([acceptor, challenger], fought.heroes);
  [second, first] = fought.heroes;

  const r = rating(block(bytes(second.sheet.genome), levelOf(second.state.xp as bigint)));
  const order = await ordered(first, { low: r + 1, high: r + 1 });
  await assert.rejects(D.acceptDuel(world, orderEntry(world, world.duel.pkScript.slice(2))!, order, first, second, now() + 600n, signerOf(second)), /outside the challenger's band/);
  const acceptance = { acceptTerms: new Uint8Array(32), acceptNotAfter: now() + 600n };
  const acceptSig = await signerOf(second)(K.acceptDigest({
    ...acceptance, worldId: world.worldId, serial: second.serial, seq: second.state.seq as bigint, orderDigest: order.digest,
    ordererSheet: first.sheet, ordererState: first.state,
  }));
  pair = await engaged(first, second, order, { ...acceptance, acceptSig });
  const forfeited = await D.settleDuel(world, pair, world.manifest.duel.roundCap);
  for (const s of forfeited.steps) weigh(s.fn, s);
  assert.deepEqual(forfeited.steps.map((s) => s.fn), ["forfeit"]);
  idle(pair, forfeited.heroes);
});

function weigh(name: string, s: Sent) {
  record(`${name} weight`, { txid: s.arkTxid, request: weighed(s.request.arkTx), final: weighed(s.finalArkTx) });
}

function compileDuel(): Compiled {
  const src = fileURLToPath(new URL("../../contracts/modules/duel.ark", import.meta.url));
  const dir = join(evidenceDir, `duel-e2e-${runId}-build`);
  mkdirSync(dir, { recursive: true });
  execFileSync(process.env.ARKADEC ?? "arkadec", [src, "-o", join(dir, "duel.json"), "--debug"], { stdio: "pipe" });
  const debug = JSON.parse(readFileSync(join(dir, "duel.debug.json"), "utf8"));
  const program = arkade.programFromArtifact(JSON.parse(readFileSync(join(dir, "duel.json"), "utf8")), { debug });
  return { name: "duel", debug, program, src: readFileSync(src, "utf8") };
}

async function hatch(payer: Awaited<ReturnType<typeof fundedWallet>>, dests: readonly Destination[]): Promise<Hero[]> {
  let lane = await laneCoin(world, 0n);
  const round = A.nextRound(Number(now()));
  const eggs: Hero[] = [];
  for (const owner of dests) {
    const f = A.offerFunding(world, owner, 0n);
    const offer = await coin(url, await payer.send({ address: f.address, amount: Number(f.amount) }), 0);
    const s = A.summon(world, { lane, offer, owner, round });
    const { arkTxid } = await spend(world, s.legs, s.spec);
    eggs.push(await readHero(world, await coin(url, arkTxid, 0)));
    lane = await coin(url, arkTxid, 1);
  }
  await sleep(Math.max(0, timeOfRound(round, BEACON) + 2 - Number(now())) * 1_000);
  const signature = hex.decode((await waitFor(`drand round ${round}`, () => fetchRound(round).catch(() => undefined), 60_000)).signature);
  const heroes: Hero[] = [];
  for (const egg of eggs) {
    const h = A.hatch(world, egg, signature);
    heroes.push(await readHero(world, await coin(url, (await spend(world, h.legs, h.spec)).arkTxid, 0)));
  }
  return heroes;
}
