import { test, after } from "node:test";
import assert from "node:assert/strict";
import { hex } from "@scure/base";
import { schnorr } from "@noble/curves/secp256k1.js";
import { ArkAddress, Extension } from "@arkade-os/sdk";
import { Sheet, State, decode, encode, type RecordData } from "@arkade/packet-state";
import { BEACON, fetchRound, roundAt, timeOfRound } from "../../src/beacon.ts";
import * as K from "../../src/world/kernel.ts";
import { COMMON } from "../../src/engine/genome.ts";
import { heroOutput, p2tr } from "../../src/world/address.ts";
import * as A from "../../src/world/actions.ts";
import { audit } from "../../src/world/audit.ts";
import { signCard, type Destination } from "../../src/world/card.ts";
import { VAULT_SATS, bindVault, issueGenesis, issueTrophy, planManifest, type LanePlan } from "../../src/world/genesis.ts";
import { MAX_HUNT } from "../../src/world/wilds.ts";
import { assetsOf, coin, coinAt, coinsAt, heroCoins, heroesOf, held, holders, laneCoin, packetsOf, readHero, virtualTx, type Coin, type Hero } from "../../src/world/ledger.ts";
import { SIG, build, register, renewInBatch, spend, submit, type Spec } from "../../src/world/tx.ts";
import { assetIds, connect, openWorld, type Deps, type World } from "../../src/world/world.ts";
import { keySigner, providers } from "../../tools/regtest.ts";
import { evidence, fundedWallet, saveEvidence, sleep, stack, waitFor, type FundedWallet } from "./lib/env.ts";
import { compile, refusal, refused as checkRefused, weighed, type Compiled } from "./lib/ark.ts";

const SEQ_SUPPLY = 50n;
const PRICE = 10_000n;
const OFFER_SATS = PRICE + K.CARRIER;
const url = stack.arkdUrl;

const key = () => {
  const priv = crypto.getRandomValues(new Uint8Array(32));
  return { priv, pub: schnorr.getPublicKey(priv), sign: keySigner(priv) };
};
type Key = ReturnType<typeof key>;
const now = () => Math.floor(Date.now() / 1000);

interface Step { refusals: Record<string, unknown>; [k: string]: unknown }
const steps = new Map<string, Step>();
const step = (name: string): Step => {
  let s = steps.get(name);
  if (!s) {
    s = { refusals: {} };
    steps.set(name, s);
    evidence[name] = s;
  }
  return s;
};

const publisher = key(), buyer = key(), receiver = key(), receiver2 = key(), stranger = key();
const treasury = key().pub;
const receiverProgram = key().pub, receiver2Program = key().pub;
const plan: LanePlan = { seqSupply: SEQ_SUPPLY, gen0: 20n, treasury, price: PRICE };

let deps: Deps;
let arts: { vault: Compiled; lane: Compiled; hero: Compiled; offer: Compiled };
let pubWallet: FundedWallet, buyerWallet: FundedWallet;
let buyerProgram: Uint8Array;
let buyerDest: Destination;
let genesis: string;
let world: World;
let vaultCoin: Coin, laneC: Coin, eggCoin: Coin;
let hero: Hero;
let round = 0;
const serial1 = K.serialOf(0n, 0n);

after(() => {
  evidence.finishedAt = new Date().toISOString();
  saveEvidence();
  setTimeout(() => process.exit(), 5_000);
});

async function refused(stepName: string, arm: string, p: Promise<unknown>, at: { art: Compiled; fn: string; c: World["vault"] }, expect: string | RegExp, inputs: Coin[]) {
  return checkRefused(arm, p, at, expect, inputs, (result) => {
    step(stepName).refusals[arm] = result;
    saveEvidence();
  });
}

async function layout(txid: string) {
  const tx = await virtualTx(url, txid);
  return Array.from({ length: tx.outputsLength }, (_, i) => {
    const o = tx.getOutput(i);
    const s = o.script!;
    return { vout: i, amount: Number(o.amount), kind: Extension.isExtension(s) ? "extension" : hex.encode(s) === "51024e73" ? "anchor" : "output", script: hex.encode(s).slice(0, 80) };
  });
}

