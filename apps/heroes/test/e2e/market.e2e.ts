import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { schnorr } from "@noble/curves/secp256k1.js";
import { base64, hex } from "@scure/base";
import { ArkAddress, Transaction } from "@arkade-os/sdk";
import { BEACON, fetchRound, timeOfRound } from "../../src/beacon.ts";
import { start } from "../../src/server/server.ts";
import * as A from "../../src/world/actions.ts";
import { p2tr } from "../../src/world/address.ts";
import { encodeDestination, signCard, type Destination } from "../../src/world/card.ts";
import { createWorld } from "../../src/world/genesis.ts";
import { bidTerms } from "../../src/world/kernel.ts";
import { assetsOf, coin, coinAt, coinsAt, laneCoin, readHero, virtualTx, type Coin, type Hero } from "../../src/world/ledger.ts";
import { encodeListing, signListing, type SignedListing } from "../../src/world/listings.ts";
import { serializeManifest } from "../../src/world/manifest.ts";
import { SIG, build, spend, type Leg } from "../../src/world/tx.ts";
import { openWorld, type World } from "../../src/world/world.ts";
import { keySigner, providers } from "../../tools/regtest.ts";
import { compile, refused, weighed, type Compiled } from "./lib/ark.ts";
import { evidenceDir, fundedWallet, runId, sleep, stack, waitFor, type FundedWallet } from "./lib/env.ts";

const TICK_MS = 2_000;
const PRICE = 20_000n;
const MAX_PRICE = 25_000n;
const url = stack.arkdUrl;
const dir = join(evidenceDir, `market-e2e-${runId}`);
mkdirSync(dir, { recursive: true });
const evidence: Record<string, unknown> = { runId, startedAt: new Date().toISOString() };
const record = (k: string, v: unknown) => {
  evidence[k] = v;
  writeFileSync(join(dir, "evidence.json"), JSON.stringify(evidence, (_k, x: unknown) =>
    typeof x === "bigint" ? x.toString() : x instanceof Uint8Array ? hex.encode(x) : x, 2));
};
const logs: Record<string, unknown>[] = [];
console.log = (...line: unknown[]) => {
  appendFileSync(join(dir, "server.log"), line.join(" ") + "\n");
  try {
    logs.push(JSON.parse(String(line[0])) as Record<string, unknown>);
  } catch {}
};
const now = () => BigInt(Math.floor(Date.now() / 1000));
const b64 = (tx: Transaction) => base64.encode(tx.toPSBT());

interface Party { readonly secret: Uint8Array; readonly wallet: FundedWallet; readonly dest: Destination }

let world: World, heroArt: Compiled, maxTxWeight: number;
let server: Awaited<ReturnType<typeof start>> | undefined;
let seller: Party, buyer: Party, second: Party;
let hero: Hero, listing: SignedListing;

after(async () => {
  await server?.stop();
  record("finishedAt", new Date().toISOString());
  setTimeout(() => process.exit(), 5_000);
});

