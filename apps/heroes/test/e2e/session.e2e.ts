import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { after, test } from "node:test";
import { join } from "node:path";
import { schnorr } from "@noble/curves/secp256k1.js";
import { hex } from "@scure/base";
import { ArkAddress, arkade } from "@arkade-os/sdk";
import { BEACON, fetchRound, timeOfRound } from "../../src/beacon.ts";
import { Mode, Roll, Sheet, State, encode, type RecordData } from "@arkade/packet-state";
import riggedArtifact from "../artifacts/rigged.json" with { type: "json" };
import * as A from "../../src/world/actions.ts";
import { signCard, type Destination } from "../../src/world/card.ts";
import { bindVault, issueGenesis, issueTrophy, planManifest } from "../../src/world/genesis.ts";
import * as K from "../../src/world/kernel.ts";
import { coin, held, laneCoin, packetsOf, readHero, type Coin, type Hero } from "../../src/world/ledger.ts";
import { serializeManifest } from "../../src/world/manifest.ts";
import { register, spend } from "../../src/world/tx.ts";
import { MAX_HUNT } from "../../src/world/wilds.ts";
import { openWorld, type Contract, type World } from "../../src/world/world.ts";
import { keySigner, providers } from "../../tools/regtest.ts";
import { compile, refused, type Compiled } from "./lib/ark.ts";
import { evidenceDir, fundedWallet, runId, sleep, stack, waitFor, type FundedWallet } from "./lib/env.ts";

const RENEW_WINDOW = 43_200;
const PRICE = 10_000n;
const url = stack.arkdUrl;
const now = () => BigInt(Math.floor(Date.now() / 1000));
const evidence = new Map<string, unknown>();
const record = (name: string, value: unknown) => {
  evidence.set(name, value);
  writeFileSync(join(evidenceDir, `session-e2e-${runId}.json`), JSON.stringify(Object.fromEntries(evidence), (_k, v: unknown) =>
    typeof v === "bigint" ? v.toString() : v instanceof Uint8Array ? hex.encode(v) : v, 2));
};

let world: World;
let heroArt: Compiled;
let rigged: Contract;
let riggedCoin: Coin;

after(() => {
  record("finishedAt", new Date().toISOString());
  setTimeout(() => process.exit(), 5_000);
});

