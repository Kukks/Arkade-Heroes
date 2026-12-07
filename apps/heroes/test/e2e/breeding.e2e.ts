import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { schnorr } from "@noble/curves/secp256k1.js";
import { hex } from "@scure/base";
import { ArkAddress } from "@arkade-os/sdk";
import { BEACON, fetchRound, timeOfRound } from "../../src/beacon.ts";
import { Mode } from "@arkade/packet-state";
import { breedsOf, cooldownOf, kinOf, mix } from "../../src/engine/breed.ts";
import { Locus, expressed, hatchSeed } from "../../src/engine/genome.ts";
import { start } from "../../src/server/server.ts";
import * as A from "../../src/world/actions.ts";
import { p2tr } from "../../src/world/address.ts";
import { signCard, type Destination } from "../../src/world/card.ts";
import { createWorld } from "../../src/world/genesis.ts";
import * as K from "../../src/world/kernel.ts";
import { coin, coinsAt, heroCoins, held, laneCoin, readHero, type Coin, type Hero } from "../../src/world/ledger.ts";
import { serializeManifest, type Manifest } from "../../src/world/manifest.ts";
import { build, renewInBatch, spend, submit } from "../../src/world/tx.ts";
import { openWorld, type World } from "../../src/world/world.ts";
import { keySigner, providers } from "../../tools/regtest.ts";
import { compile, refused, weighed, type Compiled } from "./lib/ark.ts";
import { evidenceDir, fundedWallet, runId, sleep, stack, waitFor, type FundedWallet } from "./lib/env.ts";

// A coin on this operator lives 86,016 s: a fresh hero breeds in its first ten minutes and its egg is due after them; no step here runs a session.
const RENEW_WINDOW = 86_016 - 600;
// Four summons and two breedings: the second breeding takes the last SEQ unit.
const SEQ_SUPPLY = 6n;
const STUD_FEE = 1_000n;
const url = stack.arkdUrl;
const now = () => BigInt(Math.floor(Date.now() / 1000));
const evidence = new Map<string, unknown>();
const record = (name: string, value: unknown) => {
  evidence.set(name, value);
  writeFileSync(join(evidenceDir, `breeding-e2e-${runId}.json`), JSON.stringify(Object.fromEntries(evidence), (_k, v: unknown) =>
    typeof v === "bigint" ? v.toString() : v instanceof Uint8Array ? hex.encode(v) : v, 2));
};

interface Player { readonly priv: Uint8Array; readonly wallet: FundedWallet; readonly dest: Destination }
interface Bred { readonly arkTxid: string; readonly egg: Hero; readonly dam: Hero; readonly sire: Hero; readonly round: number }

let manifest: Manifest;
let world: World;
let heroArt: Compiled;
let maxTxWeight: number;
let lane: Coin;
let a: Player, b: Player;
let dam1: Hero, sire1: Hero, dam2: Hero, sire2: Hero;
let bred1: Bred, bred2: Bred;

after(() => {
  record("finishedAt", new Date().toISOString());
  setTimeout(() => process.exit(), 5_000);
});

