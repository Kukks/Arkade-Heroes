import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { EmulatorPacket, Extension, Transaction, arkade } from "@arkade-os/sdk";
import { BEACON, timeOfRound } from "../../src/beacon.ts";
import { Mode, Roll, encode } from "@arkade/packet-state";
import { schnorr } from "@noble/curves/secp256k1.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { concatBytes } from "@noble/hashes/utils.js";
import { base64, hex } from "@scure/base";
import { duelRound, duelSeed, matchup, resolveDuel } from "../../src/engine/duel.ts";
import { block, encodeBlock, encodeState, fight, levelOf } from "../../src/engine/fight.ts";
import { openBoards, type Boards } from "../../src/server/boards.ts";
import * as A from "../../src/world/actions.ts";
import { p2tr } from "../../src/world/address.ts";
import { signCard, type Destination } from "../../src/world/card.ts";
import * as D from "../../src/world/duel.ts";
import { createWorld, listModule } from "../../src/world/genesis.ts";
import * as K from "../../src/world/kernel.ts";
import { coin, coinsAt, held, laneCoin, packetsOf, readHero, type Coin, type Hero } from "../../src/world/ledger.ts";
import { parseManifest, parseModuleListing, serializeManifest } from "../../src/world/manifest.ts";
import { checkOrder, decodeOrder, encodeOrder, orderEntry, postedOf, type OrderEntry } from "../../src/world/orders.ts";
import { coinLists, look, nextStep } from "../../src/world/sessions.ts";
import { spend } from "../../src/world/tx.ts";
import { derivedModules, duelCap, functionHash, openWorld, type World } from "../../src/world/world.ts";
import { keySigner, providers } from "../../tools/regtest.ts";
import { weighed } from "./lib/ark.ts";
import { evidenceDir, fundedWallet, runId, sleep, stack, type FundedWallet } from "./lib/env.ts";

const url = stack.arkdUrl;
const LONG_CAP = 20;
const SHORT_CAP = 4;
const PURSE = 5_000n;
const STAKE = 330n;
const SHORT_ATTEMPTS = 6;
const now = () => BigInt(Math.floor(Date.now() / 1000));
const outpoint = (c: Coin) => `${c.txid}:${c.vout}`;
const evidence: Record<string, unknown> = {};
const record = (key: string, value: unknown) => {
  evidence[key] = value;
  writeFileSync(join(evidenceDir, `module-versions-e2e-${runId}.json`), JSON.stringify(evidence, (_key, v: unknown) =>
    typeof v === "bigint" ? v.toString() : v instanceof Uint8Array ? hex.encode(v) : v, 2));
};

const duelist = (h: Hero) => ({ genome: h.sheet.genome as Uint8Array, xp: h.state.xp as bigint });
const engine = (pair: D.Pair, order: D.DuelOrder, signature: Uint8Array, cap: number) => resolveDuel({
  ...duelist(pair[0]), terms: order.terms.terms, sessionId: pair[0].state.sessionId as Uint8Array,
}, duelist(pair[1]), signature, cap);

function chooseShortPair(heroes: readonly Hero[]) {
  const seeds = Array.from({ length: 200 }, (_, i) => sha256(Uint8Array.of(i)));
  const pairs = heroes.flatMap((c) => heroes.filter((d) => d !== c).map((d) => {
    const [a, b] = [c, d].map((h) => block(duelist(h).genome, levelOf(duelist(h).xp)));
    const flips = seeds.filter((seed) => {
      const short = fight(seed, a!, b!, SHORT_CAP);
      return short.rounds === SHORT_CAP && short.winner !== fight(seed, a!, b!, LONG_CAP).winner;
    }).length;
    return { c, d, flips };
  }));
  return pairs.reduce((best, pair) => pair.flips > best.flips ? pair : best);
}

async function hatch(world: World, wallet: FundedWallet, owners: readonly [Destination, ...Destination[]]): Promise<Hero[]> {
  const offer = (owner: Destination) => {
    const { address, amount } = A.offerFunding(world, owner, 0n);
    return { address, amount: Number(amount) };
  };
  const txid = await wallet.send({ recipients: [offer(owners[0]), ...owners.slice(1).map(offer)] });
  let lane = await laneCoin(world, 0n);
  const eggs: { hero: Hero; round: number }[] = [];
  for (const [vout, owner] of owners.entries()) {
    const funding = await coin(url, txid, vout);
    const round = A.nextRound(Number(now()));
    const s = A.summon(world, { lane, offer: funding, owner, round });
    const { arkTxid } = await spend(world, s.legs, s.spec);
    eggs.push({ hero: await readHero(world, await coin(url, arkTxid, 0)), round });
    lane = await coin(url, arkTxid, 1);
  }
  const heroes: Hero[] = [];
  for (const { hero, round } of eggs) {
    const s = A.hatch(world, hero, await D.beaconAt(round));
    heroes.push(await readHero(world, await coin(url, (await spend(world, s.legs, s.spec)).arkTxid, 0)));
  }
  return heroes;
}