const go = (s: A.Spend) => spend(world, s.legs, s.spec);
const records = (rec: { sheet: RecordData; state: RecordData }) => ({ sheet: hex.encode(encode(Sheet, rec.sheet)), state: hex.encode(encode(State, rec.state)) });
const recordsOf = (h: Hero) => records(h);
const seqOf = (h: Hero) => {
  const s = h.state.seq;
  if (typeof s !== "bigint") throw new Error("seq is not an int");
  return s;
};
const dest = async (k: Key, program: Uint8Array): Promise<Destination> => ({ key: k.pub, program, card: await signCard(world.worldId, program, k.sign) });

test("a. genesis issues HERO_CTRL, SEQ and GEN0 onto a vault coin and HERO under HERO_CTRL", async () => {
  arts = { vault: compile("genesis_vault"), lane: compile("mint_lane"), hero: compile("hero"), offer: compile("offer") };
  deps = { ...providers(stack), programs: { vault: arts.vault.program, lane: arts.lane.program, hero: arts.hero.program, offer: arts.offer.program } };
  pubWallet = await fundedWallet(20_000);
  buyerWallet = await fundedWallet(60_000);
  buyerProgram = ArkAddress.decode(await buyerWallet.getAddress()).pkScript.slice(2);

  genesis = await issueGenesis(deps, pubWallet, publisher.pub, [plan]);
  const ids = assetIds(genesis);
  vaultCoin = await coin(url, genesis, 0);
  const change = await coin(url, genesis, 1);
  step("a").accepted = { genesis, worldId: genesis, ids, vault: vaultCoin, change, layout: await layout(genesis) };
  saveEvidence();
  const vaultScript = (await connect(deps)).contract(arts.vault.program, { publisherKey: publisher.pub }).pkScript;
  assert.equal(vaultCoin.script, hex.encode(vaultScript));
  assert.equal(BigInt(vaultCoin.value), VAULT_SATS);
  assert.deepEqual(assetsOf(vaultCoin), { [ids.heroCtrl]: 1n, [ids.seq]: SEQ_SUPPLY, [ids.gen0]: plan.gen0 });
  assert.deepEqual(assetsOf(change), { [ids.hero]: 1n });
  const heroInfo = (await (await fetch(`${url}/v1/indexer/asset/${ids.hero}`)).json()) as { controlAsset?: string };
  assert.equal(heroInfo.controlAsset, ids.heroCtrl);
});

test("b. the world opens on its manifest, and the lane constants give each serial's address", async () => {
  const trophy = await issueTrophy(url, await fundedWallet(1_000), 1n);
  const manifest = await planManifest(deps, url, genesis, publisher.pub, [plan], 86_400, { trophy, stockWindow: 86_400 + 2 * MAX_HUNT });
  world = await openWorld(manifest, deps);
  const heroC = world.hero(serial1);
  assert.equal(hex.encode(world.heroScript(serial1)), hex.encode(heroC.pkScript));
  assert.notEqual(hex.encode(world.heroScript(serial1 + 1n)), hex.encode(heroC.pkScript));
  for (const s of [serial1 + 1n, K.serialOf(1n, 7n), K.serialOf(0n, 49n)]) assert.equal(hex.encode(world.hero(s).pkScript), hex.encode(world.heroScript(s)));
  assert.equal(hex.encode(world.vault.pkScript), vaultCoin.script);
  const laneScript = world.lane(0n);
  step("b").accepted = {
    manifest, heroScript: hex.encode(heroC.pkScript), laneScript: hex.encode(laneScript.pkScript),
    offerScript: hex.encode(world.offer(buyer.pub, buyerProgram).pkScript), constants: world.heroConstants,
    scriptBytes: Object.fromEntries(["act", "hatch", "renew", "pending"].map((f) => [f, heroC.vtxoScript.functionByName(f)!.arkadeScript!.length])),
    laneSummonBytes: laneScript.vtxoScript.functionByName("summon")!.arkadeScript!.length,
  };
  saveEvidence();
});