test("session hook through the operator", async () => {
  const deps = providers(stack);
  const publisher = await fundedWallet(20_000);
  const ownerA = key(), ownerB = key(), other = key();
  const pub = schnorr.getPublicKey(publisher.privateKey);
  const plan = { seqSupply: 10n, gen0: 10n, treasury: ownerA.pub, price: PRICE };
  const lanes = [plan, plan];
  const genesis = await issueGenesis(deps, publisher, pub, lanes);
  const trophy = await issueTrophy(url, await fundedWallet(1_000), 1n);
  const manifest = await planManifest(deps, url, genesis, pub, lanes, RENEW_WINDOW, { trophy, stockWindow: RENEW_WINDOW + 2 * MAX_HUNT });
  world = await openWorld(manifest, deps);
  writeFileSync(join(evidenceDir, `session-world-${runId}.json`), serializeManifest(manifest));
  heroArt = compile("hero");
  assert.ok(arkade.isCompilerArtifact(riggedArtifact));
  rigged = world.client.contract(arkade.programFromArtifact(riggedArtifact), {});
  const bind = async (vout: number, script: Uint8Array) => {
    const { legs, spec } = bindVault(world, await coin(url, genesis, vout), script, keySigner(publisher.privateKey));
    return coin(url, (await spend(world, legs, spec)).arkTxid, 0);
  };
  await bind(0, world.lane(0n).pkScript);
  const reserve = await bind(1, rigged.pkScript);

  const payer = await fundedWallet(60_000);
  riggedCoin = await coin(url, await payer.send({ address: rigged.address, amount: 2_000 }), 0);
  assert.equal(riggedCoin.script, hex.encode(rigged.pkScript));
  const program = ArkAddress.decode(await payer.getAddress()).pkScript.slice(2);
  const aDest = await destination(ownerA, program), bDest = await destination(ownerB, program);
  const nextDest = await destination(other, program);
  const [solo, acceptor, fresh] = await hatchHeroes(payer, aDest, bDest, reserve);
  assert.ok(solo && acceptor && fresh);
  record("scripts", Object.fromEntries(["enter", "engage", "follow", "obey", "abort"].map((fn) => {
    const script = world.hero(solo.serial).vtxoScript.functionByName(fn)?.arkadeScript;
    assert.ok(script, fn);
    assert.deepEqual(world.hero(acceptor.serial).vtxoScript.functionByName(fn)?.arkadeScript, script);
    return [fn, { bytes: script.length, hex: hex.encode(script) }];
  })));

  const terms: K.SessionTerms = {
    module: rigged.pkScript.slice(2), stake: 0n, death: 0n, energy: 2n, length: 180n, terms: ownerA.pub,
  };
  const notAfter = now() + 3600n;
  const entry = (hero: Hero, signer: Key, terms: K.SessionTerms) => ({
    ...terms, t: now(), notAfter,
    sig: schnorr.sign(K.enterDigest({ ...terms, worldId: world.worldId, serial: hero.serial, seq: hero.state.seq as bigint, notAfter }), signer.priv),
  });

  await expectRefused("entry signed by another key", A.enter(world, solo, entry(solo, other, terms)), 0, "owner signed the entry");
  const highStake = { ...terms, stake: BigInt(solo.coin.value) - K.CARRIER + 1n };
  const highStakeEntry = entry(solo, ownerA, highStake);
  await expectRefused("stake above the purse", entryWitness(A.enter(world, solo, entry(solo, ownerA, terms)), 3, highStakeEntry.stake, highStakeEntry.sig), 0, "purse holds the stake");
  const long = now();
  const late = { ...terms, length: BigInt(solo.coin.expiresAt! - RENEW_WINDOW) - K.MAX_SESSION - long + 1n };
  await expectRefused("entry reaches the renewal window", A.enter(world, solo, { ...entry(solo, ownerA, late), t: long }), 0, "session ends before the renewal window");

  const signed = entry(solo, ownerA, terms);
  const entered = await operate("solo entry", A.enter(world, solo, signed), [0]);
  const active = entered[0]!;
  const nonce = (solo.state.sessionNonce as bigint) + 1n;
  const next = K.entered(solo.state, {
    ...signed, value: BigInt(solo.coin.value), seq: (solo.state.seq as bigint) + 1n,
    sessionNonce: nonce, sessionId: K.sessionId(solo.serial, nonce), partner: 0n,
  });
  assert.deepEqual(active.sheet, solo.sheet);
  assert.deepEqual(active.state, next);
  const rolled = { ...K.entryRoll(active.serial, 0, terms.terms), stage: 1n };
  const kept = () => moduleStep([{ hero: active }], [rolled]);
  const low = kept();
  const belowFloor = low.spec.outputs.map((output, i) => ({ ...output, amount: output.amount + (i === 0 ? 1n : -1n) }));
  await expectRefused("hero output below the floor", { ...low, spec: { ...low.spec, outputs: belowFloor } }, 1, "value not below floor");
  await expectRefused("module changes the owner", replacePacket(kept(), Sheet.type, encode(Sheet, { ...active.sheet, ownerKey: other.pub })), 1, "sheet identical");
  await expectRefused("module raises experience", replacePacket(kept(), State.type, encode(State, { ...active.state, xp: (active.state.xp as bigint) + 1n })), 1, "state identical or cleared");
  await expectRefused("module writes a stage-zero roll", replacePacket(kept(), Roll.type, encode(Roll, K.entryRoll(active.serial, 0, terms.terms))), 1, "roll stage is not entry");

  const [stillActive] = await operate("solo keeps the state", kept(), [1]);
  assert.ok(stillActive);
  assert.deepEqual(stillActive.state, active.state);
  assert.deepEqual((await packetsOf(url, stillActive.coin.txid))[Roll.type], encode(Roll, rolled));
  const [cleared] = await operate("solo clears the state", moduleStep([{ hero: stillActive, clear: true }]), [1]);
  assert.ok(cleared);
  assert.deepEqual(cleared.state, K.cleared(stillActive.state));
  await expectRefused("same signed entry on the cleared coin", A.enter(world, cleared, { ...signed, t: now() }), 0, "owner signed the entry");

  const ownerSig = schnorr.sign(K.transferDigest({
    worldId: world.worldId, serial: cleared.serial, seq: cleared.state.seq as bigint,
    newKey: nextDest.key, newProgram: nextDest.program, notAfter,
  }), ownerA.priv);
  const [transferred] = await operate("transfer after clearing", A.transfer(world, cleared, { to: nextDest, notAfter, ownerSig }), [0]);
  assert.ok(transferred);
  assert.deepEqual(transferred.sheet.ownerKey, other.pub);

  const short = entry(transferred, other, { ...terms, length: 12n });
  const [shortActive] = await operate("short entry", A.enter(world, transferred, short), [0]);
  assert.ok(shortActive);
  const abort = A.abort(world, shortActive);
  assert.ok(abort.legs.every((leg) => leg.signer === undefined));
  await expectRefused("abort before the deadline", abort, 0, "deadline passed or renewal due");
  await sleep(Math.max(0, Number((shortActive.state.sessionExpiry as bigint) + 1n - now()) * 1_000));
  const [orderer] = await operate("abort after the deadline", abort, [0]);
  assert.ok(orderer);
  assert.deepEqual(orderer.state, K.cleared(shortActive.state));

  const pairTerms = { ...terms, terms: ownerB.pub };
  const orderNonce = (orderer.state.sessionNonce as bigint) + 1n;
  const orderDigest = K.orderDigest({
    ...pairTerms, worldId: world.worldId, serial: orderer.serial, epoch: orderer.state.epoch as bigint, nonce: orderNonce, expiry: notAfter,
  });
  const pair = { ...pairTerms, nonce: orderNonce, expiry: notAfter, orderSig: schnorr.sign(orderDigest, other.priv) };
  const accept = (lead: Hero, follower: Hero, signer: Key, digest: Uint8Array) => ({
    acceptTerms: other.pub, acceptNotAfter: notAfter,
    acceptSig: schnorr.sign(K.acceptDigest({
      worldId: world.worldId, serial: follower.serial, seq: follower.state.seq as bigint, orderDigest: digest,
      acceptTerms: other.pub, ordererSheet: lead.sheet, ordererState: lead.state, acceptNotAfter: notAfter,
    }), signer.priv),
  });

  await expectRefused("acceptance signed by another key", A.engage(world, orderer, acceptor, { ...pair, t: now(), ...accept(orderer, acceptor, ownerA, orderDigest) }), 0, "acceptor signed the acceptance");
  const [busy] = await operate("acceptor enters a solo session", A.enter(world, acceptor, entry(acceptor, ownerB, terms)), [0]);
  assert.ok(busy);
  const busyAsIdle = { ...busy, state: K.cleared(busy.state) };
  await expectRefused("busy acceptor", A.engage(world, orderer, busyAsIdle, { ...pair, t: now(), ...accept(orderer, busy, ownerB, orderDigest) }), 0, "hero idle");
  const [idleAcceptor] = await operate("acceptor leaves the solo session", moduleStep([{ hero: busy, clear: true }]), [1]);
  assert.ok(idleAcceptor);

  const [a, b] = await operate("pair entry", A.engage(world, orderer, idleAcceptor, { ...pair, t: now(), ...accept(orderer, idleAcceptor, ownerB, orderDigest) }), [0, 1]);
  assert.ok(a && b);
  assert.equal(a.state.partner, b.serial);
  assert.equal(b.state.partner, a.serial);
  assert.deepEqual(a.state.sessionId, b.state.sessionId);
  assert.equal(a.state.mode, Mode.SESSION);
  assert.equal(b.state.mode, Mode.SESSION);
  const [aCleared, bCleared] = await operate("pair clears both states", moduleStep([{ hero: a, clear: true }, { hero: b, clear: true }]), [1, 2]);
  assert.ok(aCleared && bCleared);
  assert.deepEqual(aCleared.state, K.cleared(a.state));
  assert.deepEqual(bCleared.state, K.cleared(b.state));

  const staleAsFresh = { ...aCleared, state: { ...aCleared.state, sessionNonce: orderNonce - 1n } };
  await expectRefused("same signed order on the cleared pair", A.engage(world, staleAsFresh, bCleared, {
    ...pair, t: now(), ...accept(aCleared, bCleared, ownerB, orderDigest),
  }), 0, "order nonce fresh");

  const renew = A.renewHero(world, fresh, keySigner(ownerB.priv));
  assert.ok(BigInt(fresh.coin.expiresAt! - RENEW_WINDOW) > now());
  await refused("renewal before the window", register(world, renew.legs, renew.packets),
    { art: heroArt, c: world.hero(fresh.serial), fn: "renew" }, /requireRenewal\(renewWindow\)|checkTime\(this\.expiry - renewWindow\)/,
    [fresh.coin], (r) => record("renewal before the window", r));
});

