import { test, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { appendFileSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { hex } from "@scure/base";
import { schnorr } from "@noble/curves/secp256k1.js";
import { ArkAddress } from "@arkade-os/sdk";
import { Sheet, State, decode } from "@arkade/packet-state";
import { BEACON, fetchRound, timeOfRound } from "../../src/beacon.ts";
import * as A from "../../src/world/actions.ts";
import { audit, liveCheck } from "../../src/world/audit.ts";
import { encodeDestination, signCard, type Destination } from "../../src/world/card.ts";
import { createWorld } from "../../src/world/genesis.ts";
import { coin, coinAt, coinsAt, heroesOf, laneCoin, readHero, type Coin } from "../../src/world/ledger.ts";
import { serializeManifest } from "../../src/world/manifest.ts";
import { build, spend } from "../../src/world/tx.ts";
import { openWorld, type World } from "../../src/world/world.ts";
import { heroJson } from "../../src/server/api.ts";
import { keySigner, providers } from "../../tools/regtest.ts";
import { evidenceDir, fundedWallet, runId, sleep, stack, waitFor, type FundedWallet } from "./lib/env.ts";

const url = stack.arkdUrl;
const appDir = fileURLToPath(new URL("../../", import.meta.url));
const dir = join(evidenceDir, `server-e2e-${runId}`);
mkdirSync(dir, { recursive: true });
const manifestFile = join(dir, "manifest.json");
const dbFile = join(dir, "offers.db");
const webDir = join(dir, "web");
const evidence: Record<string, unknown> = { runId, startedAt: new Date().toISOString() };
const enc = (_k: string, v: unknown) => (typeof v === "bigint" ? v.toString() : v instanceof Uint8Array ? hex.encode(v) : v);
const record = (k: string, v: unknown) => {
  evidence[k] = v;
  writeFileSync(join(dir, "evidence.json"), JSON.stringify(evidence, enc, 2));
};
const now = () => Math.floor(Date.now() / 1000);

type HeroJson = ReturnType<typeof heroJson>;

interface Running {
  readonly child: ChildProcess;
  readonly url: string;
  readonly exited: Promise<void>;
}

let starts = 0;
let current: Running | undefined;

async function startServer(tickMs = 2_000, web = ""): Promise<Running> {
  const log = join(dir, `server-${++starts}.log`);
  const child = spawn(process.execPath, ["--import", "tsx", "src/server/main.ts"], {
    cwd: appDir,
    env: { ...process.env, HEROES_MANIFEST: manifestFile, HEROES_DB: dbFile, PORT: "0", HEROES_TICK_MS: String(tickMs), HEROES_WEB: web },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const exited = new Promise<void>((r) => child.once("exit", () => r()));
  child.stderr!.on("data", (d: Uint8Array) => appendFileSync(log, d));
  const base = await new Promise<string>((resolve, reject) => {
    createInterface({ input: child.stdout! }).on("line", (line) => {
      appendFileSync(log, line + "\n");
      try {
        const o = JSON.parse(line) as { step?: string; url?: string };
        if (o.step === "listening" && o.url) resolve(o.url);
      } catch {}
    });
    void exited.then(() => reject(new Error(`server ${starts} exited before listening; see ${log}`)));
  });
  current = { child, url: base, exited };
  return current;
}

async function kill(s: Running) {
  s.child.kill();
  await s.exited;
  current = undefined;
}

async function call(s: Running, path: string, body?: unknown) {
  const res = await fetch(s.url + path, body === undefined ? {} : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return { status: res.status, cors: res.headers.get("access-control-allow-origin"), body: (await res.json()) as Record<string, unknown> };
}

const listed = async (s: Running, key: Uint8Array) => (await call(s, `/api/heroes?owner=${hex.encode(key)}`)).body.heroes as HeroJson[];
const modeOf = (h: HeroJson) => decode(State, hex.decode(h.state)).mode;
const isHatched = (h: HeroJson) => {
  const genome = decode(Sheet, hex.decode(h.sheet)).genome;
  return modeOf(h) === 0n && genome instanceof Uint8Array && genome.some((b) => b !== 0);
};
const waitReady = (s: Running) => waitFor("ready", async () => (await call(s, "/api/ready")).status === 200, 90_000);

async function matchesLedger(h: HeroJson) {
  const c = await coinAt(url, h.txid, Number(h.vout));
  assert.ok(c && !c.isSpent, `${h.txid}:${h.vout} is an unspent coin`);
  assert.deepEqual(heroJson(await readHero(world, c)), h);
}

interface Player { key: Uint8Array; dest: Destination; text: string }
async function player(): Promise<Player> {
  const priv = crypto.getRandomValues(new Uint8Array(32));
  const key = schnorr.getPublicKey(priv);
  const program = schnorr.getPublicKey(crypto.getRandomValues(new Uint8Array(32)));
  const dest = { key, program, card: await signCard(world.worldId, program, keySigner(priv)) };
  return { key, dest, text: encodeDestination(dest) };
}

async function pay(p: Player, amount: bigint): Promise<string> {
  return payer.send({ address: A.offerFunding(world, p.dest, 0n).address, amount: Number(amount) });
}

const offerCoin = (p: Player, txid: string) =>
  waitFor(`offer ${txid}`, async () => (await coinsAt(url, [hex.encode(world.offer(p.dest.key, p.dest.program).pkScript)])).find((c) => c.txid === txid), 20_000);

let world: World;
let payer: FundedWallet;
let price: bigint;
let away: Player;
let wrong: { player: Player; txid: string };
let stray: string;
const index = "<!doctype html><title>Arkade Heroes</title>";
const script = "export const game = 'Arkade Heroes';";

after(async () => {
  if (current) await kill(current);
  record("finishedAt", new Date().toISOString());
  setTimeout(() => process.exit(), 5_000);
});

test("setup: a fresh world, a funded payer, a server that becomes ready", async () => {
  const publisher = await fundedWallet(30_000);
  payer = await fundedWallet(80_000);
  const manifest = await createWorld(providers(stack), {
    operator: url, wallet: publisher, renewWindow: 43_200,
    publisher: { key: schnorr.getPublicKey(publisher.privateKey), sign: keySigner(publisher.privateKey) },
    lanes: [{ seqSupply: 1000n, gen0: 1000n, treasury: ArkAddress.decode(await publisher.getAddress()).pkScript.slice(2), price: 10_000n }],
  });
  writeFileSync(manifestFile, serializeManifest(manifest));
  world = await openWorld(manifest, providers(stack));
  price = manifest.lanes[0]!.price + 330n;
  record("world", manifest.genesis);
  mkdirSync(join(webDir, "assets"), { recursive: true });
  mkdirSync(join(webDir, "api"));
  writeFileSync(join(webDir, "index.html"), index);
  writeFileSync(join(webDir, "assets", "app.js"), script);
  writeFileSync(join(webDir, "world.json"), "{}");
  writeFileSync(join(webDir, "api", "health"), "{}");
  writeFileSync(join(webDir, "assets", ".hidden"), "hidden");
  const outside = join(dir, "outside");
  mkdirSync(outside);
  writeFileSync(join(outside, "index.html"), "outside");
  symlinkSync(outside, join(webDir, "external"), "junction");
  const s = await startServer(2_000, webDir);
  await waitReady(s);
  assert.equal((await call(s, "/api/health")).body.ok, true);
  assert.equal(await (await fetch(s.url + "/world.json")).text(), serializeManifest(manifest));
});

test("serves the page and its assets alongside the world and API", async () => {
  const s = current!;
  const page = await fetch(s.url + "/");
  assert.equal(page.status, 200);
  assert.match(page.headers.get("content-type") ?? "", /^text\/html\b/);
  assert.equal(await page.text(), index);
  const asset = await fetch(s.url + "/assets/app.js");
  assert.equal(asset.status, 200);
  assert.match(asset.headers.get("content-type") ?? "", /^(?:application|text)\/javascript\b/);
  assert.equal(await asset.text(), script);
  for (const path of ["/assets/.hidden", "/%2e%2e%2foutside/index.html", "/external/"]) {
    assert.equal((await fetch(s.url + path)).status, 404, path);
  }
});

test("refusals: another key's card, an unknown field, an unknown lane, a malformed owner are 400s; an unpaid destination is a 402; an unknown serial is a 404", async () => {
  const s = current!;
  const p = await player();
  const strangerCard = await signCard(world.worldId, p.dest.program, keySigner(crypto.getRandomValues(new Uint8Array(32))));
  const cases = {
    card: await call(s, "/api/offers", { destination: encodeDestination({ ...p.dest, card: strangerCard }), lane: "0" }),
    field: await call(s, "/api/offers", { destination: p.text, lane: "0", note: "x" }),
    lane: await call(s, "/api/offers", { destination: p.text, lane: "9" }),
    unpaid: await call(s, "/api/offers", { destination: p.text, lane: "0" }),
    owner: await call(s, "/api/heroes?owner=XYZ"),
    serial: await call(s, "/api/heroes/123456789"),
  };
  record("refusals", cases);
  assert.equal(cases.unpaid.status, 402);
  assert.match(String(cases.unpaid.body.error), /no unspent coin/);
  assert.equal(cases.card.status, 400);
  assert.match(String(cases.card.body.error), /card/);
  assert.equal(cases.field.status, 400);
  assert.match(String(cases.field.body.error), /unknown field/);
  assert.equal(cases.lane.status, 400);
  assert.match(String(cases.lane.body.error), /no such lane/);
  assert.equal(cases.owner.status, 400);
  assert.match(String(cases.owner.body.error), /owner/);
  assert.equal(cases.serial.status, 404);
  for (const c of Object.values(cases)) assert.equal(c.cors, "*");
});

test("away player: pays, registers, and the server summons and hatches the hero; a coin of another value is not registered", async () => {
  const s = current!;
  away = await player();
  wrong = { player: await player(), txid: "" };
  wrong.txid = await pay(wrong.player, price - 330n);
  await offerCoin(wrong.player, wrong.txid);
  assert.equal((await call(s, "/api/offers", { destination: wrong.player.text, lane: "0" })).status, 402);
  const paid = await pay(away, price);
  await offerCoin(away, paid);
  const reg = await call(s, "/api/offers", { destination: away.text, lane: "0" });
  assert.equal(reg.status, 200);
  assert.deepEqual(reg.body, { address: world.offer(away.key, away.dest.program).address, amount: price.toString() });
  stray = await pay(away, price - 330n);
  const egg = await waitFor("egg", async () => (await listed(s, away.key)).find((h) => modeOf(h) === 1n), 90_000);
  await matchesLedger(egg);
  const hero = await waitFor("hatched hero", async () => (await listed(s, away.key)).find(isHatched), 180_000);
  record("away", { paid, egg, hero });
  assert.equal(hero.serial, egg.serial);
  await matchesLedger(hero);
  assert.deepEqual((await call(s, `/api/heroes/${hero.serial}`)).body, hero);
});

test("raced: the test summons a registered, paid offer itself; exactly one hero comes of it", async () => {
  const s = current!;
  const p = await player();
  const offer = await offerCoin(p, await pay(p, price));
  assert.equal((await call(s, "/api/offers", { destination: p.text, lane: "0" })).status, 200);
  const sm = A.summon(world, { lane: await laneCoin(world, 0n), offer, owner: p.dest, round: A.nextRound(now()) });
  const mine = await spend(world, sm.legs, sm.spec).then((r) => r.arkTxid, (e: unknown) => `refused: ${String(e)}`);
  const hero = await waitFor("raced hero", async () => (await listed(s, p.key)).find(isHatched), 180_000);
  record("raced", { testSummon: mine, hero });
  assert.equal((await listed(s, p.key)).length, 1);
  assert.equal((await heroesOf(world, p.key)).length, 1);
  assert.equal((await call(s, "/api/ready")).status, 200);
  assert.equal(s.child.exitCode, null);
});

test("kill and converge: killed after a payment and again before the egg's round; the hero still appears", async () => {
  let s = current!;
  const before = new Set((await listed(s, away.key)).map((h) => h.serial));
  const paid = await pay(away, price);
  await offerCoin(away, paid);
  assert.equal((await call(s, "/api/offers", { destination: away.text, lane: "0" })).status, 200);
  await kill(s);
  s = await startServer();
  const egg = await waitFor("second egg", async () => (await listed(s, away.key)).find((h) => !before.has(h.serial) && modeOf(h) === 1n), 90_000);
  const due = timeOfRound(Number(decode(State, hex.decode(egg.state)).modeRound), BEACON) + 2;
  assert.ok(now() < due, `the egg's round was due ${now() - due}s ago`);
  await kill(s);
  s = await startServer();
  const hero = await waitFor("second hero", async () => (await listed(s, away.key)).find((h) => h.serial === egg.serial && isHatched(h)), 180_000);
  record("killAndConverge", { paid, egg, hero });
  await matchesLedger(hero);
});

test("the server completes an accepted summon and becomes ready", async () => {
  await kill(current!);
  const p = await player();
  const offer = await offerCoin(p, await pay(p, price));
  const sm = A.summon(world, { lane: await laneCoin(world, 0n), offer, owner: p.dest, round: A.nextRound(now()) });
  const req = await build(world, sm.legs, sm.spec);
  const left = await world.operator.submitTx(req.arkTx, req.checkpoints);
  // The lane's control unit sits in the coin that submitted transaction spends, so the audit passes with that lane busy.
  assert.deepEqual(await audit(world), new Set());
  assert.deepEqual((await liveCheck(world, [], true)).busy, new Set([world.manifest.lanes[0]!.id]));
  const s = await startServer();
  const first = await call(s, "/api/ready");
  assert.ok(!(first.body.blockers as string[] | undefined)?.some((b) => /lane spends/.test(b)), JSON.stringify(first.body));
  await waitReady(s);
  const egg = await waitFor("egg of the left summon", async () => (await listed(s, p.key)).find((h) => modeOf(h) === 1n), 90_000);
  assert.equal(egg.txid, left.arkTxid);
  const hero = await waitFor("its hero", async () => (await listed(s, p.key)).find(isHatched), 180_000);
  record("leftSummon", { arkTxid: left.arkTxid, notReady: first.body, egg, hero });
  await audit(world);
});

test("the server completes an accepted hatch while staying ready", async () => {
  await kill(current!);
  const tickMs = 60_000;
  const s = await startServer(tickMs);
  await waitReady(s);
  const readyAt = Date.now();
  const p = await player();
  const offer = await offerCoin(p, await pay(p, price));
  const round = A.nextRound(now());
  const sm = A.summon(world, { lane: await laneCoin(world, 0n), offer, owner: p.dest, round });
  const egg = await readHero(world, await coin(url, (await spend(world, sm.legs, sm.spec)).arkTxid, 0));
  await sleep(Math.max(0, (timeOfRound(round, BEACON) + 2 - now()) * 1000));
  const sig = await waitFor(`drand round ${round}`, () => fetchRound(round).catch(() => undefined), 30_000);
  const h = A.hatch(world, egg, hex.decode(sig.signature));
  const req = await build(world, h.legs, h.spec);
  assert.ok(Date.now() - readyAt < tickMs, "the hatch was built after the server's next tick");
  const left = await world.operator.submitTx(req.arkTx, req.checkpoints);
  const hero = await waitFor("hero of the left hatch", async () => (await listed(s, p.key)).find(isHatched), 4 * tickMs);
  record("leftHatch", { arkTxid: left.arkTxid, egg: heroJson(egg), hero });
  assert.equal(hero.txid, left.arkTxid);
  await matchesLedger(hero);
  assert.equal((await call(s, "/api/ready")).status, 200);
});

test("an offer coin of the wrong value is left alone, at a watched address or not", async () => {
  const c: Coin = await offerCoin(wrong.player, wrong.txid);
  const watched: Coin = await offerCoin(away, stray);
  record("wrongValue", { unwatched: c, watched });
  for (const x of [c, watched]) {
    assert.equal(BigInt(x.value), price - 330n);
    assert.equal((await coinAt(url, x.txid, x.vout))?.isSpent, false);
  }
  assert.deepEqual(await listed(current!, wrong.player.key), []);
  await kill(current!);
});