test("c. bind moves the vault whole to the lane, and refuses a bind that also reissues HERO", async () => {
  const { legs, spec } = bindVault(world, vaultCoin, world.lane(0n).pkScript, publisher.sign);
  const reissue: Spec = { ...spec, assets: [...(spec.assets ?? []), { assetId: world.assets.hero, inputs: [], outputs: [{ vout: 0, amount: 1n }] }] };
  await refused("c", "bindAndReissueHero", spend(world, legs, reissue), { art: arts.vault, c: world.vault, fn: "bind" }, "value and assets kept", [vaultCoin]);
  const r = await spend(world, legs, spec);
  laneC = await coin(url, r.arkTxid, 0);
  step("c").accepted = { bind: r.arkTxid, lane: laneC, layout: await layout(r.arkTxid), size: weighed(r.finalArkTx) };
  saveEvidence();
  assert.equal(laneC.script, hex.encode(world.lane(0n).pkScript));
  assert.equal(BigInt(laneC.value), VAULT_SATS);
  assert.deepEqual(assetsOf(laneC), { [world.assets.heroCtrl]: 1n, [world.assets.seq]: SEQ_SUPPLY, [world.assets.gen0]: plan.gen0 });
  assert.equal((await coinAt(url, vaultCoin.txid, vaultCoin.vout))?.isSpent, true);
  assert.equal((await laneCoin(world, 0n)).txid, laneC.txid);
});

async function newOffer(): Promise<Coin> {
  const f = A.offerFunding(world, buyerDest, 0n);
  assert.equal(f.amount, OFFER_SATS);
  const txid = await buyerWallet.send({ address: f.address, amount: Number(f.amount) });
  const script = hex.encode(world.offer(buyer.pub, buyerProgram).pkScript);
  return waitFor(`offer ${txid}`, async () => (await coinsAt(url, [script])).find((c) => c.txid === txid && !c.isSpent), 20_000);
}
let offerCoin: Coin;

test("d. the buyer funds an offer of price + 330", async () => {
  buyerDest = await dest(buyer, buyerProgram);
  offerCoin = await newOffer();
  step("d").accepted = { offer: offerCoin };
  saveEvidence();
  assert.equal(BigInt(offerCoin.value), OFFER_SATS);
});

// The offer's own script passes here: what refuses is the operator, which lets only the control asset's holder mint.
test("d2. a funded offer cannot be taken by a mint that has no lane", async () => {
  const thief = world.offer(stranger.pub, buyerProgram);
  const txid = await buyerWallet.send({ address: thief.address, amount: 1_000 });
  const lead = await waitFor(`coin ${txid}`, async () => (await coinsAt(url, [hex.encode(thief.pkScript)])).find((c) => c.txid === txid && !c.isSpent), 20_000);
  const mine = p2tr(stranger.pub);
  const msg = await refusal(spend(world,
    [{ coin: lead, contract: thief, fn: "cancel", args: [SIG], signer: stranger.sign }, { coin: offerCoin, contract: world.offer(buyer.pub, buyerProgram), fn: "summon", args: [] }],
    {
      outputs: [{ script: mine, amount: K.CARRIER }, { script: mine, amount: BigInt(lead.value) }, { script: mine, amount: PRICE }],
      assets: [{ assetId: world.assets.hero, inputs: [], outputs: [{ vout: 0, amount: serial1 }] }],
      packets: { 72: encode(Sheet, K.eggSheet(serial1, buyer.pub, buyerProgram)) },
    }));
  step("d2").refusals.mintWithoutLane = { msg };
  saveEvidence();
  assert.match(msg, /control asset/);
  for (const c of [lead, offerCoin]) assert.equal((await coinAt(url, c.txid, c.vout))?.isSpent, false, `${c.txid}:${c.vout} was spent`);
});

