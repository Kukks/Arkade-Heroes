import { test, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { appendFileSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { hex } from "@scure/base";
import { schnorr } from "@noble/curves/secp256k1.js";
import { ArkAddress } from "@arkade-os/sdk";
import { dueRenewals } from "../../src/server/renewals.ts";
import { renewLane } from "../../src/world/actions.ts";
import { createWorld } from "../../src/world/genesis.ts";
import { coinAt, coinsAt, held, laneCoin, type Coin } from "../../src/world/ledger.ts";
import { MINT_LANE_V2, serializeManifest } from "../../src/world/manifest.ts";
import { renewInBatch } from "../../src/world/tx.ts";
import { openWorld, type World } from "../../src/world/world.ts";
import { keySigner, providers } from "../../tools/regtest.ts";
import { evidenceDir, fundedWallet, runId, sleep, stack, waitFor } from "./lib/env.ts";

const url = stack.arkdUrl;
const appDir = fileURLToPath(new URL("../../", import.meta.url));
const dir = join(evidenceDir, `renewals-e2e-${runId}`);
mkdirSync(dir, { recursive: true });
const manifestFile = join(dir, "manifest.json");
const evidence: Record<string, unknown> = { runId, startedAt: new Date().toISOString() };
const record = (k: string, v: unknown) => {
  evidence[k] = v;
  writeFileSync(join(dir, "evidence.json"), JSON.stringify(evidence, (_k, x: unknown) => (typeof x === "bigint" ? x.toString() : x), 2));
};
const now = () => Math.floor(Date.now() / 1000);
const RENEW_WINDOW = 172_800;
const secret = schnorr.utils.randomSecretKey();

type Line = Record<string, unknown> & { step?: string };
interface Running { readonly child: ChildProcess; readonly url: string; readonly lines: Line[]; readonly exited: Promise<void> }

let world: World;
let scripts: string[];
let current: Running | undefined;
let starts = 0;

after(async () => {
  if (current) await stop(current);
  record("finishedAt", new Date().toISOString());
  setTimeout(() => process.exit(), 5_000);
});

async function startServer(tickMs: number, key?: string): Promise<Running> {
  const log = join(dir, `server-${++starts}.log`);
  const { HEROES_PUBLISHER_KEY: _key, HEROES_PUBLISHER_KEY_FILE: _file, ...env } = process.env;
  const child = spawn(process.execPath, ["--import", "tsx", "src/server/main.ts"], {
    cwd: appDir,
    env: { ...env, HEROES_MANIFEST: manifestFile, HEROES_DB: join(dir, "offers.db"), PORT: "0", HEROES_TICK_MS: String(tickMs), ...(key ? { HEROES_PUBLISHER_KEY: key } : {}) },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const lines: Line[] = [];
  const exited = new Promise<void>((r) => child.once("exit", () => r()));
  child.stderr!.on("data", (d: Uint8Array) => appendFileSync(log, d));
  const base = await new Promise<string>((resolve, reject) => {
    createInterface({ input: child.stdout! }).on("line", (line) => {
      appendFileSync(log, line + "\n");
      try {
        const o = JSON.parse(line) as Line;
        lines.push(o);
        if (o.step === "listening" && typeof o.url === "string") resolve(o.url);
      } catch {}
    });
    void exited.then(() => reject(new Error(`server ${starts} exited before listening; see ${log}`)));
  });
  return (current = { child, url: base, lines, exited });
}

async function stop(s: Running) {
  s.child.kill();
  await s.exited;
  current = undefined;
}

const waitReady = (s: Running) => waitFor("ready", async () => {
  const res = await fetch(s.url + "/api/ready");
  return res.status === 200 && (await res.json()) as Record<string, unknown>;
}, 90_000);

const outpoint = (c: Pick<Coin, "txid" | "vout">) => `${c.txid}:${c.vout}`;
const kindOf = (c: Coin) => ["lane", "stock", "pool", "deathMatch"][scripts.indexOf(c.script)];
const shape = (c: Coin) => JSON.stringify([c.script, c.value, c.assets.toSorted((a, b) => a.assetId.localeCompare(b.assetId))]);
const view = (c: Coin) => ({ coin: outpoint(c), kind: kindOf(c), value: c.value, assets: c.assets, expiresAt: c.expiresAt, leftAt: now(), commitmentTxids: c.commitmentTxids });
const worldCoins = () => coinsAt(url, scripts, true);

test("setup: a world whose windows outlast its coins' lives, every vault coin bound", async () => {
  const deps = providers(stack);
  const funding = await fundedWallet(30_000);
  const program = ArkAddress.decode(await funding.getAddress()).pkScript;
  const manifest = await createWorld(deps, {
    operator: url, wallet: funding, renewWindow: RENEW_WINDOW, publisher: { key: schnorr.getPublicKey(secret), sign: keySigner(secret) },
    lanes: [{ seqSupply: 10n, gen0: 10n, treasury: program.slice(2), price: 10_000n }],
  });
  writeFileSync(manifestFile, serializeManifest(manifest));
  world = await openWorld(manifest, deps);
  scripts = [manifest.lanes[0]!.script, ...[world.wilds, world.duel, world.deathMatch].map((c) => hex.encode(c.pkScript))];
  const coins = await worldCoins();
  const kept = await coinsAt(url, [hex.encode(program)], true);
  record("world", { genesis: manifest.genesis, renewWindow: manifest.renewWindow, stockWindow: manifest.wilds.stockWindow, poolWindow: manifest.duel.poolWindow, deathMatchPoolWindow: manifest.deathMatch.poolWindow });
  record("fundingWalletAfterCreateWorld", { sats: kept.reduce((s, c) => s + c.value, 0), assets: kept.flatMap((c) => c.assets), heroAsset: world.assets.hero });
  record("coinsBefore", coins.map(view));
  assert.deepEqual(await coinsAt(url, [hex.encode(world.vault.pkScript)], true), []);
  assert.deepEqual(coins.map(kindOf).sort(), ["deathMatch", "deathMatch", "lane", "pool", "pool", "stock", "stock"]);
  assert.equal(dueRenewals(world, coins, now()).length, coins.length);
});

test("without the key the server warns once, ready carries the warning, and no coin is renewed", async () => {
  const before = await worldCoins();
  const s = await startServer(2_000);
  const ready = await waitReady(s);
  await sleep(6_000);
  await stop(s);
  const said = s.lines.filter((l) => l.step === "renew");
  record("withoutKey", { ready, renewLines: said });
  assert.equal(said.length, 1);
  assert.match(String(said[0]!.warning), /^no publisher key: /);
  assert.deepEqual(ready, { ready: true, warnings: [said[0]!.warning] });
  assert.deepEqual((await worldCoins()).map(outpoint).sort(), before.map(outpoint).sort());
});

test("with the key the lane, stock, Duel pool and DeathMatch pool coins are renewed once to the same script, value and assets with a later expiry", async () => {
  const before = await worldCoins();
  const s = await startServer(2_000, hex.encode(secret));
  const ready = await waitReady(s);
  const settled = () => s.lines.filter((l) => l.step === "renew" && typeof l.commitment === "string");
  const lines = await waitFor("a renewal per coin", async () => new Set(settled().map((l) => l.coin)).size >= before.length && settled(), 420_000);
  const renewedAt = now();
  const commitments = new Set(lines.map((l) => String(l.commitment)));
  const renewed = await waitFor("the renewed coins listed and the old ones spent", async () => {
    const live = await worldCoins();
    const fresh = live.filter((c) => c.commitmentTxids.some((id) => commitments.has(id)));
    return fresh.length === before.length && !live.some((c) => before.some((b) => outpoint(b) === outpoint(c))) && fresh;
  }, 60_000);
  await sleep(10_000);
  const still = await worldCoins();
  await stop(s);
  const all = s.lines.filter((l) => l.step === "renew");
  record("withKey", { ready, renewLines: all });
  record("coinsAfter", renewed.map((c) => ({ ...view(c), lifeFromRenewal: c.expiresAt! - renewedAt })));
  assert.equal(ready.warnings, undefined);
  assert.deepEqual(lines.map((l) => [l.coin, l.kind]).sort(), before.map((c) => [outpoint(c), kindOf(c)]).sort());
  assert.ok(all.every((l) => before.some((c) => outpoint(c) === l.coin)), "every renewal line names a coin from before the server started");
  assert.deepEqual(renewed.map(shape).sort(), before.map(shape).sort());
  const latest = Math.max(...before.map((c) => c.expiresAt!));
  assert.ok(renewed.every((c) => c.expiresAt! > latest), "every renewed coin expires after every coin it renewed");
  assert.deepEqual(still.map(outpoint).sort(), renewed.map(outpoint).sort());
});

test("a coin a stranger pays to the lane's address is not renewed, and the lane's own coin still is", async () => {
  const stranger = await fundedWallet(3_000);
  const paid = await stranger.send({ address: world.lane(0n).address, amount: 1_000 });
  const stray = await waitFor("the stranger's coin listed", async () => (await worldCoins()).find((c) => c.txid === paid && c.script === scripts[0]), Infinity);
  const before = await worldCoins();
  const own = before.filter((c) => outpoint(c) !== outpoint(stray));
  const lane = own.find((c) => c.script === scripts[0] && held(c, world.assets.heroCtrl) === 1n)!;
  const due = dueRenewals(world, before, now()).map((d) => outpoint(d.coin)).sort();
  const s = await startServer(2_000, hex.encode(secret));
  await waitReady(s);
  const settled = () => s.lines.filter((l) => l.step === "renew" && typeof l.commitment === "string");
  await waitFor("a renewal of each of the world's own coins", async () => own.every((c) => settled().some((l) => l.coin === outpoint(c))), Infinity);
  await sleep(15_000);
  const after = await worldCoins();
  await stop(s);
  const all = s.lines.filter((l) => l.step === "renew");
  const renewedLane = after.find((c) => c.script === scripts[0] && held(c, world.assets.heroCtrl) === 1n);
  record("stranger", { stray: view(stray), lane: view(lane), renewedLane: renewedLane && view(renewedLane), renewLines: all });
  assert.deepEqual(all.filter((l) => l.coin === outpoint(stray)), []);
  assert.ok(after.some((c) => outpoint(c) === outpoint(stray) && !c.isSpent), "the stranger's coin is still unspent where it was paid");
  assert.ok(renewedLane && outpoint(renewedLane) !== outpoint(lane) && renewedLane.expiresAt! > lane.expiresAt!, "the lane's coin was renewed to a later expiry");
  assert.deepEqual(due, own.map(outpoint).sort());
});

test("the publisher renews a v2 lane in a real settlement with every sat and unit preserved", async () => {
  assert.equal(world.manifest.lanes[0]?.artifact, MINT_LANE_V2);
  const before = await laneCoin(world, 0n);
  const batch = await renewInBatch(world, renewLane(world, before, keySigner(secret)).legs);
  const commitment = batch.commitmentTxid;
  assert.ok(commitment, batch.error);
  const after = await waitFor("the replacement lane", async () => {
    const coin = await laneCoin(world, 0n).catch(() => undefined);
    return coin?.commitmentTxids.includes(commitment) && coin;
  }, 60_000);
  assert.notEqual(outpoint(after), outpoint(before));
  assert.equal(shape(after), shape(before));
  await waitFor("the old lane is spent", async () => (await coinAt(url, before.txid, before.vout))?.isSpent);
  record("v2LaneRenewal", { before: view(before), after: view(after), commitmentTxid: commitment });
});

test("the publisher's secret key is in no server log, ready body or evidence file", () => {
  const files = [...readdirSync(dir).map((f) => join(dir, f)), ...readdirSync(evidenceDir).filter((f) => f.includes(runId)).map((f) => join(evidenceDir, f))]
    .filter((f) => statSync(f).isFile());
  const key = hex.encode(secret);
  const holding = files.filter((f) => readFileSync(f, "latin1").toLowerCase().includes(key));
  record("keyAbsentFrom", files.length);
  assert.deepEqual(holding, []);
});