async function call(path: string, body?: unknown) {
  const res = await fetch(server!.url + path, body === undefined ? {} : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

async function party(sats: number): Promise<Party> {
  const secret = schnorr.utils.randomSecretKey();
  const wallet = await fundedWallet(sats);
  const program = ArkAddress.decode(await wallet.getAddress()).pkScript.slice(2);
  return { secret, wallet, dest: { key: schnorr.getPublicKey(secret), program, card: await signCard(world.worldId, program, keySigner(secret)) } };
}

/** `p`'s bid on the hero for up to `maxPrice`, paid from its wallet and listed by the indexer. */
async function bid(p: Party, maxPrice: bigint) {
  const terms = { serial: hero.serial, maxPrice, notAfter: now() + 7_200n, buyer: p.dest };
  const f = A.bidFunding(world, terms);
  const txid = await p.wallet.send({ address: f.address, amount: Number(f.amount) });
  const script = hex.encode(world.buyOffer(bidTerms(terms.serial, maxPrice, terms.notAfter), p.dest.key, p.dest.program).pkScript);
  const c = await waitFor(`bid ${txid}`, async () => (await coinsAt(url, [script])).find((x) => x.txid === txid && !x.isSpent), 20_000);
  return { coin: c, terms };
}

test("setup: a world of its own, a hatched hero, and a ready server whose view holds it", async () => {
  const deps = providers(stack);
  const publisher = await fundedWallet(30_000);
  const pub = schnorr.getPublicKey(publisher.privateKey);
  const manifest = await createWorld(deps, {
    operator: url, wallet: publisher, renewWindow: 43_200, publisher: { key: pub, sign: keySigner(publisher.privateKey) },
    lanes: [{ seqSupply: 10n, gen0: 10n, treasury: pub, price: 10_000n }],
  });
  world = await openWorld(manifest, deps);
  writeFileSync(join(dir, "manifest.json"), serializeManifest(manifest));
  heroArt = compile("hero");
  maxTxWeight = Number((await world.operator.getInfo()).maxTxWeight);
  assert.ok(maxTxWeight > 0);
  [seller, buyer, second] = [await party(20_000), await party(100_000), await party(100_000)];
  const funding = A.offerFunding(world, seller.dest, 0n);
  const offer = await coin(url, await seller.wallet.send({ address: funding.address, amount: Number(funding.amount) }), 0);
  const round = A.nextRound(Number(now()));
  const summoned = A.summon(world, { lane: await laneCoin(world, 0n), offer, owner: seller.dest, round });
  const egg = await readHero(world, await coin(url, (await spend(world, summoned.legs, summoned.spec)).arkTxid, 0));
  await sleep(Math.max(0, timeOfRound(round, BEACON) + 2 - Number(now())) * 1_000);
  const beacon = await waitFor(`drand round ${round}`, () => fetchRound(round).catch(() => undefined), 60_000);
  const hatched = A.hatch(world, egg, hex.decode(beacon.signature));
  hero = await readHero(world, await coin(url, (await spend(world, hatched.legs, hatched.spec)).arkTxid, 0));
  server = await start({ manifest: join(dir, "manifest.json"), db: join(dir, "server.db"), port: 0, tickMs: TICK_MS });
  await waitFor("ready", async () => (await call("/api/ready")).status === 200, 120_000);
  await waitFor("the server's view of the hero", async () => (await call(`/api/heroes/${hero.serial}`)).body.txid === hero.coin.txid, 60_000);
  record("setup", { world: manifest.genesis, serial: hero.serial, hero: hero.coin, server: server.url, maxTxWeight });
});

test("the keeper sells a listed hero to a registered bid: the price to the seller, the rest to the buyer, the sheet to the buyer, the epoch on, and the listing spent", async () => {
  listing = await signListing(world, hero, { price: PRICE, notAfter: now() + 3_600n }, keySigner(seller.secret));
  const text = encodeListing(listing);
  assert.deepEqual(await call("/api/listings", { listing: text }), { status: 200, body: { ok: true } });
  assert.deepEqual((await call("/api/listings")).body, { listings: [text] });
  const b = await bid(buyer, MAX_PRICE);
  const registration = { destination: encodeDestination(buyer.dest), serial: String(hero.serial), maxPrice: String(MAX_PRICE), notAfter: String(b.terms.notAfter) };
  const f = A.bidFunding(world, b.terms);
  assert.deepEqual(await call("/api/bids", registration), { status: 200, body: { address: f.address, amount: f.amount.toString() } });
  const registeredAt = Date.now();

  const mine = () => logs.filter((l) => l.step === "buy" && l.bid === `${b.coin.txid}:${b.coin.vout}`);
  const line = await waitFor("the keeper's sale", async () => mine().find((l) => l.arkTxid), 120_000)
    .catch((e: Error) => assert.fail(`${e.message}; the keeper's lines: ${JSON.stringify(mine())}`));
  const arkTxid = String(line.arkTxid);
  const [next, paid, change] = [await coin(url, arkTxid, 0), await coin(url, arkTxid, 1), await coin(url, arkTxid, 2)];
  const sold = await readHero(world, next);
  assert.deepEqual([paid.script, BigInt(paid.value)], [hex.encode(p2tr(seller.dest.program)), PRICE]);
  assert.deepEqual([change.script, BigInt(change.value)], [hex.encode(p2tr(buyer.dest.program)), BigInt(b.coin.value) - PRICE]);
  assert.deepEqual([next.script, next.value, assetsOf(next)], [hero.coin.script, hero.coin.value, { [world.assets.hero]: hero.serial }]);
  assert.deepEqual(sold.sheet, { ...hero.sheet, ownerKey: buyer.dest.key, ownerProgram: buyer.dest.program });
  assert.deepEqual(sold.state, { ...hero.state, epoch: (hero.state.epoch as bigint) + 1n, seq: (hero.state.seq as bigint) + 1n });
  for (const c of [hero.coin, b.coin]) assert.equal((await coinAt(url, c.txid, c.vout))?.isSpent, true);
  await waitFor("the seller's wallet lists the price", async () => (await seller.wallet.getVtxos()).some((v) => v.txid === arkTxid && v.vout === 1), 30_000);

  const s = A.buy(world, hero, listing, b);
  const request = await build(world, s.legs, s.spec);
  assert.equal(Transaction.fromPSBT(base64.decode(request.arkTx)).id, arkTxid, "the keeper's sale is the one the builder makes");
  const size = { request: weighed(request.arkTx), final: weighed(b64(await virtualTx(url, arkTxid))), maxTxWeight };
  assert.ok(size.final.weight <= maxTxWeight && size.request.weight <= maxTxWeight && size.final.total > size.request.total, JSON.stringify(size));

  await waitFor("the listing pruned", async () => ((await call("/api/listings")).body.listings as string[]).length === 0, 60_000);
  await waitFor("the server's view of the sold hero", async () => (await call(`/api/heroes/${hero.serial}`)).body.txid === arkTxid, 60_000);
  const reposted = await call("/api/listings", { listing: text });
  assert.deepEqual(reposted, { status: 400, body: { error: "the hero's epoch moved" } });
  record("sale", { arkTxid, line, saleAfterMs: Date.now() - registeredAt, bid: b.coin, paid, change, sheet: sold.sheet, state: sold.state, size, reposted });
  hero = sold;
});

test("the spent listing, a buy whose input 1 is a wallet coin and one whose bid is spent through cancel are refused; a cancelled bid comes back whole", async () => {
  const b = await bid(second, MAX_PRICE);
  const replay = A.buy(world, hero, listing, b);
  const replayRequest = weighed((await build(world, replay.legs, replay.spec)).arkTx);
  const at = { art: heroArt, c: world.hero(hero.serial), fn: "act" };
  await refused("the spent listing with a second bid", spend(world, replay.legs, replay.spec), at, "owner signed", [hero.coin, b.coin], (r) => record("replay", { ...r, request: replayRequest }));

  const fresh = await signListing(world, hero, { price: PRICE, notAfter: now() + 3_600n }, keySigner(buyer.secret));
  const honest = A.buy(world, hero, fresh, b);
  const cancelLeg: Leg = { coin: b.coin, contract: world.buyOffer(bidTerms(hero.serial, MAX_PRICE, b.terms.notAfter), second.dest.key, second.dest.program), fn: "cancel", args: [SIG], signer: keySigner(second.secret) };
  const throughCancel = { legs: [honest.legs[0]!, cancelLeg], spec: honest.spec };
  const throughRequest = weighed((await build(world, throughCancel.legs, throughCancel.spec)).arkTx);
  await refused("the bid spent through cancel", spend(world, throughCancel.legs, throughCancel.spec), at, "the buyer's bid", [hero.coin, b.coin],
    (r) => record("throughCancel", { ...r, request: throughRequest }));

  const payer = await fundedWallet(Number(MAX_PRICE + 330n));
  const [plain] = await payer.getSpendableVtxos();
  const asCoin: Coin | undefined = plain && (await coinAt(url, plain.txid, plain.vout));
  assert.ok(plain && asCoin, "the payer's wallet coin");
  const s = A.buy(world, hero, fresh, { coin: asCoin, terms: b.terms });
  const leg = s.legs[0]!;
  const unlock = (leg.contract.unlock as Record<string, (a: unknown) => never>).act!;
  let tx = world.client.transaction()
    .from({ txid: hero.coin.txid, vout: hero.coin.vout, value: hero.coin.value, script: hero.coin.script }, unlock({ arkadeScript: leg.args }))
    .fund([{ ...plain, tapLeafScript: plain.forfeitTapLeafScript }])
    .to(s.spec.outputs.map((o) => ({ script: o.script, amount: o.amount })));
  for (const a of s.spec.assets ?? []) tx = tx.withAsset(a);
  for (const [type, data] of Object.entries(s.spec.packets ?? {})) tx = tx.withPacket({ type: () => Number(type), serialize: () => data });
  const built = await tx.build();
  const signed = await payer.identity.sign(built.arkTx, [1]);
  await refused("a wallet coin at input 1", world.operator.submitTx(b64(signed), built.checkpoints.map(b64)), at, "the buyer's bid", [hero.coin, asCoin],
    (r) => record("walletCoin", { ...r, request: weighed(b64(signed)) }));

  const cancel = A.cancelBid(world, b.coin, b.terms, keySigner(second.secret));
  const sent = await spend(world, cancel.legs, cancel.spec);
  const back = await coin(url, sent.arkTxid, 0);
  assert.deepEqual([back.script, back.value], [hex.encode(p2tr(second.dest.program)), b.coin.value]);
  assert.equal((await coinAt(url, b.coin.txid, b.coin.vout))?.isSpent, true);
  await waitFor("the bidder's wallet lists the cancelled bid", async () => (await second.wallet.getVtxos()).some((v) => v.txid === sent.arkTxid && v.vout === 0), 30_000);
  const size = { request: weighed(sent.request.arkTx), final: weighed(sent.finalArkTx), maxTxWeight };
  assert.ok(size.final.weight <= maxTxWeight && size.request.weight <= maxTxWeight && size.final.total > size.request.total, JSON.stringify(size));
  record("cancel", { arkTxid: sent.arkTxid, bid: b.coin, back, size });
});