async function summon(stepName: string, lane: Coin, offer: Coin, serial: bigint) {
  const at = { art: arts.lane, c: world.lane(0n), fn: "summon" };
  const plan = (o: { owner?: Destination; round?: number }) =>
    A.summon(world, { lane, offer, owner: o.owner ?? buyerDest, round: o.round ?? A.nextRound(now()) });
  if (stepName === "e") {
    const s = plan({});
    const wrong = heroOutput(world.heroConstants, serial + 1n);
    const laneLeg = s.legs[0]!;
    const toNext = spend(world, [{ ...laneLeg, args: (laneLeg.args ?? []).map((a, i) => (i === 1 ? wrong.parity : a)) }, s.legs[1]!],
      { ...s.spec, outputs: s.spec.outputs.map((o, i) => (i === 0 ? { ...o, script: wrong.pkScript } : o)) });
    await refused(stepName, "eggToNextSerialsAddress", toNext, at, "the address of this serial", [lane, offer]);
    const strangerCard = { ...buyerDest, card: await signCard(world.worldId, buyerProgram, stranger.sign) };
    await refused(stepName, "cardSignedByAnotherKey", go(plan({ owner: strangerCard })), at, "owner's payout card", [lane, offer]);
    await refused(stepName, "roundInThePast", go(plan({ round: roundAt(now(), BEACON) - 10 })), at, "round too near", [lane, offer]);
  }
  const r = A.nextRound(now());
  const s = plan({ round: r });
  const req = await build(world, s.legs, s.spec);
  const leadAtSubmit = timeOfRound(r, BEACON) - now();
  const sent = await submit(world, req);
  const egg = await coin(url, sent.arkTxid, 0);
  const next = await coin(url, sent.arkTxid, 1);
  const paid = await coin(url, sent.arkTxid, 2);
  step(stepName).accepted = { summon: sent.arkTxid, round: r, leadAtSubmit, egg, lane: next, treasury: paid, layout: await layout(sent.arkTxid), size: weighed(sent.finalArkTx) };
  saveEvidence();
  const hero = world.assets.hero, seq = world.assets.seq, gen0 = world.assets.gen0;
  assert.equal(egg.script, hex.encode(world.heroScript(serial)));
  assert.equal(BigInt(egg.value), K.CARRIER);
  assert.deepEqual(assetsOf(egg), { [hero]: serial });
  assert.ok((await coinsAt(url, [egg.script])).some((c) => c.txid === egg.txid && !c.isSpent), "the indexer lists the egg at its serial's address");
  assert.equal(next.script, lane.script);
  assert.equal(next.value, lane.value);
  assert.deepEqual(assetsOf(next), { [world.assets.heroCtrl]: 1n, [seq]: held(lane, seq) - 1n, [gen0]: held(lane, gen0) - 1n });
  assert.equal(paid.script, hex.encode(p2tr(treasury)));
  assert.equal(BigInt(paid.value), PRICE);
  const pk = await packetsOf(url, sent.arkTxid);
  assert.equal(hex.encode(pk[72]!), hex.encode(encode(Sheet, K.eggSheet(serial, buyer.pub, buyerProgram))));
  assert.equal(hex.encode(pk[73]!), hex.encode(encode(State, K.eggState(serial, BigInt(r)))));
  return { egg, next, r };
}

test("e. summon mints the egg at its serial's address and refuses a wrong address, card or round", async () => {
  const s = await summon("e", laneC, offerCoin, serial1);
  eggCoin = s.egg;
  laneC = s.next;
  round = s.r;
});

async function beaconSig(r: number) {
  await sleep(Math.max(0, (timeOfRound(r, BEACON) + 2 - now()) * 1000));
  const b = await waitFor(`drand round ${r}`, () => fetchRound(r).catch(() => undefined), 60_000);
  return hex.decode(b.signature);
}

