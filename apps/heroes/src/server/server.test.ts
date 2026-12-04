import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";
import { schnorr } from "@noble/curves/secp256k1.js";
import { base64, hex } from "@scure/base";
import { CSVMultisigTapscript, Extension, Transaction, asset, type ExtensionPacket } from "@arkade-os/sdk";
import { EVMNET, EVMNET_RELAYS, roundAt } from "@arkade/beacon";
import { Sheet, State, encode } from "@arkade/packet-state";
import { encodeDestination, signCard } from "../world/card.ts";
import { planManifest } from "../world/genesis.ts";
import { BASE, CARRIER, eggSheet, eggState } from "../world/kernel.ts";
import { serializeManifest } from "../world/manifest.ts";
import { connect, openWorld, programsOf, type Deps } from "../world/world.ts";
import { bindKey, signBind } from "../../test/bind-signature.ts";
import { start } from "./server.ts";

const realFetch = globalThis.fetch;

interface Vtxo {
  readonly outpoint: { readonly txid: string; readonly vout: number };
  readonly amount: string;
  readonly script: string;
  readonly assets?: readonly { readonly assetId: string; readonly amount: string }[];
  readonly arkTxid?: string;
  isSpent?: boolean;
}
type Line = Record<string, unknown> & { step?: string; error?: string };

const keyOf = (n: number) => schnorr.getPublicKey(new Uint8Array(32).fill(n));
const unavailable = () => new Response("unavailable", { status: 503 });
const nowSeconds = () => Math.floor(Date.now() / 1000);

function paying(script: Uint8Array, amount: bigint, seed: number, packets?: ExtensionPacket[]): Transaction {
  const tx = new Transaction();
  tx.addInput({ txid: new Uint8Array(32).fill(seed), index: 0 });
  tx.addOutput({ script, amount });
  if (packets) tx.addOutput(Extension.create(packets).txOut());
  return tx;
}

async function until(what: string, check: () => boolean | Promise<boolean>, ms = 20_000) {
  const end = performance.now() + ms;
  while (!(await check())) {
    assert.ok(performance.now() < end, `timed out waiting for ${what}`);
    await sleep(5);
  }
}

let operators = 0;

