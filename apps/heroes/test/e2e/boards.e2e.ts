import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { schnorr } from "@noble/curves/secp256k1.js";
import { hex } from "@scure/base";
import { ArkAddress } from "@arkade-os/sdk";
import { BEACON, fetchRound, timeOfRound } from "../../src/beacon.ts";
import { State, decode } from "@arkade/packet-state";
import { start } from "../../src/server/server.ts";
import * as A from "../../src/world/actions.ts";
import { signCard } from "../../src/world/card.ts";
import { MIN_LENGTH, orderDuel } from "../../src/world/duel.ts";
import { createWorld } from "../../src/world/genesis.ts";
import * as K from "../../src/world/kernel.ts";
import { coin, laneCoin, readHero, type Hero } from "../../src/world/ledger.ts";
import { serializeManifest } from "../../src/world/manifest.ts";
import { orderEntry, checkOrder, decodeOrder, encodeOrder, postedOf } from "../../src/world/orders.ts";
import { checkStud, decodeStud, encodeStud } from "../../src/world/stud.ts";
import { spend } from "../../src/world/tx.ts";
import { openWorld, type World } from "../../src/world/world.ts";
import { keySigner, providers } from "../../tools/regtest.ts";
import { evidenceDir, fundedWallet, runId, sleep, stack, waitFor } from "./lib/env.ts";

const TICK_MS = 2_000;
const url = stack.arkdUrl;
const dir = join(evidenceDir, `boards-e2e-${runId}`);
mkdirSync(dir, { recursive: true });
const evidence: Record<string, unknown> = { runId, startedAt: new Date().toISOString() };
const record = (k: string, v: unknown) => {
  evidence[k] = v;
  writeFileSync(join(dir, "evidence.json"), JSON.stringify(evidence, (_k, x: unknown) =>
    typeof x === "bigint" ? x.toString() : x instanceof Uint8Array ? hex.encode(x) : x, 2));
};
console.log = (...line: unknown[]) => appendFileSync(join(dir, "server.log"), line.join(" ") + "\n");
const now = () => BigInt(Math.floor(Date.now() / 1000));
const owner = schnorr.utils.randomSecretKey();
const sign = keySigner(owner);

let world: World;
let server: Awaited<ReturnType<typeof start>> | undefined;
let hero: Hero;
let payout: Uint8Array;

after(async () => {
  await server?.stop();
  record("finishedAt", new Date().toISOString());
  setTimeout(() => process.exit(), 5_000);
});