test("f. hatch verifies the pinned round's beacon and writes the genome", async () => {
  const egg = await readHero(world, eggCoin);
  assert.equal(egg.slot, 0);
  assert.deepEqual(recordsOf(egg), records({ sheet: K.eggSheet(serial1, buyer.pub, buyerProgram), state: K.eggState(serial1, BigInt(round)) }));
  const sig = await beaconSig(round);
  const other = await beaconSig(round - 1);
  const at = { art: arts.hero, c: world.hero(serial1), fn: "hatch" };
  await refused("f", "anotherRoundsSignature", go(A.hatch(world, egg, other)), at, /ecPairing|verify/, [eggCoin]);
  const h = K.hatched(egg.sheet, egg.state, sig);
  const ok = A.hatch(world, egg, sig);
  const zeroRound: Spec = { ...ok.spec, packets: { ...ok.spec.packets, 73: encode(State, { ...h.state, modeRound: 0n }) } };
  await refused("f", "roundZeroed", spend(world, ok.legs, zeroRound), at, "state", [eggCoin]);
  const sent = await go(ok);
  const heroCoin = await coin(url, sent.arkTxid, 0);
  const pk = await packetsOf(url, sent.arkTxid);
  step("f").accepted = { hatch: sent.arkTxid, round, hero: heroCoin, layout: await layout(sent.arkTxid), size: weighed(sent.finalArkTx), hatchScriptBytes: world.hero(serial1).vtxoScript.functionByName("hatch")!.arkadeScript!.length };
  saveEvidence();
  assert.equal(hex.encode(pk[72]!), hex.encode(encode(Sheet, h.sheet)));
  assert.equal(hex.encode(pk[73]!), hex.encode(encode(State, h.state)));
  assert.equal(decode(State, pk[73]!).modeRound, BigInt(round));
  const genome = decode(Sheet, pk[72]!).genome;
  assert.ok(genome instanceof Uint8Array);
  assert.ok(genome.every((b) => b < COMMON), `genome ${hex.encode(genome)}`);
  assert.equal(heroCoin.script, eggCoin.script);
  assert.equal(heroCoin.value, eggCoin.value);
  assert.deepEqual(assetsOf(heroCoin), { [world.assets.hero]: serial1 });
  hero = await readHero(world, heroCoin);
  assert.deepEqual(recordsOf(hero), records(h));
});

const ownerSig = (h: Hero, owner: Key, to: { key: Uint8Array; program: Uint8Array }, notAfter: bigint) =>
  schnorr.sign(A.transferDigest({ worldId: world.worldId, serial: h.serial, seq: seqOf(h), newKey: to.key, newProgram: to.program, notAfter }), owner.priv);

test("g. transfer moves the hero on the owner's signature; a replay and a re-pointed signature are refused", async () => {
  const at = { art: arts.hero, c: world.hero(serial1), fn: "act" };
  const notAfter = BigInt(now() + 3600);
  const to = await dest(receiver, receiverProgram);
  const to2 = await dest(receiver2, receiver2Program);
  const sigForReceiver = ownerSig(hero, buyer, to, notAfter);
  await refused("g", "ownerSignatureForAnotherReceiver", go(A.transfer(world, hero, { to: to2, notAfter, ownerSig: sigForReceiver })), at, "owner signed the transfer", [hero.coin]);
  const s = A.transfer(world, hero, { to, notAfter, ownerSig: sigForReceiver });
  const req = await build(world, s.legs, s.spec);
  const sent = await submit(world, req);
  const next = await coin(url, sent.arkTxid, 0);
  const pk = await packetsOf(url, sent.arkTxid);
  const t = K.transferred(hero.sheet, hero.state, receiver.pub, receiverProgram);
  assert.equal(hex.encode(pk[72]!), hex.encode(encode(Sheet, t.sheet)));
  assert.equal(hex.encode(pk[73]!), hex.encode(encode(State, t.state)));
  assert.equal(next.script, hero.coin.script);
  assert.deepEqual(assetsOf(next), { [world.assets.hero]: serial1 });
  const again = await refusal(submit(world, req));
  step("g").refusals.sameTransactionAgain = { msg: again };
  const moved = await readHero(world, next);
  assert.deepEqual(recordsOf(moved), records(t));
  await refused("g", "sameSignedTransferOnTheNewCoin", go(A.transfer(world, moved, { to, notAfter, ownerSig: sigForReceiver })), at, "owner signed the transfer", [next]);
  step("g").accepted = { transfer: sent.arkTxid, hero: next, layout: await layout(sent.arkTxid), size: weighed(sent.finalArkTx) };
  saveEvidence();
  hero = moved;
});