/** A world with two lanes on a fake operator that answers only what a coordination server asks, and the server for it. */
async function operator(t: TestContext) {
  const url = `http://operator-${++operators}.test`;
  const signer = keyOf(1);
  const info = {
    signerPubkey: "02" + hex.encode(signer), network: "regtest", unilateralExitDelay: "10",
    checkpointTapscript: hex.encode(CSVMultisigTapscript.encode({ timelock: { type: "blocks", value: 10n }, pubkeys: [signer] }).script),
  };
  const deps: Deps = { operator: { getInfo: async () => ({ ...info, unilateralExitDelay: 10n }) } as unknown as Deps["operator"], indexer: {} as Deps["indexer"] };
  const publisher = keyOf(2);
  const vault = (await connect(deps)).contract(programsOf(deps).vault, { publisherKey: publisher }).pkScript;
  const plan = [10_000n, 20_000n].map((price, i) => ({ seqSupply: 1_000n, gen0: 1_000n, treasury: keyOf(3 + i), price }));
  const { AssetGroup, AssetRef, AssetOutput, Packet } = asset;
  const issue = (ctrl: number | null, outs: [number, bigint][]) =>
    AssetGroup.create(null, ctrl === null ? null : AssetRef.fromGroupIndex(ctrl), [], outs.map(([v, n]) => AssetOutput.create(v, n)), []);
  const genesis = new Transaction();
  genesis.addInput({ txid: new Uint8Array(32).fill(9), index: 0 });
  for (const _ of plan) genesis.addOutput({ script: vault, amount: 2_000n });
  genesis.addOutput({ script: Uint8Array.of(0x51), amount: 1_000n });
  genesis.addOutput(Extension.create([Packet.create([
    issue(null, plan.map((_, i) => [i, 1n])),
    issue(null, plan.map((l, i) => [i, l.seqSupply])),
    issue(null, plan.map((l, i) => [i, l.gen0])),
    issue(0, [[plan.length, 1n]]),
  ])]).txOut());
  const trophy = new Transaction();
  trophy.addInput({ txid: new Uint8Array(32).fill(8), index: 0 });
  trophy.addOutput({ script: Uint8Array.of(0x51), amount: 1_000n });
  trophy.addOutput(Extension.create([Packet.create([issue(null, [[0, 100n]])])]).txOut());
  const wilds = { trophy: asset.AssetId.create(trophy.id, 0).toString(), stockWindow: 50_400 };
  const manifest = await planManifest(deps, url, genesis.id, publisher, plan, 43_200, wilds);
  const world = await openWorld(manifest, deps);

  const txs = new Map<string, string>();
  const coins: Vtxo[] = [];
  const add = (tx: Transaction, extra: Partial<Vtxo> = {}): Vtxo => {
    txs.set(tx.id, base64.encode(tx.toPSBT()));
    const out = tx.getOutput(0);
    const c: Vtxo = { outpoint: { txid: tx.id, vout: 0 }, amount: String(out.amount), script: hex.encode(out.script!), ...extra };
    coins.push(c);
    return c;
  };
  for (const tx of [genesis, trophy]) txs.set(tx.id, base64.encode(tx.toPSBT()));
  const lanes = manifest.lanes.map((l, i) => {
    const held = [[world.assets.heroCtrl, 1n], [world.assets.seq, l.seqSupply], [world.assets.gen0, 1_000n]] as const;
    const checkpoint = new Transaction();
    checkpoint.addInput({ txid: hex.decode(genesis.id), index: i });
    checkpoint.addOutput({ script: vault, amount: 2_000n });
    signBind(world, checkpoint, 0, { script: vault, amount: 2_000n }, bindKey(world, new Uint8Array(32).fill(1)));
    txs.set(checkpoint.id, base64.encode(checkpoint.toPSBT()));
    const bind = new Transaction();
    bind.addInput({ txid: hex.decode(checkpoint.id), index: 0 });
    bind.addOutput({ script: hex.decode(l.script), amount: 2_000n });
    bind.addOutput(Extension.create([Packet.create([AssetGroup.create(asset.AssetId.fromString(world.assets.heroCtrl), null,
      [asset.AssetInput.create(0, 1n)], [AssetOutput.create(0, 1n)], [])])]).txOut());
    signBind(world, bind, 0, { script: vault, amount: 2_000n }, bindKey(world, new Uint8Array(32).fill(1)));
    const lane = add(bind, { assets: held.map(([assetId, n]) => ({ assetId, amount: String(n) })) });
    coins.push({ outpoint: { txid: genesis.id, vout: i }, amount: "2000", script: hex.encode(vault), isSpent: true, arkTxid: lane.outpoint.txid });
    return lane;
  });

  const fail = new Set<string>();
  const before = new Map<string, () => unknown>();
  const requests: { kind: string; url: URL }[] = [];
  const submitted: { tx: Transaction; spent: string[] }[] = [];
  const unexpected: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const u = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const reply = async (kind: string, body: () => unknown) => {
      requests.push({ kind, url: u });
      await before.get(kind)?.();
      return fail.has(kind) ? unavailable() : Response.json(body());
    };
    const q = u.searchParams;
    if (EVMNET_RELAYS.some((r) => u.href.startsWith(r))) return reply("relay", () => ({}));
    if (u.origin === url && u.pathname === "/v1/info") return reply("info", () => info);
    const one = u.pathname.match(/^\/v1\/indexer\/virtualTx\/([0-9a-f]{64})$/)?.[1];
    if (u.origin === url && one && txs.has(one)) return reply(`tx ${one}`, () => ({ txs: [txs.get(one)] }));
    const many = q.getAll("txids");
    if (u.origin === url && u.pathname === "/v1/indexer/virtualTxs" && many.every((id) => txs.has(id))) return reply("txs", () => ({ txs: many.map((id) => txs.get(id)) }));
    if (u.origin === url && u.pathname === "/v1/indexer/vtxos") {
      const outpoints = q.getAll("outpoints"), scripts = q.getAll("scripts"), assetId = q.get("assetIds");
      const spendable = (c: Vtxo) => q.get("spendableOnly") !== "true" || !c.isSpent;
      if (outpoints.length) return reply("outpoint", () => ({ vtxos: coins.filter((c) => outpoints.includes(`${c.outpoint.txid}:${c.outpoint.vout}`)) }));
      if (scripts.length) return reply("offers", () => ({ vtxos: coins.filter((c) => scripts.includes(c.script) && spendable(c)) }));
      if (assetId && q.get("pendingOnly") === "true") return reply("pending", () => ({ vtxos: [] }));
      if (assetId && q.get("spendableOnly") === "true") {
        return reply(assetId === world.assets.hero ? "heroes" : "lanes", () => ({ vtxos: coins.filter((c) => !c.isSpent && c.assets?.some((a) => a.assetId === assetId)) }));
      }
    }
    if (u.origin === url && init?.method === "POST" && u.pathname === "/v1/tx/submit") {
      const body = JSON.parse(String(init.body)) as { signedArkTx: string; checkpointTxs: string[] };
      const tx = Transaction.fromPSBT(base64.decode(body.signedArkTx));
      const spent = body.checkpointTxs.map((c) => Transaction.fromPSBT(base64.decode(c)).getInput(0)).map((i) => `${hex.encode(i.txid!)}:${i.index}`);
      submitted.push({ tx, spent });
      for (const c of coins) if (spent.includes(`${c.outpoint.txid}:${c.outpoint.vout}`)) c.isSpent = true;
      return reply("submit", () => ({ arkTxid: tx.id, finalArkTx: body.signedArkTx, signedCheckpointTxs: body.checkpointTxs }));
    }
    if (u.origin === url && init?.method === "POST" && u.pathname === "/v1/tx/finalize") return reply("finalize", () => ({}));
    unexpected.push(`${init?.method ?? "GET"} ${u.href}`);
    return new Response("unexpected request", { status: 500 });
  });

  const logs: Line[] = [];
  t.mock.method(console, "log", (line: string) => {
    try {
      logs.push(JSON.parse(line) as Line);
    } catch {
      logs.push({ raw: line });
    }
  });
  const dir = mkdtempSync(join(tmpdir(), "heroes-server-"));
  const manifestFile = join(dir, "world.json");
  const db = join(dir, "offers.db");
  writeFileSync(manifestFile, serializeManifest(manifest));
  let server: Awaited<ReturnType<typeof start>> | undefined;
  let stopped: Promise<void> | undefined;
  const stop = () => (stopped ??= (server ? server.stop() : Promise.resolve()).then(() => rmSync(dir, { recursive: true, force: true })));
  t.after(stop);

  const call = async (path: string, body?: unknown) => {
    const res = await realFetch(server!.url + path, body === undefined ? {} : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    return { status: res.status, stale: res.headers.get("x-heroes-stale"), body: (await res.json()) as Record<string, unknown> };
  };
  return {
    manifest, world, lanes, coins, fail, before, requests, submitted, unexpected, logs, add, stop, call,
    count: (kind: string) => requests.filter((r) => r.kind === kind).length,
    async start(tickMs = 20) {
      server = await start({ manifest: manifestFile, db, port: 0, tickMs });
    },
    ready: () => until("ready", async () => (await call("/api/ready")).status === 200),
    watched: () => {
      const read = new DatabaseSync(db, { readOnly: true });
      try {
        return read.prepare("SELECT script FROM offers ORDER BY script").all().map((r) => String(r.script));
      } finally {
        read.close();
      }
    },
    async destination(n: number) {
      const secret = new Uint8Array(32).fill(n);
      const key = schnorr.getPublicKey(secret);
      const program = keyOf(n + 50);
      const card = await signCard(world.worldId, program, async (digest) => schnorr.sign(digest, secret, new Uint8Array(32)));
      return { text: encodeDestination({ key, program, card }), script: world.offer(key, program).pkScript };
    },
    egg(round: number): Vtxo {
      const packets = [
        { type: () => Sheet.type, serialize: () => encode(Sheet, eggSheet(BASE, keyOf(70), keyOf(71))) },
        { type: () => State.type, serialize: () => encode(State, eggState(BASE, BigInt(round))) },
        Packet.create([AssetGroup.create(asset.AssetId.fromString(world.assets.hero), null, [asset.AssetInput.create(0, BASE)], [AssetOutput.create(0, BASE)], [])]),
      ];
      return add(paying(world.heroScript(BASE), CARRIER, 20, packets), { assets: [{ assetId: world.assets.hero, amount: BASE.toString() }] });
    },
  };
}