const key = () => {
  const priv = schnorr.utils.randomSecretKey();
  return { priv, pub: schnorr.getPublicKey(priv) };
};
type Key = ReturnType<typeof key>;

const destination = async (owner: Key, program: Uint8Array): Promise<Destination> =>
  ({ key: owner.pub, program, card: await signCard(world.worldId, program, keySigner(owner.priv)) });

async function hatchHeroes(payer: FundedWallet, solo: Destination, acceptor: Destination, reserve: Coin): Promise<Hero[]> {
  const offers: Coin[] = [];
  for (let i = 0; i < 2; i++) {
    const funding = A.offerFunding(world, acceptor, 0n);
    offers.push(await coin(url, await payer.send({ address: funding.address, amount: Number(funding.amount) }), 0));
  }
  let lane = await laneCoin(world, 0n);
  const round = A.nextRound(Number(now()));
  const eggs = [await mintWithPurse(reserve, solo, round)];
  for (const offer of offers) {
    const summon = A.summon(world, { lane, offer, owner: acceptor, round });
    const { arkTxid } = await spend(world, summon.legs, summon.spec);
    eggs.push(await readHero(world, await coin(url, arkTxid, 0)));
    lane = await coin(url, arkTxid, 1);
  }
  await sleep(Math.max(0, timeOfRound(round, BEACON) + 2 - Number(now())) * 1_000);
  const beacon = await waitFor(`drand round ${round}`, () => fetchRound(round).catch(() => undefined), 60_000);
  const signature = hex.decode(beacon.signature);
  const heroes: Hero[] = [];
  for (const egg of eggs) {
    const hatch = A.hatch(world, egg, signature);
    const { arkTxid } = await spend(world, hatch.legs, hatch.spec);
    heroes.push(await readHero(world, await coin(url, arkTxid, 0)));
  }
  return heroes;
}