test("h. the owner renews the hero in a batch; a renewal signed by another key is refused; the renewed hero transfers again", async () => {
  const at = { art: arts.hero, c: world.hero(serial1), fn: "renew" };
  const as = (k: Key) => A.renewHero(world, hero, k.sign);
  await refused("h", "previousOwner", register(world, as(buyer).legs, as(buyer).packets), at, "owner", [hero.coin]);
  await refused("h", "stranger", register(world, as(stranger).legs, as(stranger).packets), at, "owner", [hero.coin]);
  const b = await renewInBatch(world, as(receiver).legs, as(receiver).packets);
  step("h").batch = b;
  saveEvidence();
  assert.ok(b.commitmentTxid, `batch: ${b.error} ${JSON.stringify(b.events)}`);
  const renewed = await waitFor("renewed hero", async () => (await coinsAt(url, [hero.coin.script])).find((c) => !c.isSpent && c.commitmentTxids.includes(b.commitmentTxid!)), 30_000);
  step("h").accepted = { commitment: b.commitmentTxid, renewed, before: hero.coin, leafLayout: await layout(renewed.txid) };
  saveEvidence();
  assert.equal(renewed.script, hero.coin.script);
  assert.equal(renewed.value, hero.coin.value);
  assert.deepEqual(assetsOf(renewed), { [world.assets.hero]: serial1 });
  assert.ok(renewed.expiresAt! > hero.coin.expiresAt!, `expiresAt ${hero.coin.expiresAt} -> ${renewed.expiresAt}`);
  const kept = await readHero(world, renewed);
  assert.equal(kept.slot, renewed.vout);
  assert.deepEqual(recordsOf(kept), recordsOf(hero));

  const notAfter = BigInt(now() + 3600);
  const to2 = await dest(receiver2, receiver2Program);
  const sent = await go(A.transfer(world, kept, { to: to2, notAfter, ownerSig: ownerSig(kept, receiver, to2, notAfter) }));
  const next = await coin(url, sent.arkTxid, 0);
  const pk = await packetsOf(url, sent.arkTxid);
  step("h").secondTransfer = { transfer: sent.arkTxid, hero: next, size: weighed(sent.finalArkTx) };
  saveEvidence();
  const t = K.transferred(kept.sheet, kept.state, receiver2.pub, receiver2Program);
  assert.equal(hex.encode(pk[72]!), hex.encode(encode(Sheet, t.sheet)));
  assert.equal(hex.encode(pk[73]!), hex.encode(encode(State, t.state)));
  assert.deepEqual(assetsOf(next), { [world.assets.hero]: serial1 });
  hero = await readHero(world, next);
});

test("i. the publisher renews the lane; a stranger cannot; the renewed lane summons the next serial", async () => {
  const at = { art: arts.lane, c: world.lane(0n), fn: "renew" };
  await refused("i", "stranger", register(world, A.renewLane(world, laneC, stranger.sign).legs), at, "publisher", [laneC]);
  const b = await renewInBatch(world, A.renewLane(world, laneC, publisher.sign).legs);
  step("i").batch = b;
  saveEvidence();
  assert.ok(b.commitmentTxid, `batch: ${b.error} ${JSON.stringify(b.events)}`);
  const renewed = await waitFor("renewed lane", async () => (await coinsAt(url, [laneC.script])).find((c) => !c.isSpent && c.commitmentTxids.includes(b.commitmentTxid!)), 30_000);
  step("i").accepted = { commitment: b.commitmentTxid, renewed, leafLayout: await layout(renewed.txid) };
  saveEvidence();
  assert.equal(renewed.value, laneC.value);
  assert.deepEqual(assetsOf(renewed), assetsOf(laneC));
  assert.ok(renewed.expiresAt! > laneC.expiresAt!);
  const offer2 = await newOffer();
  const s = await summon("i2", renewed, offer2, serial1 + 1n);
  assert.deepEqual(assetsOf(s.egg), { [world.assets.hero]: serial1 + 1n });
  assert.equal(held(s.next, world.assets.seq), SEQ_SUPPLY - 2n);
  laneC = s.next;
});