/** Waits until `later` kinds were all requested after the first request of `failed` made from now on. */
async function after(f: Awaited<ReturnType<typeof operator>>, failed: string, later: readonly string[]) {
  const from = f.requests.length;
  await until(`${later.join(", ")} after a failed ${failed}`, () => {
    const at = f.requests.findIndex((r, i) => i >= from && r.kind === failed);
    return at >= 0 && later.every((k) => f.requests.some((r, i) => i > at && r.kind === k));
  });
}

test("a coin at a watched address is summoned on the lane its value matches, whichever lane the address was registered for", async (t) => {
  const f = await operator(t);
  await f.start();
  await f.ready();
  const d = await f.destination(60);
  const lane = f.manifest.lanes[0]!;
  const offer = f.add(paying(d.script, lane.price + CARRIER, 30));
  assert.equal((await f.call("/api/offers", { destination: d.text, lane: "0" })).status, 200);
  assert.equal((await f.call("/api/offers", { destination: d.text, lane: "1" })).status, 200);
  await until("a summon", () => f.submitted.length > 0);
  await f.stop();
  const { tx, spent } = f.submitted[0]!;
  const at = (c: Vtxo) => `${c.outpoint.txid}:${c.outpoint.vout}`;
  assert.deepEqual(spent, [at(f.lanes[0]!), at(offer)]);
  assert.equal(tx.getOutput(2).amount, lane.price);
  assert.deepEqual(f.unexpected, []);
});