async function spendAs(world: World, spec: A.Spend, inputs: readonly Coin[], fns: readonly string[]) {
  const sent = await spend(world, spec.legs, spec.spec);
  const tx = Transaction.fromPSBT(base64.decode(sent.finalArkTx));
  const checkpoints = sent.request.checkpoints.map((raw) => Transaction.fromPSBT(base64.decode(raw)));
  const emulated = Extension.fromTx(tx).getPackets().find((p) => p.type() === EmulatorPacket.PACKET_TYPE);
  assert.ok(emulated);
  const entries = EmulatorPacket.fromBytes(emulated.serialize()).entries;
  assert.equal(tx.inputsLength, inputs.length);
  assert.equal(entries.length, fns.length);
  for (const [i, input] of inputs.entries()) {
    const checkpoint = checkpoints.find((c) => c.id === hex.encode(tx.getInput(i).txid!));
    assert.ok(checkpoint, `input ${i} spends a submitted checkpoint`);
    const prev = checkpoint.getInput(0);
    assert.equal(`${hex.encode(prev.txid!)}:${prev.index}`, outpoint(input));
    assert.deepEqual(prev.witnessUtxo?.script, hex.decode(input.script));
    const entry = entries.find((e) => e.vin === i);
    assert.ok(entry, `input ${i} executes ${fns[i]}`);
    assert.deepEqual(arkade.arkadeScriptHash(entry.script), functionHash(spec.legs[i]!.contract, fns[i]!));
  }
  return sent;
}

async function poolCoins(world: World, id: string) {
  const entry = derivedModules(world).find((m) => m.id === id);
  assert.ok(entry?.pool, `${id} has a pool plan`);
  const coins = (await coinsAt(url, [entry.script], true)).filter((c) => c.script === entry.script && !c.isSpent);
  assert.equal(coins.length, entry.pool.coins);
  assert.ok(coins.length > 0);
  for (const c of coins) {
    assert.equal(BigInt(c.value), entry.pool.sats);
    assert.equal(held(c, world.manifest.wilds.trophy), entry.pool.trophy ?? 0n);
    assert.equal(c.assets.length, entry.pool.trophy ? 1 : 0);
  }
  return coins.map(outpoint);
}

async function prepare(label: string, version: OrderEntry, start: D.Pair, order: D.DuelOrder) {
  const cap = duelCap(version);
  const round = duelRound(start[0].state.sessionStart as bigint);
  const signature = await D.beaconAt(round);
  await sleep(Math.max(0, (timeOfRound(round, BEACON) + 2) * 1_000 - Date.now()));
  const want = engine(start, order, signature, cap);
  assert.ok(want.inBand);
  return {
    label, version, start, heroes: start, round, signature, want,
    seed: duelSeed(signature, start[0].state.sessionId as Uint8Array),
    expected: ["reveal", ...Array<string>(Math.ceil(want.fight.rounds / D.RUN_ROUNDS)).fill("run")],
    steps: [] as string[],
  };
}

type Session = Awaited<ReturnType<typeof prepare>>;

async function checkRecords(world: World, session: Session, index: number) {
  const { heroes, seed, want } = session;
  const round = index * D.RUN_ROUNDS;
  const state = encodeState(fight(seed, want.a, want.b, round).state);
  const odds = matchup(want.a, want.b);
  const rolls = await D.rollsOf(world, heroes);
  for (const side of [0, 1] as const) {
    const expected = encode(Roll, { serial: heroes[side].serial, stage: BigInt(index + 1), data: concatBytes(
      Uint8Array.of(side), encodeBlock(side === 0 ? want.a : want.b), state.subarray(5 * side, 5 * side + 5),
      Uint8Array.of(round), seed, odds.subarray(3 * side, 3 * side + 3), new Uint8Array(20),
    ) });
    assert.deepEqual(rolls[side], expected, `${session.label} side ${side} after round ${round}`);
  }
}