test("j. an offer is cancelled by its owner's signature back to the owner; another key is refused", async () => {
  const offer = await newOffer();
  const owner = { key: buyer.pub, program: buyerProgram };
  await refused("j", "stranger", go(A.cancelOffer(world, offer, owner, stranger.sign)), { art: arts.offer, c: world.offer(buyer.pub, buyerProgram), fn: "cancel" }, "owner", [offer]);
  const sent = await go(A.cancelOffer(world, offer, owner, buyer.sign));
  const back = await coin(url, sent.arkTxid, 0);
  step("j").accepted = { cancel: sent.arkTxid, back, layout: await layout(sent.arkTxid), size: weighed(sent.finalArkTx) };
  saveEvidence();
  assert.equal(back.script, hex.encode(p2tr(buyerProgram)));
  assert.equal(BigInt(back.value), OFFER_SATS);
});

test("k. heroCoins and heroesOf list exactly this world's heroes under their last owners, and not the publisher's one unit", async () => {
  const all = await holders(url, world.assets.hero);
  const coins = await heroCoins(world);
  const serials = coins.map((c) => held(c, world.assets.hero)).sort((a, b) => (a < b ? -1 : 1));
  const byOwner = async (k: Key) => (await heroesOf(world, k.pub)).map((h) => h.serial);
  const owners = { receiver2: await byOwner(receiver2), buyer: await byOwner(buyer), receiver: await byOwner(receiver), publisher: await byOwner(publisher) };
  step("k").accepted = { holders: all.map((c) => `${c.txid}:${c.vout}`), heroCoins: coins, owners };
  saveEvidence();
  assert.ok(all.some((c) => c.txid === genesis && c.vout === 1 && held(c, world.assets.hero) === 1n), "the publisher's one unit is still a HERO holder");
  assert.deepEqual(serials, [serial1, serial1 + 1n]);
  assert.ok(!coins.some((c) => c.txid === genesis), "the publisher's one unit is not a hero");
  assert.deepEqual(owners, { receiver2: [serial1], buyer: [serial1 + 1n], receiver: [], publisher: [] });
  const [last] = await heroesOf(world, receiver2.pub);
  assert.deepEqual(recordsOf(last!), recordsOf(hero));
});

test("l. audit passes on this world; fails for an altered lane script and for a world whose vault went to a plain key", async () => {
  await audit(world);
  const altered = { ...world, manifest: { ...world.manifest, lanes: world.manifest.lanes.map((l) => ({ ...l, script: hex.encode(p2tr(stranger.pub)) })) } };
  const alteredErr = await refusal(audit(altered));
  step("l").refusals.alteredLaneScript = { msg: alteredErr };
  assert.match(alteredErr, /^audit failed: 3 /);

  const wallet2 = await fundedWallet(20_000);
  const publisher2 = key();
  const genesis2 = await issueGenesis(deps, wallet2, publisher2.pub, [plan]);
  const world2 = await openWorld(await planManifest(deps, url, genesis2, publisher2.pub, [plan], 86_400, world.manifest.wilds), deps);
  const s = bindVault(world2, await coin(url, genesis2, 0), p2tr(publisher2.pub), publisher2.sign);
  const sent = await spend(world2, s.legs, s.spec);
  await coin(url, sent.arkTxid, 0);
  const strayErr = await refusal(audit(world2));
  step("l").refusals.vaultBoundToAKey = { msg: strayErr, genesis: genesis2, bind: sent.arkTxid };
  step("l").accepted = { audited: world.manifest.genesis };
  saveEvidence();
  assert.match(strayErr, /^audit failed: 3 /);
});