test("the offer scan asks the indexer for spendable coins only", async (t) => {
  const f = await operator(t);
  await f.start();
  await f.ready();
  const d = await f.destination(60);
  f.add(paying(d.script, f.manifest.lanes[0]!.price + CARRIER, 30));
  assert.equal((await f.call("/api/offers", { destination: d.text, lane: "0" })).status, 200);
  await until("the registration's read and two offer scans", () => f.count("offers") >= 3);
  await f.stop();
  assert.deepEqual(f.requests.filter((r) => r.kind === "offers").map((r) => r.url.searchParams.get("spendableOnly")), Array(f.count("offers")).fill("true"));
  assert.deepEqual(f.unexpected, []);
});

test("a tick phase that throws is logged and the phases after it still run", async (t) => {
  const f = await operator(t);
  f.egg(roundAt(nowSeconds() - 600, EVMNET));
  await f.start();
  await f.ready();
  const d = await f.destination(60);
  f.add(paying(d.script, f.manifest.lanes[0]!.price + CARRIER, 30));
  assert.equal((await f.call("/api/offers", { destination: d.text, lane: "0" })).status, 200);
  for (const [failed, later] of [["pending", ["heroes", "offers", "relay"]], ["heroes", ["offers", "relay"]], ["offers", ["relay"]]] as const) {
    f.fail.add(failed);
    await after(f, failed, later);
    f.fail.delete(failed);
  }
  await f.stop();
  for (const step of ["finish", "scan", "summon"]) assert.ok(f.logs.some((l) => l.step === step && /503/.test(l.error ?? "")), `${step} failure logged`);
  assert.deepEqual(f.unexpected, []);
});

test("ready waits for a scan that read every hero coin and lapses three ticks after the last complete one; hero answers say when they are stale", async (t) => {
  const f = await operator(t);
  const egg = f.egg(roundAt(nowSeconds() + 3_600, EVMNET));
  const read = `tx ${egg.outpoint.txid}`;
  f.fail.add(read);
  await f.start(100);
  await until("two failed reads of the hero coin", () => f.count(read) >= 2);
  const incomplete = await f.call("/api/ready");
  const missing = await f.call(`/api/heroes/${BASE}`);
  assert.equal(incomplete.status, 503);
  assert.ok((incomplete.body.blockers as string[]).some((b) => /hero/.test(b)), JSON.stringify(incomplete.body));
  assert.deepEqual([missing.status, missing.stale], [404, "1"]);

  f.fail.delete(read);
  await f.ready();
  let fresh = missing;
  await until("a hero answer from a complete, fresh view", async () => (fresh = await f.call(`/api/heroes/${BASE}`)).status === 200 && fresh.stale === null);

  f.fail.add("heroes");
  await until("not ready", async () => (await f.call("/api/ready")).status === 503);
  const stale = await f.call(`/api/heroes/${BASE}`);
  assert.deepEqual([stale.status, stale.stale], [200, "1"]);
  assert.deepEqual(stale.body, fresh.body);
  f.fail.delete("heroes");
  await f.ready();
  await f.stop();
  assert.deepEqual(f.unexpected, []);
});