async function call(path: string, body?: unknown) {
  const res = await fetch(server!.url + path, body === undefined ? {} : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

const listed = async (board: "orders" | "studs") => (await call(`/api/${board}`)).body[board] as string[];
const epochInView = async (serial: bigint) => {
  const r = await call(`/api/heroes/${serial}`);
  return r.status === 200 ? decode(State, hex.decode(String(r.body.state))).epoch : undefined;
};
const seen = (h: Hero) => waitFor(`the server's view of ${h.coin.txid}`, async () => (await call(`/api/heroes/${h.serial}`)).body.txid === h.coin.txid, 60_000);

test("setup: a world, a hatched hero, and a ready server whose view holds the hero", async () => {
  const deps = providers(stack);
  const publisher = await fundedWallet(30_000);
  const pub = schnorr.getPublicKey(publisher.privateKey);
  const manifest = await createWorld(deps, {
    operator: url, wallet: publisher, renewWindow: 43_200, publisher: { key: pub, sign: keySigner(publisher.privateKey) },
    lanes: [{ seqSupply: 10n, gen0: 10n, treasury: pub, price: 10_000n }],
  });
  world = await openWorld(manifest, deps);
  writeFileSync(join(dir, "manifest.json"), serializeManifest(manifest));
  const wallet = await fundedWallet(20_000);
  payout = ArkAddress.decode(await wallet.getAddress()).pkScript.slice(2);
  const dest = { key: schnorr.getPublicKey(owner), program: payout, card: await signCard(world.worldId, payout, sign) };
  const funding = A.offerFunding(world, dest, 0n);
  const offer = await coin(url, await wallet.send({ address: funding.address, amount: Number(funding.amount) }), 0);
  const round = A.nextRound(Number(now()));
  const summoned = A.summon(world, { lane: await laneCoin(world, 0n), offer, owner: dest, round });
  const egg = await readHero(world, await coin(url, (await spend(world, summoned.legs, summoned.spec)).arkTxid, 0));
  await sleep(Math.max(0, timeOfRound(round, BEACON) + 2 - Number(now())) * 1_000);
  const beacon = await waitFor(`drand round ${round}`, () => fetchRound(round).catch(() => undefined), 60_000);
  const hatched = A.hatch(world, egg, hex.decode(beacon.signature));
  hero = await readHero(world, await coin(url, (await spend(world, hatched.legs, hatched.spec)).arkTxid, 0));
  server = await start({ manifest: join(dir, "manifest.json"), db: join(dir, "server.db"), port: 0, tickMs: TICK_MS });
  await waitFor("ready", async () => (await call("/api/ready")).status === 200, 120_000);
  await seen(hero);
  record("setup", { world: manifest.genesis, serial: hero.serial, hero: hero.coin, server: server.url });
});

test("a signed duel order is listed; a forged one is a 400 that changes nothing; the orderer's bump removes it in the tick that reads the bump", async () => {
  const order = await orderDuel(world, orderEntry(world, world.duel.pkScript.slice(2))!, hero, { stake: 0n, length: MIN_LENGTH, low: 0, high: 0xffff_ffff, expiry: now() + 600n }, sign);
  const text = encodeOrder(postedOf(order, hero));
  assert.deepEqual(await call("/api/orders", { order: text }), { status: 200, body: { ok: true } });
  assert.deepEqual(await listed("orders"), [text]);
  assert.deepEqual(checkOrder(world, decodeOrder(text), hero, now()), order);

  const forged = encodeOrder({ ...postedOf(order, hero), orderSig: Uint8Array.from(order.orderSig, (b, i) => (i === 0 ? b ^ 1 : b)) });
  const refused = await call("/api/orders", { order: forged });
  const oversized = await call("/api/orders", { order: "A".repeat(2_000) });
  record("refusals", { forged: refused, oversized });
  assert.deepEqual(refused, { status: 400, body: { error: "duel.1: the orderer's owner did not sign this order" } });
  assert.deepEqual(oversized, { status: 400, body: { error: "body: over 1024 bytes" } });
  assert.deepEqual(await listed("orders"), [text]);

  const notAfter = now() + 600n;
  const bump = A.bump(world, hero, { notAfter, sig: await sign(K.bumpDigest({ worldId: world.worldId, serial: hero.serial, seq: hero.state.seq as bigint, notAfter })) });
  const sent = await spend(world, bump.legs, bump.spec);
  const bumpedAt = Date.now();
  hero = await readHero(world, await coin(url, sent.arkTxid, 0));
  assert.equal(hero.state.epoch, 1n);
  let polls = 0, viewed = 0;
  await waitFor("the order pruned", async () => {
    polls++;
    // The view is read first: the tick whose scan reads the bump prunes before the server answers any request.
    const epoch = await epochInView(hero.serial);
    const orders = await listed("orders");
    if (epoch === 1n) {
      viewed++;
      assert.deepEqual(orders, [], "the view held the bumped hero while its order was still listed");
    }
    return orders.length === 0;
  }, 60_000);
  record("bump", { arkTxid: sent.arkTxid, prunedAfterMs: Date.now() - bumpedAt, polls, pollsThatSawTheBump: viewed });
});

test("a stud offer is listed", async () => {
  await seen(hero);
  const offer = { serial: hero.serial, epoch: hero.state.epoch as bigint, studFee: K.CARRIER, expiry: now() + 600n };
  const text = encodeStud({ ...offer, sig: await sign(K.studDigest({ ...offer, worldId: world.worldId })) });
  assert.deepEqual(await call("/api/studs", { stud: text }), { status: 200, body: { ok: true } });
  assert.deepEqual(await listed("studs"), [text]);
  assert.doesNotThrow(() => checkStud(world, decodeStud(text), hero, now()));
  record("stud", { text });
});

test("a retired hero's serial is listed in the graves no later than the tick that prunes its stud offer", async () => {
  const notAfter = now() + 600n;
  const sig = await sign(K.retireDigest({ worldId: world.worldId, serial: hero.serial, seq: hero.state.seq as bigint, notAfter, destination: new Uint8Array(32), payout }));
  const retired = A.retire(world, hero, { payout, notAfter, sig });
  const sent = await spend(world, retired.legs, retired.spec);
  const graves = await waitFor("the stud offer pruned", async () => {
    if ((await listed("studs")).length) return false;
    return (await call("/api/graves")).body.graves as string[];
  }, Infinity);
  assert.deepEqual(graves, [String(hero.serial)]);
  assert.equal((await call(`/api/heroes/${hero.serial}`)).status, 404);
  record("retire", { arkTxid: sent.arkTxid, graves });
});