async function mintWithPurse(reserve: Coin, owner: Destination, round: number): Promise<Hero> {
  const serial = K.serialOf(1n, 0n);
  // The below-floor output still needs to satisfy the operator's dust minimum.
  const value = 1_000n;
  const ids = world.assets;
  const { arkTxid } = await spend(world, [{ coin: reserve, contract: rigged, fn: "step" }], {
    outputs: [{ script: world.heroScript(serial), amount: value }, { script: world.lane(1n).pkScript, amount: BigInt(reserve.value) - value }],
    assets: [
      { assetId: ids.hero, inputs: [], outputs: [{ vout: 0, amount: serial }] },
      ...[ids.heroCtrl, ids.seq, ids.gen0].map((assetId) => ({
        assetId, inputs: [{ vin: 0, amount: held(reserve, assetId) }],
        outputs: [{ vout: 1, amount: held(reserve, assetId) - (assetId === ids.heroCtrl ? 0n : 1n) }],
      })),
    ],
    packets: { [Sheet.type]: encode(Sheet, K.eggSheet(serial, owner.key, owner.program)), [State.type]: encode(State, K.eggState(serial, BigInt(round))) },
  });
  return readHero(world, await coin(url, arkTxid, 0));
}

function moduleStep(heroes: readonly { hero: Hero; clear?: boolean }[], rolls?: readonly RecordData[]): A.Spend {
  return A.moduleStep(world, { coin: riggedCoin, contract: rigged, fn: "step" },
    { outputs: [{ script: rigged.pkScript, amount: BigInt(riggedCoin.value) }] }, heroes, rolls);
}

function replacePacket(s: A.Spend, type: number, bytes: Uint8Array): A.Spend {
  return { ...s, spec: { ...s.spec, packets: { ...s.spec.packets, [type]: bytes } } };
}

function entryWitness(s: A.Spend, index: number, value: bigint, sig: Uint8Array): A.Spend {
  const leg = s.legs[0]!;
  const args = [...leg.args!];
  args[index] = value;
  args[args.length - 1] = sig;
  return { ...s, legs: [{ ...leg, args }] };
}

const expectRefused = (name: string, s: A.Spend, vin: number, expect: string) => {
  const leg = s.legs[vin]!;
  return refused(name, spend(world, s.legs, s.spec), { art: heroArt, c: leg.contract, fn: leg.fn }, expect,
    s.legs.map((l) => l.coin), (r) => record(name, r));
};

async function operate(name: string, s: A.Spend, heroVouts: readonly number[]) {
  const inputs = await Promise.all(s.legs.map(({ coin: c }) => coin(url, c.txid, c.vout)));
  const { arkTxid } = await spend(world, s.legs, s.spec);
  const outputs = await Promise.all(s.spec.outputs.map((_o, vout) => coin(url, arkTxid, vout)));
  const expiry = (c: Coin) => ({ txid: c.txid, vout: c.vout, expiresAt: c.expiresAt });
  record(name, { arkTxid, inputs: inputs.map(expiry), outputs: outputs.map(expiry) });
  assert.ok(inputs.every((c) => Number.isSafeInteger(c.expiresAt) && c.expiresAt! > Number(now())));
  assert.deepEqual(outputs.map((c) => c.expiresAt), outputs.map(() => Math.min(...inputs.map((c) => c.expiresAt!))));
  if (s.legs[0]?.contract === rigged) riggedCoin = outputs[0]!;
  return Promise.all(heroVouts.map((vout) => readHero(world, outputs[vout]!)));
}