test("setup: a world of six serials, two owners, four hatched heroes, and two dams' purses filled through deposit", async () => {
  const deps = providers(stack);
  const publisher = await fundedWallet(30_000);
  const pub = schnorr.getPublicKey(publisher.privateKey);
  manifest = await createWorld(deps, {
    operator: url, wallet: publisher, publisher: { key: pub, sign: keySigner(publisher.privateKey) }, renewWindow: RENEW_WINDOW,
    lanes: [{ seqSupply: SEQ_SUPPLY, gen0: SEQ_SUPPLY, treasury: pub, price: 1_000n }],
  });
  writeFileSync(join(evidenceDir, `breeding-world-${runId}.json`), serializeManifest(manifest));
  world = await openWorld(manifest, deps);
  heroArt = compile("hero");
  maxTxWeight = Number((await world.operator.getInfo()).maxTxWeight);
  assert.ok(maxTxWeight > 0);
  lane = await laneCoin(world, 0n);
  a = await player(20_000);
  b = await player(3_000);
  const eggs: { egg: Hero; round: number }[] = [];
  for (const p of [a, a, a, b]) eggs.push(await summoned(p));
  const heroes: Hero[] = [];
  for (const e of eggs) heroes.push(await hatchedGen0(e.egg, e.round));
  [dam1, sire1, dam2, sire2] = heroes as [Hero, Hero, Hero, Hero];
  dam1 = await deposited(a, dam1, 6_000n);
  dam2 = await deposited(a, dam2, 7_000n);
  const script = (fn: string) => world.hero(dam1.serial).vtxoScript.functionByName(fn)?.arkadeScript?.length;
  record("setup", { genesis: manifest.genesis, maxTxWeight, heroes: [dam1, sire1, dam2, sire2].map((h) => h.serial), scriptBytes: { breed: script("breed"), mate: script("mate"), hatchBred: script("hatchBred"), renew: script("renew") } });
});

test("same-owner breeding: the egg takes the lane's next serial with the engine's records, and both parents lose a breed and cool down", async () => {
  bred1 = await bred("same-owner breeding", dam1, sire1, terms(dam1, sire1, 0n));
});

test("a sire of another owner: refused without a stud offer, bred with one, the stud fee paid to the sire's program and the last SEQ unit burned", async () => {
  const bare = A.breed(world, dam2, sire2, lane, terms(dam2, sire2, 0n));
  await refused("a sire of another owner without a stud offer", spend(world, bare.legs, bare.spec), { art: heroArt, c: world.hero(dam2.serial), fn: "breed" },
    "stud offer not expired", bare.legs.map((l) => l.coin), (r) => record("refused without a stud offer", r));
  assert.equal(held(lane, world.assets.seq), 1n);
  bred2 = await bred("stud breeding", dam2, sire2, terms(dam2, sire2, STUD_FEE, b));
  assert.equal(bred2.egg.serial, K.serialOf(0n, SEQ_SUPPLY - 1n));
  assert.equal(held(lane, world.assets.seq), 0n);
  const fee = await coin(url, bred2.arkTxid, 5);
  assert.equal(fee.script, hex.encode(p2tr(sire2.sheet.ownerProgram as Uint8Array)));
  assert.equal(fee.script, hex.encode(p2tr(b.dest.program)));
  assert.equal(BigInt(fee.value), STUD_FEE);
  const received = await waitFor("the sire's owner's wallet lists the stud fee",
    async () => (await b.wallet.getVtxos()).find((v) => v.txid === bred2.arkTxid && v.vout === 5), 30_000);
  record("stud fee", { coin: fee, wallet: received });
});

test("after its round, the bred egg read from the ledger hatches through hatch with no roll passed, into mix's genome and breedsOf's breeds", async () => {
  const listed = (await heroCoins(world)).find((c) => held(c, world.assets.hero) === bred1.egg.serial);
  assert.ok(listed);
  const egg = await readHero(world, listed);
  assert.deepEqual(egg.roll, bred1.egg.roll);
  const sig = await beacon(bred1.round);
  const sent = await measured("hatchBred", A.hatch(world, egg, sig));
  isChild(await readHero(world, await coin(url, sent.arkTxid, 0)), bred1, sig);
});