test("a tick that works two and a half intervals after its scan leaves the server ready: the view ages from the end of that tick", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const f = await operator(t);
  f.egg(roundAt(nowSeconds() - 600, EVMNET));
  const tickMs = 100;
  // The clock moves only here: the relays take 2.5 intervals in the hatch, and one idle interval passes before each scan.
  f.before.set("relay", () => t.mock.timers.tick(2.5 * tickMs / EVMNET_RELAYS.length));
  const atScan: string[] = [];
  f.before.set("heroes", async () => {
    t.mock.timers.tick(tickMs);
    atScan.push(((await f.call("/api/ready")).body.blockers as string[] | undefined)?.join(", ") ?? "ready");
  });
  await f.start(tickMs);
  await until("four scans", () => atScan.length >= 4);
  await f.stop();
  assert.deepEqual(atScan.slice(0, 4), ["hero view incomplete", "ready", "ready", "ready"]);
  assert.deepEqual(f.unexpected, []);
});

test("the relay log forgets a serial once a scan no longer finds it an egg", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const f = await operator(t);
  const egg = f.egg(roundAt(nowSeconds() - 600, EVMNET));
  const failures = () => f.logs.filter((l) => l.step === "hatch" && l.error);
  await f.start();
  await until("a relay failure logged", () => failures().length === 1);
  egg.isSpent = true;
  const scans = f.count("heroes");
  await until("two scans without the egg", () => f.count("heroes") >= scans + 2);
  egg.isSpent = false;
  const asked = f.count("relay");
  await until("the relays asked again", () => f.count("relay") >= asked + EVMNET_RELAYS.length);
  await f.stop();
  assert.equal(failures().length, 2, "within ten minutes, so only a forgotten serial is logged again");
  assert.deepEqual(f.unexpected, []);
});

test("when every relay fails for a due egg the server logs its serial, round and the relays' errors, at most once every ten minutes", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const f = await operator(t);
  const round = roundAt(nowSeconds() - 600, EVMNET);
  f.egg(round);
  await f.start();
  const failures = () => f.logs.filter((l) => l.step === "hatch" && l.error);
  await until("relays asked on three ticks", () => f.count("relay") >= 3 * EVMNET_RELAYS.length);
  assert.equal(failures().length, 1);
  const line = failures()[0]!;
  assert.deepEqual([line.serial, line.round], [BASE.toString(), round]);
  for (const relay of EVMNET_RELAYS) assert.ok(line.error!.includes(relay), line.error);
  t.mock.timers.tick(10 * 60_000);
  await until("a second failure line", () => failures().length === 2);
  await f.stop();
  assert.deepEqual(f.unexpected, []);
});

test("a watch is removed once its address has had no unspent coin for 24 hours since it was registered or last seen holding one", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const f = await operator(t);
  const holding = await f.destination(60);
  const idle = await f.destination(61);
  await f.start();
  await f.ready();
  const paid = [holding, idle].map((d, i) => f.add(paying(d.script, f.manifest.lanes[0]!.price + CARRIER, 32 + i)));
  for (const d of [holding, idle]) assert.equal((await f.call("/api/offers", { destination: d.text, lane: "0" })).status, 200);
  for (const c of paid) c.isSpent = true;
  const coin = f.add(paying(holding.script, 1_000n, 31));
  const scanned = async () => {
    const n = f.count("offers");
    await until("two offer scans", () => f.count("offers") >= n + 2);
  };
  const both = [hex.encode(holding.script), hex.encode(idle.script)].sort();

  await scanned();
  t.mock.timers.tick(24 * 3_600_000 - 1);
  await scanned();
  assert.deepEqual(f.watched(), both);
  t.mock.timers.tick(1);
  await scanned();
  assert.deepEqual(f.watched(), [hex.encode(holding.script)]);

  coin.isSpent = true;
  t.mock.timers.tick(24 * 3_600_000 - 1);
  await scanned();
  assert.deepEqual(f.watched(), [hex.encode(holding.script)]);
  t.mock.timers.tick(1);
  await until("the last watch removed", () => f.watched().length === 0);
  await f.stop();
  assert.deepEqual(f.unexpected, []);
});