test("duel versions settle together on their own pools and the original hero keeps its script", async (t) => {
  const deps = providers(stack);
  const publisher = await fundedWallet(30_000);
  t.after(() => publisher.dispose());
  const pub = schnorr.getPublicKey(publisher.privateKey);
  const manifest = await createWorld(deps, {
    operator: url, wallet: publisher, renewWindow: 43_200, publisher: { key: pub, sign: keySigner(publisher.privateKey) },
    lanes: [{ seqSupply: 10n, gen0: 10n, treasury: pub, price: 10_000n }],
  });
  const initial = await openWorld(manifest, deps);
  record("genesis", manifest.genesis);
  assert.deepEqual(derivedModules(initial).map((m) => m.id).sort(), ["deathMatch.1", "duel.1", "wilds.1"]);
  const v1Before = orderEntry(initial, initial.duel.pkScript.slice(2));
  assert.ok(v1Before);
  assert.equal(duelCap(v1Before), LONG_CAP);
  const initialPools = await Promise.all(["wilds.1", "duel.1", "deathMatch.1"].map(async (id) => [id, await poolCoins(initial, id)] as const));
  assert.equal(new Set(initialPools.flatMap(([, coins]) => coins)).size, initialPools.flatMap(([, coins]) => coins).length);
  record("initialPools", Object.fromEntries(initialPools));

  const payer = await fundedWallet(65_000);
  t.after(() => payer.dispose());
  const owner = async () => {
    const priv = schnorr.utils.randomSecretKey(), key = schnorr.getPublicKey(priv), sign = keySigner(priv);
    return { key, program: key, card: await signCard(initial.worldId, key, sign), sign };
  };
  const owners = await Promise.all([owner(), owner(), owner(), owner()] as const);
  const signFor = (h: Hero) => {
    const found = owners.find((o) => hex.encode(o.key) === hex.encode(h.sheet.ownerKey as Uint8Array));
    assert.ok(found);
    return found.sign;
  };
  const heroes = await hatch(initial, payer, owners);
  const fund = (h: Hero) => {
    const { address, amount } = A.purseFunding(initial, h, PURSE);
    return { address, amount: Number(amount) };
  };
  const fundTxid = await payer.send({ recipients: [fund(heroes[0]!), ...heroes.slice(1).map(fund)] });
  const funded: Hero[] = [];
  for (const [vout, h] of heroes.entries()) {
    const input = await coin(url, fundTxid, vout), notAfter = now() + 600n;
    const sig = await signFor(h)(K.depositDigest({ worldId: initial.worldId, serial: h.serial, seq: h.state.seq as bigint,
      notAfter, amount: PURSE, fund: A.fundOutpoint(initial, h, input) }));
    const s = A.deposit(initial, h, { fund: input, notAfter, sig });
    funded.push(await readHero(initial, await coin(url, (await spend(initial, s.legs, s.spec)).arkTxid, 0)));
  }
  const shortPair = chooseShortPair(funded);
  let { c, d } = shortPair;
  const [a, b] = funded.filter((h) => h !== c && h !== d);
  assert.ok(a && b);
  const aScript = hex.encode(initial.heroScript(a.serial));
  assert.equal(a.coin.script, aScript);
  record("heroes", { A: a.serial, B: b.serial, C: c.serial, D: d.serial, aScript, sampledFlips: shortPair.flips });

  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const post = async (world: World, boards: Boards, version: OrderEntry, hero: Hero) => {
    const order = await D.orderDuel(world, version, hero, {
      stake: STAKE, length: D.MIN_LENGTH, low: 0, high: 0xffff_ffff, expiry: now() + 600n,
    }, signFor(hero));
    const text = encodeOrder(postedOf(order, hero));
    assert.equal(boards.postOrder(text, (serial) => serial === hero.serial ? hero : undefined, now()), undefined);
    return text;
  };
  const firstOrder = await post(initial, openBoards(db, initial), v1Before, a);
  record("priorOrder", { text: firstOrder, module: v1Before.id, script: v1Before.script });

  const listing = parseModuleListing({
    id: "duel.2", kind: "duel", artifact: "duel", args: { ...v1Before.args, roundCap: SHORT_CAP },
    pool: { coins: D.POOL_COINS, sats: String(D.POOL_SATS) }, status: "open",
  }, manifest.renewWindow);
  let staged = "";
  const extended = await listModule(initial, publisher, listing, async (next) => { staged = serializeManifest(next); });
  assert.equal(staged, serializeManifest(extended));
  const world = await openWorld(parseManifest(JSON.parse(staged)), deps);
  assert.deepEqual(world.worldId, initial.worldId);
  assert.deepEqual(world.manifest.modules?.slice(0, -1), manifest.modules);
  const v1 = orderEntry(world, decodeOrder(firstOrder).module);
  const v2 = orderEntry(world, hex.decode(extended.modules!.at(-1)!.script).slice(2));
  assert.ok(v1 && v2);
  assert.deepEqual([v1.id, v2.id, duelCap(v1), duelCap(v2)], ["duel.1", "duel.2", LONG_CAP, SHORT_CAP]);
  assert.notEqual(v1.script, v2.script);
  assert.deepEqual(await poolCoins(world, v1.id), initialPools.find(([id]) => id === v1.id)![1]);
  record("listing", { modules: world.manifest.modules, newPool: await poolCoins(world, v2.id) });
  const boards = openBoards(db, world);
  assert.deepEqual(boards.orders(), [firstOrder]);
  const info = await (await fetch(`${url}/v1/info`)).json() as { maxTxWeight?: number | string };
  const maxTxWeight = Number(info.maxTxWeight);
  assert.ok(Number.isSafeInteger(maxTxWeight) && maxTxWeight > 0);
  record("maxTxWeight", maxTxWeight);

  const enter = async (version: OrderEntry, text: string, orderer: Hero, acceptor: Hero) => {
    const order = checkOrder(world, decodeOrder(text), orderer, now());
    const accept = await D.acceptDuel(world, version, order, orderer, acceptor, now() + 600n, signFor(acceptor));
    const s = D.engageDuel(world, orderer, acceptor, order, accept, now() - 1n);
    const sent = await spendAs(world, s, [orderer.coin, acceptor.coin], ["engage", "follow"]);
    const pair = [await readHero(world, await coin(url, sent.arkTxid, 0)), await readHero(world, await coin(url, sent.arkTxid, 1))] as const;
    assert.deepEqual(pair.map((h) => h.serial), [orderer.serial, acceptor.serial]);
    assert.deepEqual(pair[0].state.sessionId, pair[1].state.sessionId);
    for (const h of pair) {
      assert.equal(h.state.mode, Mode.SESSION);
      assert.deepEqual(h.state.sessionModule, order.terms.module);
    }
    return { pair, order };
  };
  const weights: Record<string, unknown[]> = { [v1.id]: [], [v2.id]: [] };
  const advance = async (session: Session) => {
    const index = session.steps.length, at = Number(now());
    const seen = await look(world, session.heroes, at, coinLists(world));
    const next = nextStep(world, { ...seen, beacon: session.signature }, at);
    assert.ok(next && next.fn !== "beacon" && next.coin, `${session.label} has a step with a pool input`);
    assert.equal(next.fn, session.expected[index]);
    assert.equal(next.coin.script, session.version.script);
    const spends = next.spends();
    assert.equal(spends.length, 1);
    const sent = await spendAs(world, spends[0]!, [next.coin, ...session.heroes.map((h) => h.coin)], [next.fn, "obey", "obey"]);
    const pool = await coin(url, sent.arkTxid, 0);
    assert.equal(pool.script, session.version.script);
    session.heroes = [await readHero(world, await coin(url, sent.arkTxid, 1)), await readHero(world, await coin(url, sent.arkTxid, 2))];
    session.steps.push(next.fn);
    const request = weighed(sent.request.arkTx), final = weighed(sent.finalArkTx);
    assert.ok(final.weight <= maxTxWeight, `${session.version.id} ${next.fn} is within the operator's weight limit`);
    weights[session.version.id]!.push({ session: session.label, fn: next.fn, arkTxid: sent.arkTxid,
      input0: { outpoint: outpoint(next.coin), script: next.coin.script }, request, final });
    record("weights", weights);
    if (session.steps.length < session.expected.length) {
      assert.deepEqual(session.heroes.map((h) => h.state), session.start.map((h) => h.state));
      await checkRecords(world, session, index);
    }
  };
  const verdict = async (session: Session) => {
    assert.deepEqual(session.steps, session.expected);
    const txid = session.heroes[0].coin.txid;
    assert.equal((await packetsOf(url, txid))[Roll.type], undefined);
    assert.deepEqual(session.heroes.map((h) => h.state), session.start.map((h) => K.cleared(h.state)));
    assert.deepEqual(session.heroes.map((h) => h.sheet), session.start.map((h) => h.sheet));
    const payout = await coin(url, txid, 3);
    const winner = session.heroes.findIndex((h) => payout.script === hex.encode(p2tr(h.sheet.ownerProgram as Uint8Array)));
    assert.equal(winner, session.want.winner);
    assert.deepEqual([BigInt(payout.value), payout.assets.length], [STAKE, 0]);
    for (const [side, h] of session.heroes.entries()) {
      const before = session.start[side]!;
      assert.equal(BigInt(h.coin.value), side === winner ? BigInt(before.coin.value) : before.state.valueFloor);
    }
    record(session.label, { version: session.version.id, beaconRound: session.round, seed: session.seed, rounds: session.want.fight.rounds,
      winner, winnerSerial: session.heroes[winner]!.serial, steps: session.steps, payout: outpoint(payout) });
    return winner;
  };
  const settle = async (session: Session) => {
    for (const _ of session.expected) await advance(session);
    return verdict(session);
  };

  const first = await enter(v1, firstOrder, a, b);
  const original = await prepare("original", v1, first.pair, first.order);
  await settle(original);
  const [aAfter, bAfter] = original.heroes;
  assert.equal(aAfter.coin.script, aScript);
  assert.equal(aAfter.serial, a.serial);

  let roundFour = false;
  for (let n = 1; n <= SHORT_ATTEMPTS; n++) {
    const text = await post(world, boards, v2, c);
    const entered = await enter(v2, text, c, d);
    const short = await prepare(`short-${n}`, v2, entered.pair, entered.order);
    const winner = await settle(short);
    assert.deepEqual(short.steps, ["reveal", "run"]);
    [c, d] = short.heroes;
    const alternative = engine(entered.pair, entered.order, short.signature, LONG_CAP);
    const flip = alternative.winner !== short.want.winner;
    record(`counterfactual-${n}`, { seed: short.seed, at4: { rounds: short.want.fight.rounds, winner, serial: short.heroes[winner]!.serial },
      at20: { rounds: alternative.fight.rounds, winner: alternative.winner, serial: short.heroes[alternative.winner]!.serial }, flip });
    if (short.want.fight.rounds === SHORT_CAP) roundFour = true;
    if (roundFour && flip) {
      assert.notEqual(winner, alternative.winner);
      break;
    }
  }
  assert.ok(roundFour, `a ${v2.id} duel reaches round ${SHORT_CAP} within ${SHORT_ATTEMPTS} duels`);

  const bothOrders = [await post(world, boards, v1, c), await post(world, boards, v2, aAfter)] as const;
  assert.deepEqual(boards.orders().sort(), [...bothOrders].sort());
  const longEntry = await enter(v1, bothOrders[0], c, d);
  const v2Entry = await enter(v2, bothOrders[1], aAfter, bAfter);
  const [long, short] = await Promise.all([
    prepare("alongside-v1", v1, longEntry.pair, longEntry.order),
    prepare("alongside-v2", v2, v2Entry.pair, v2Entry.order),
  ]);
  const interleaved: string[] = [];
  for (let i = 0; i < Math.max(long.expected.length, short.expected.length); i++) {
    for (const s of [long, short]) {
      if (i >= s.expected.length) continue;
      await advance(s);
      interleaved.push(`${s.version.id}.${s.steps.at(-1)}`);
    }
  }
  assert.deepEqual(interleaved.slice(0, 4), ["duel.1.reveal", "duel.2.reveal", "duel.1.run", "duel.2.run"]);
  record("interleaved", interleaved);
  await verdict(long);
  await verdict(short);
  assert.deepEqual(short.steps, ["reveal", "run"]);

  const [aFinal] = short.heroes;
  assert.equal(aFinal.serial, a.serial);
  assert.equal(hex.encode(world.heroScript(aFinal.serial)), aScript);
  assert.equal(aFinal.coin.script, aScript);
  assert.equal((await coin(url, aFinal.coin.txid, aFinal.coin.vout)).isSpent, false);
  record("A", { serial: aFinal.serial, script: aScript, afterV1: outpoint(aAfter.coin), afterV2: outpoint(aFinal.coin),
    inputs: ["engage", ...original.steps.map(() => "obey"), "engage", ...short.steps.map(() => "obey")] });
});