test("the stud egg renews in a batch with its roll record kept, and the renewed coin reads back with it", async () => {
  const egg = bred2.egg;
  await sleep(Math.max(0, egg.coin.expiresAt! - RENEW_WINDOW + 2 - Number(now())) * 1_000);
  assert.ok(A.dueForRenewal(world, egg.coin, Number(now())), `egg expires at ${egg.coin.expiresAt}, the window is ${RENEW_WINDOW}`);
  const r = A.renewHero(world, egg, keySigner(a.priv));
  const batch = await renewInBatch(world, r.legs, r.packets);
  record("egg renewal", batch);
  assert.ok(batch.commitmentTxid, `batch: ${batch.error} ${JSON.stringify(batch.events)}`);
  const renewed = await waitFor("renewed egg", async () =>
    (await coinsAt(url, [egg.coin.script])).find((c) => !c.isSpent && c.commitmentTxids.includes(batch.commitmentTxid!)), 30_000);
  const kept = await readHero(world, renewed);
  record("renewed egg", { before: egg.coin, renewed, roll: kept.roll });
  assert.ok(renewed.expiresAt! > egg.coin.expiresAt!, `expiresAt ${egg.coin.expiresAt} -> ${renewed.expiresAt}`);
  assert.deepEqual([kept.sheet, kept.state, kept.roll], [egg.sheet, egg.state, egg.roll]);
});

test("the server's loop hatches the bred egg it reads from the ledger", async () => {
  const manifestFile = join(evidenceDir, `breeding-server-world-${runId}.json`);
  writeFileSync(manifestFile, serializeManifest(manifest));
  const server = await start({ manifest: manifestFile, db: join(evidenceDir, `breeding-server-${runId}.db`), port: 0, tickMs: 2_000 });
  try {
    const child = await waitFor("the server hatches the stud egg", async () => {
      const c = (await heroCoins(world)).find((x) => held(x, world.assets.hero) === bred2.egg.serial);
      const h = c && (await readHero(world, c));
      return h?.state.mode === Mode.IDLE && h;
    }, 180_000);
    record("server hatch", { coin: child.coin });
    isChild(child, bred2, await beacon(bred2.round));
  } finally {
    await server.stop();
  }
});

async function player(sats: number): Promise<Player> {
  const wallet = await fundedWallet(sats);
  const program = ArkAddress.decode(await wallet.getAddress()).pkScript.slice(2);
  const dest = { key: schnorr.getPublicKey(wallet.privateKey), program, card: await signCard(world.worldId, program, keySigner(wallet.privateKey)) };
  return { priv: wallet.privateKey, wallet, dest };
}

async function summoned(p: Player) {
  const funding = A.offerFunding(world, p.dest, 0n);
  const offer = await coin(url, await p.wallet.send({ address: funding.address, amount: Number(funding.amount) }), 0);
  const round = A.nextRound(Number(now()));
  const s = A.summon(world, { lane, offer, owner: p.dest, round });
  const { arkTxid } = await spend(world, s.legs, s.spec);
  lane = await coin(url, arkTxid, 1);
  return { egg: await readHero(world, await coin(url, arkTxid, 0)), round };
}

async function hatchedGen0(egg: Hero, round: number): Promise<Hero> {
  const s = A.hatch(world, egg, await beacon(round));
  return readHero(world, await coin(url, (await spend(world, s.legs, s.spec)).arkTxid, 0));
}

async function deposited(p: Player, hero: Hero, amount: bigint): Promise<Hero> {
  const f = A.purseFunding(world, hero, amount);
  const fund = await coin(url, await p.wallet.send({ address: f.address, amount: Number(f.amount) }), 0);
  const notAfter = now() + 600n;
  const sig = schnorr.sign(K.depositDigest({ worldId: world.worldId, serial: hero.serial, seq: hero.state.seq as bigint, notAfter, amount, fund: A.fundOutpoint(world, hero, fund) }), p.priv);
  const s = A.deposit(world, hero, { fund, notAfter, sig });
  const next = await readHero(world, await coin(url, (await spend(world, s.legs, s.spec)).arkTxid, 0));
  assert.equal(BigInt(next.coin.value), BigInt(hero.coin.value) + amount);
  return next;
}

/** Terms the dam's owner, A, signs; with `stud`, that owner's standing offer of the sire. */
function terms(dam: Hero, sire: Hero, studFee: bigint, stud?: Player): A.BreedTerms {
  const t = now(), notAfter = t + 600n, expiry = t + 3_600n, round = A.nextRound(Number(t));
  const fee = manifest.lanes[0]!.breedPrice;
  const sig = schnorr.sign(K.breedDigest({
    worldId: world.worldId, dam: dam.serial, seq: dam.state.seq as bigint, sire: sire.serial, sireSheet: sire.sheet, round: BigInt(round), fee, studFee, notAfter,
  }), a.priv);
  const offer = stud && { expiry, sig: schnorr.sign(K.studDigest({ worldId: world.worldId, serial: sire.serial, epoch: sire.state.epoch as bigint, studFee, expiry }), stud.priv) };
  return { t, round, fee, studFee, notAfter, sig, ...(offer && { stud: offer }) };
}

async function bred(name: string, dam: Hero, sire: Hero, t: A.BreedTerms): Promise<Bred> {
  const seqNow = held(lane, world.assets.seq);
  const sent = await measured(name, A.breed(world, dam, sire, lane, t));
  const read = async (vout: number) => readHero(world, await coin(url, sent.arkTxid, vout));
  const [d, s, egg] = await Promise.all([read(0), read(1), read(2)]);
  lane = await coin(url, sent.arkTxid, 3);
  const serial = K.serialOf(0n, SEQ_SUPPLY - seqNow);
  record(`${name} egg`, { serial: egg.serial, coin: egg.coin, roll: egg.roll });
  assert.equal(egg.serial, serial);
  assert.equal(egg.slot, 2);
  assert.deepEqual(egg.sheet, K.bredEggSheet(serial, dam.sheet, sire.sheet));
  assert.deepEqual(egg.state, K.bredEggState(serial, BigInt(t.round)));
  assert.deepEqual(egg.roll, K.breedRoll(serial, dam.sheet, sire.sheet));
  assert.equal(held(lane, world.assets.seq), seqNow - 1n);
  for (const [before, next] of [[dam, d], [sire, s]] as const) {
    const cooldown = cooldownOf(expressed(before.sheet.genome as Uint8Array, Locus.VITALITY), Number(before.sheet.generation));
    assert.equal(next.state.breedsLeft, (before.state.breedsLeft as bigint) - 1n);
    assert.equal(next.state.fertileAt, t.t + BigInt(cooldown));
    assert.equal(next.roll, undefined);
  }
  assert.equal(BigInt(d.coin.value), BigInt(dam.coin.value) - t.fee - t.studFee - K.CARRIER);
  return { arkTxid: sent.arkTxid, egg, dam, sire, round: t.round };
}

const pedigree = (h: Hero) => ({ serial: h.serial, sire: h.sheet.sire as bigint, dam: h.sheet.dam as bigint });

function isChild(child: Hero, from: Bred, sig: Uint8Array) {
  const generation = Number(from.egg.sheet.generation);
  const kin = kinOf(pedigree(from.dam), pedigree(from.sire));
  const { genome } = mix(hatchSeed(sig, from.egg.serial), from.sire.sheet.genome as Uint8Array, from.dam.sheet.genome as Uint8Array, generation, kin);
  assert.deepEqual(child.sheet, { ...from.egg.sheet, genome });
  assert.deepEqual(child.state, { ...from.egg.state, mode: Mode.IDLE, breedsLeft: BigInt(breedsOf(expressed(genome, Locus.VITALITY), generation)) });
  assert.equal(child.roll, undefined);
}

async function measured(name: string, s: A.Spend) {
  const request = await build(world, s.legs, s.spec);
  record(`${name} request size`, weighed(request.arkTx));
  const sent = await submit(world, request);
  const size = weighed(sent.finalArkTx);
  record(`${name} size`, { arkTxid: sent.arkTxid, ...size, maxTxWeight });
  assert.ok(size.weight <= maxTxWeight, `${name}: weight ${size.weight} over ${maxTxWeight}`);
  return sent;
}

async function beacon(round: number): Promise<Uint8Array> {
  await sleep(Math.max(0, timeOfRound(round, BEACON) + 2 - Number(now())) * 1_000);
  return hex.decode((await waitFor(`drand round ${round}`, () => fetchRound(round).catch(() => undefined), 60_000)).signature);
}
