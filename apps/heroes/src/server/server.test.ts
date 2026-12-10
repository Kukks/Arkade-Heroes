import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";
import { schnorr } from "@noble/curves/secp256k1.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { concatBytes } from "@noble/hashes/utils.js";
import { base64, hex } from "@scure/base";
import { CSVMultisigTapscript, Extension, Transaction, asset, type ExtensionPacket } from "@arkade-os/sdk";
import { EVMNET, EVMNET_RELAYS, roundAt, timeOfRound } from "@arkade/beacon";
import { Mode, Roll, Sheet, State, decode, encode, type RecordData } from "@arkade/packet-state";
import { gen0Genome } from "../engine/genome.ts";
import type { OperatorOverview } from "../operator.ts";
import { p2tr } from "../world/address.ts";
import { decodeDestination, encodeDestination, signCard } from "../world/card.ts";
import { DUEL_LEAD, duelTerms, revealed, type Pair } from "../world/duel.ts";
import { planManifest } from "../world/genesis.ts";
import { NO_ASSET, itemOffer, itemTermsJson } from "../world/items.ts";
import { BASE, CARRIER, LANE_FLOOR, OFFER_FLOOR, bidTerms, cleared, eggSheet, eggState, entered, entryRoll, listingDigest, serialOf, sessionId } from "../world/kernel.ts";
import { encodeListing } from "../world/listings.ts";
import { serializeManifest } from "../world/manifest.ts";
import { connect, openWorld, programsOf, type Deps, type World } from "../world/world.ts";
import { bindKey, signBind } from "../../test/bind-signature.ts";
import { LANE_WINDOW, READS_PER_ROUND } from "./renewals.ts";
import { start, type Config } from "./server.ts";

const realFetch = globalThis.fetch;
const GRACE_MS = 5_000;
const DRAND = JSON.parse(readFileSync(new URL("../../../../packages/beacon/vectors/evmnet.json", import.meta.url), "utf8")) as { round: number; signature: string };
// A duel started at the vector's round must still fit the session cap, so these tests run at that round, not today.
const AT_ROUND = (timeOfRound(DRAND.round, EVMNET) + 60) * 1000;

interface Vtxo {
  readonly outpoint: { readonly txid: string; readonly vout: number };
  readonly amount: string;
  readonly script: string;
  readonly assets?: readonly { readonly assetId: string; readonly amount: string }[];
  readonly arkTxid?: string;
  isSpent?: boolean;
  isSwept?: boolean;
  isUnrolled?: boolean;
  expiresAt?: string | undefined;
  readonly createdAt?: string;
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
async function operator(t: TestContext, prices = [10_000n, 20_000n]) {
  const url = `http://operator-${++operators}.test`;
  const signer = keyOf(1);
  const info = {
    signerPubkey: "02" + hex.encode(signer), network: "regtest", unilateralExitDelay: "10",
    checkpointTapscript: hex.encode(CSVMultisigTapscript.encode({ timelock: { type: "blocks", value: 10n }, pubkeys: [signer] }).script),
  };
  const deps: Deps = { operator: { getInfo: async () => ({ ...info, unilateralExitDelay: 10n }) } as unknown as Deps["operator"], indexer: {} as Deps["indexer"] };
  const publisher = keyOf(2);
  const vault = (await connect(deps)).contract(programsOf(deps).vault, { publisherKey: publisher }).pkScript;
  const plan = prices.map((price, i) => ({ seqSupply: 1_000n, gen0: 1_000n, treasury: keyOf(3 + i), price }));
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
  const manifest = await planManifest(deps,
    url, genesis.id, publisher, plan, 43_200, wilds);
  const world = await openWorld(manifest, deps);

  const txs = new Map<string, string>();
  const coins: Vtxo[] = [];
  const add = (tx: Transaction, extra: Partial<Vtxo> = {}): Vtxo => {
    txs.set(tx.id, base64.encode(tx.toPSBT()));
    const out = tx.getOutput(0);
    const c: Vtxo = { outpoint: { txid: tx.id, vout: 0 }, amount: String(out.amount), script: hex.encode(out.script!), expiresAt: String(nowSeconds() + 90_000), ...extra };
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
  const relay = { body: {} as unknown };
  const ctrlPending: Vtxo[] = [];
  const itemPending: Vtxo[] = [];
  const requests: { kind: string; url: URL }[] = [];
  const submitted: { tx: Transaction; spent: string[] }[] = [];
  const intents: Transaction[] = [];
  const unexpected: string[] = [];
  const moduleScripts = new Set(manifest.modules?.map((entry) => entry.script));
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const u = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const reply = async (kind: string, body: () => unknown) => {
      requests.push({ kind, url: u });
      await before.get(kind)?.();
      return fail.has(kind) ? unavailable() : Response.json(body());
    };
    const q = u.searchParams;
    if (EVMNET_RELAYS.some((r) => u.href.startsWith(r))) return reply("relay", () => relay.body);
    if (u.origin === url && u.pathname === "/v1/info") return reply("info", () => info);
    const one = u.pathname.match(/^\/v1\/indexer\/virtualTx\/([0-9a-f]{64})$/)?.[1];
    if (u.origin === url && one && txs.has(one)) return reply(`tx ${one}`, () => ({ txs: [txs.get(one)] }));
    const many = q.getAll("txids");
    if (u.origin === url && u.pathname === "/v1/indexer/virtualTxs" && many.every((id) => txs.has(id))) return reply("txs", () => ({ txs: many.map((id) => txs.get(id)) }));
    if (u.origin === url && u.pathname === "/v1/indexer/vtxos") {
      const outpoints = q.getAll("outpoints"), scripts = q.getAll("scripts"), assetId = q.get("assetIds");
      // As the operator filters a listing: spendable leaves out the swept coins, renewable keeps them.
      const spendable = (c: Vtxo) => q.get("renewableOnly") === "true" ? !(c.isSpent || c.isUnrolled)
        : q.get("spendableOnly") !== "true" || !(c.isSpent || c.isSwept || c.isUnrolled);
      const wire = (c: Vtxo) => ({ createdAt: "0", expiresAt: null, isPreconfirmed: true, isSwept: false, isUnrolled: false, commitmentTxids: [], ...c, isSpent: c.isSpent === true });
      if (outpoints.length) return reply("outpoint", () => ({ vtxos: coins.filter((c) => outpoints.includes(`${c.outpoint.txid}:${c.outpoint.vout}`)).map(wire) }));
      if (scripts.length && q.get("pendingOnly") === "true") return reply("item pending", () => ({ vtxos: itemPending.filter((c) => scripts.includes(c.script)) }));
      if (scripts.length) {
        const kind = q.has("renewableOnly") && scripts.every((script) => moduleScripts.has(script)) ? "module pools" : "offers";
        return reply(kind, () => ({ vtxos: coins.filter((c) => scripts.includes(c.script) && spendable(c)) }));
      }
      if (assetId && q.get("pendingOnly") === "true") return reply("pending", () => ({ vtxos: assetId === world.assets.heroCtrl ? ctrlPending : [] }));
      if (assetId && q.get("renewableOnly") === "true") {
        return reply("live", () => ({ vtxos: coins.filter((c) => !c.isSpent && !c.isUnrolled && c.assets?.some((a) => a.assetId === assetId)).map(wire) }));
      }
      const unfiltered = !["spendableOnly", "spentOnly", "recoverableOnly", "renewableOnly"].some((k) => q.has(k));
      if (assetId && (unfiltered || q.get("spendableOnly") === "true")) {
        return reply(assetId === world.assets.hero ? "heroes" : "lanes", () => ({ vtxos: coins.filter((c) => spendable(c) && c.assets?.some((a) => a.assetId === assetId)).map(wire) }));
      }
    }
    if (u.origin === url && init?.method === "POST" && u.pathname === "/v1/tx/submit") {
      if (fail.has("submit")) return reply("submit", () => ({}));
      const body = JSON.parse(String(init.body)) as { signedArkTx: string; checkpointTxs: string[] };
      const tx = Transaction.fromPSBT(base64.decode(body.signedArkTx));
      const spent = body.checkpointTxs.map((c) => Transaction.fromPSBT(base64.decode(c)).getInput(0)).map((i) => `${hex.encode(i.txid!)}:${i.index}`);
      submitted.push({ tx, spent });
      for (const c of coins) if (spent.includes(`${c.outpoint.txid}:${c.outpoint.vout}`)) c.isSpent = true;
      return reply("submit", () => ({ arkTxid: tx.id, finalArkTx: body.signedArkTx, signedCheckpointTxs: body.checkpointTxs }));
    }
    if (u.origin === url && init?.method === "POST" && u.pathname === "/v1/tx/finalize") return reply("finalize", () => ({}));
    if (u.origin === url && u.pathname === "/v1/batch/events") {
      requests.push({ kind: "events", url: u });
      return unavailable();
    }
    if (u.origin === url && init?.method === "POST" && u.pathname === "/v1/batch/registerIntent") {
      requests.push({ kind: "intent", url: u });
      intents.push(Transaction.fromPSBT(base64.decode((JSON.parse(String(init.body)) as { intent: { proof: string } }).intent.proof)));
      await before.get("intent")?.();
      return new Response("no batch in this test", { status: 400 });
    }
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
    manifest, manifestFile, world, lanes, coins, fail, before, relay, ctrlPending, itemPending, requests, submitted, intents, unexpected, logs, add, stop, call,
    count: (kind: string) => requests.filter((r) => r.kind === kind).length,
    async start(tickMs = 20, publisherKey?: string, port = 0, web?: Pick<Config, "adminHost" | "adminPort" | "web" | "adminWeb" | "adminToken">) {
      server = await start({ manifest: manifestFile, db, port, tickMs, publisherKey, ...web });
      return server.url;
    },
    adminUrl: () => server?.adminUrl,
    webRoots() {
      const web = join(dir, "public");
      const adminWeb = join(dir, "operator");
      mkdirSync(web);
      mkdirSync(adminWeb);
      writeFileSync(join(web, "index.html"), "Public game fixture");
      writeFileSync(join(adminWeb, "operator.html"), "Operator fixture");
      return { web, adminWeb };
    },
    ready: () => until("ready", async () => (await call("/api/ready")).status === 200),
    watched: (table: "offers" | "items" = "offers") => {
      const read = new DatabaseSync(db, { readOnly: true });
      try {
        return read.prepare(`SELECT script FROM ${table} ORDER BY script`).all().map((r) => String(r.script));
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
    /** A coin at output 0 of a two-input transaction whose input 0 spent, through its checkpoint, a coin at `spent`: the world's own when that is its script. */
    stepped(script: Uint8Array, spent: Uint8Array, n: number, extra: Partial<Vtxo> = {}): Vtxo {
      const prev = { txid: hex.encode(sha256(Uint8Array.of(n >> 8, n & 0xff))), vout: 0 };
      coins.push({ outpoint: prev, amount: String(CARRIER), script: hex.encode(spent), isSpent: true });
      const checkpoint = new Transaction();
      checkpoint.addInput({ txid: hex.decode(prev.txid), index: 0 });
      checkpoint.addOutput({ script: spent, amount: CARRIER });
      txs.set(checkpoint.id, base64.encode(checkpoint.toPSBT()));
      const tx = new Transaction();
      tx.addInput({ txid: hex.decode(checkpoint.id), index: 0 });
      tx.addInput({ txid: hex.decode(prev.txid), index: 1 });
      tx.addOutput({ script, amount: CARRIER });
      return add(tx, extra);
    },
    egg(round: number): Vtxo {
      const packets = [
        { type: () => Sheet.type, serialize: () => encode(Sheet, eggSheet(BASE, keyOf(70), keyOf(71))) },
        { type: () => State.type, serialize: () => encode(State, eggState(BASE, BigInt(round))) },
        Packet.create([AssetGroup.create(asset.AssetId.fromString(world.assets.hero), null, [asset.AssetInput.create(0, BASE)], [AssetOutput.create(0, BASE)], [])]),
      ];
      return add(paying(world.heroScript(BASE), CARRIER, 20, packets), { assets: [{ assetId: world.assets.hero, amount: BASE.toString() }] });
    },
    /** One transaction holding these heroes at outputs 0.., with their records in that order. */
    session(heroes: readonly { sheet: RecordData; state: RecordData }[], rolls: readonly RecordData[], seed: number): Vtxo[] {
      const serials = heroes.map((h) => h.sheet.serial as bigint);
      const packet = (type: number, records: Uint8Array[]) => ({ type: () => type, serialize: () => concatBytes(...records) });
      const tx = new Transaction();
      tx.addInput({ txid: new Uint8Array(32).fill(seed), index: 0 });
      for (const s of serials) tx.addOutput({ script: world.heroScript(s), amount: CARRIER });
      tx.addOutput(Extension.create([
        packet(Sheet.type, heroes.map((h) => encode(Sheet, h.sheet))), packet(State.type, heroes.map((h) => encode(State, h.state))),
        packet(Roll.type, rolls.map((r) => encode(Roll, r))),
        Packet.create([AssetGroup.create(asset.AssetId.fromString(world.assets.hero), null,
          [asset.AssetInput.create(0, serials.reduce((a, b) => a + b))], serials.map((s, vout) => AssetOutput.create(vout, s)), [])]),
      ]).txOut());
      txs.set(tx.id, base64.encode(tx.toPSBT()));
      return serials.map((s, vout) => {
        const c: Vtxo = { outpoint: { txid: tx.id, vout }, amount: String(CARRIER), script: hex.encode(world.heroScript(s)), assets: [{ assetId: world.assets.hero, amount: s.toString() }] };
        coins.push(c);
        return c;
      });
    },
  };
}

function entrant(world: World, serial: bigint, s: { module: Uint8Array; t: bigint; length: bigint; partner?: bigint; sid?: Uint8Array }) {
  const state = entered({ ...eggState(serial, 0n), mode: Mode.IDLE }, {
    module: s.module, stake: 0n, death: 0n, energy: 0n, length: s.length, terms: new Uint8Array(32), t: s.t, value: CARRIER,
    seq: 1n, sessionNonce: 1n, sessionId: s.sid ?? sessionId(serial, 1n), partner: s.partner ?? 0n,
  });
  return { sheet: { ...eggSheet(serial, keyOf(70), keyOf(71)), genome: gen0Genome(sha256(world.heroScript(serial))) }, state };
}

const outpointOf = (c: Vtxo) => `${c.outpoint.txid}:${c.outpoint.vout}`;
const packetOf = (tx: Transaction, type: number) => Extension.fromTx(tx).getPackets().find((p) => p.type() === type)!.serialize();

/** Waits until `later` kinds were all requested after the first request of `failed` made from now on. */
async function after(f: Awaited<ReturnType<typeof operator>>, failed: string, later: readonly string[]) {
  const from = f.requests.length;
  await until(`${later.join(", ")} after a failed ${failed}`, () => {
    const at = f.requests.findIndex((r, i) => i >= from && r.kind === failed);
    return at >= 0 && later.every((k) => f.requests.some((r, i) => i > at && r.kind === k));
  });
}

async function configureParallelSummons(f: Awaited<ReturnType<typeof operator>>) {
  const admin = f.adminUrl()!;
  const overview = async () => await (await realFetch(`${admin}/api/admin/overview`)).json() as OperatorOverview;
  const { settings } = await overview();
  const saved = await realFetch(`${admin}/api/admin/settings`, {
    method: "PUT",
    headers: { Origin: admin, "Content-Type": "application/json" },
    body: JSON.stringify({ ...settings, preferredLane: "1", summonConcurrency: 2 }),
  });
  assert.equal(saved.status, 200);
  return overview;
}

test("the health check answers 503 while the world opens and 200 once ready", async (t) => {
  const f = await operator(t);
  const socket = createServer();
  await new Promise<void>((resolve, reject) => socket.once("error", reject).listen(0, resolve));
  const { port } = socket.address() as AddressInfo;
  await new Promise<void>((resolve) => socket.close(() => resolve()));
  let markOpening!: () => void;
  let release!: () => void;
  const opening = new Promise<void>((resolve) => { markOpening = resolve; });
  const blocked = new Promise<void>((resolve) => { release = resolve; });
  f.before.set("info", () => {
    markOpening();
    return blocked;
  });

  const starting = f.start(1000, undefined, port);
  try {
    await Promise.race([opening, starting]);
    const res = await realFetch(`http://localhost:${port}/api/ready`);
    assert.equal(res.status, 503);
    assert.deepEqual(await res.json(), { ready: false, blockers: ["world opening"] });
  } finally {
    release();
    await starting;
  }
  await f.ready();
  assert.equal((await f.call("/api/ready")).body.ready, true);
});

test("world.json keeps the manifest bytes used to pin the page", async (t) => {
  const f = await operator(t);
  const manifest = serializeManifest(f.manifest).replaceAll("\n", "\r\n") + "\r\n";
  writeFileSync(f.manifestFile, manifest);
  const base = await f.start();
  assert.equal(await (await realFetch(`${base}/world.json`)).text(), manifest);
});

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

test("the private console reads audited lanes and routes a matching payment to the saved preferred lane", async (t) => {
  const f = await operator(t, [10_000n, 10_000n]);
  const token = "0123456789abcdef0123456789abcdef";
  const auth = { Authorization: `Basic ${btoa(`operator:${token}`)}` };
  const base = await f.start(20, undefined, 0, { adminPort: 0, adminToken: token, ...f.webRoots() });
  const admin = f.adminUrl()!;
  assert.match(admin, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.notEqual(new URL(admin).port, new URL(base).port);
  assert.equal(f.logs.find(({ step }) => step === "listening")?.adminBind, `0.0.0.0:${new URL(admin).port}`);
  assert.equal(await (await realFetch(base)).text(), "Public game fixture");
  assert.equal(await (await realFetch(admin)).text(), "Operator fixture");
  const iface = Object.values(networkInterfaces()).flat().find((i) => i?.family === "IPv4" && !i.internal);
  const external = new URL(admin);
  if (iface) external.hostname = iface.address;
  if (iface) assert.equal((await realFetch(external)).status, 401);
  assert.equal(await (await realFetch(external, { headers: auth })).text(), "Operator fixture");
  for (const path of ["/operator.html", "/api/admin/overview", "/api/admin/settings"]) {
    assert.equal((await realFetch(base + path)).status, 404);
  }
  assert.equal((await realFetch(base + "/api/admin/settings", { method: "PUT" })).status, 404);
  assert.equal((await realFetch(admin + "/world.json")).status, 404);
  await f.ready();
  const overview = () => realFetch(new URL("/api/admin/overview", external), { headers: auth });
  const response = await overview();
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Access-Control-Allow-Origin"), null);
  const before = await response.json() as OperatorOverview;
  assert.ok(before.laneCheckedAt);
  assert.deepEqual(before.lanes.map((lane) => [lane.status, lane.remainingGen0, lane.receipts?.sats]), [
    ["open", "1000", "0"], ["open", "1000", "0"],
  ]);
  const preferred = f.manifest.lanes[1]!;
  const save = await realFetch(new URL("/api/admin/settings", external), {
    method: "PUT",
    headers: { ...auth, Origin: external.origin, "Content-Type": "application/json" },
    body: JSON.stringify({ ...before.settings, preferredLane: String(preferred.id) }),
  });
  assert.equal(save.status, 200);
  const destination = await f.destination(60);
  f.add(paying(destination.script, preferred.price + CARRIER, 31));
  assert.equal((await f.call("/api/offers", { destination: destination.text, lane: "0" })).status, 200);
  await until("a completed summon metric", async () => {
    const data = await (await overview()).json() as OperatorOverview;
    return data.activity.counts.find(({ action }) => action === "Summons")?.count === 1;
  });
  const control = f.lanes[1]!.outpoint;
  assert.equal(f.submitted[0]?.spent[0], `${control.txid}:${control.vout}`);
  assert.deepEqual(f.unexpected, []);
});

test("the operator listener can be restricted to loopback", async (t) => {
  const f = await operator(t);
  await f.start(20, undefined, 0, { adminHost: "127.0.0.1", adminPort: 0 });
  const admin = new URL(f.adminUrl()!);
  assert.equal(f.logs.find(({ step }) => step === "listening")?.adminBind, `127.0.0.1:${admin.port}`);
  assert.equal((await realFetch(new URL("/api/admin/overview", admin))).status, 200);
});

test("an operator token under 32 characters stops the server before it opens anything", async () => {
  await assert.rejects(start({ manifest: "unused.json", db: "unused.sqlite", port: 0, tickMs: 20, adminPort: 0, adminToken: "short" }), /at least 32 characters/);
});

test("parallel summons use distinct inputs in preferred order and respect the configured limit", async (t) => {
  const f = await operator(t, [10_000n, 10_000n, 10_000n]);
  await f.start(20, undefined, 0, { adminPort: 0 });
  await f.ready();
  const overview = await configureParallelSummons(f);
  const owner = await f.destination(60);
  const amount = f.manifest.lanes[0]!.price + CARRIER;
  const first = f.add(paying(owner.script, amount, 30));
  const second = f.add(paying(owner.script, amount, 31));
  const third = f.add(paying(owner.script, amount, 32));
  let release!: () => void;
  const barrier = new Promise<void>((resolve) => { release = resolve; });
  f.before.set("finalize", () => barrier);
  const completed = async () => (await overview()).activity.counts.find(({ action }) => action === "Summons")?.count;
  try {
    assert.equal((await f.call("/api/offers", { destination: owner.text, lane: "0" })).status, 200);
    await until("two blocked summon finalizations", () => f.count("finalize") >= 2);
    assert.equal(await completed(), 0);
    assert.deepEqual(f.submitted.map(({ spent }) => spent).sort(), [
      [outpointOf(f.lanes[1]!), outpointOf(first)],
      [outpointOf(f.lanes[0]!), outpointOf(second)],
    ].sort());
  } finally {
    release();
  }
  await until("all summons recorded after finalization", async () => await completed() === 3);
  assert.deepEqual(f.submitted[2]?.spent, [outpointOf(f.lanes[2]!), outpointOf(third)]);
  assert.deepEqual(f.unexpected, []);
});

test("an uncertain summon finalization keeps a lone payment off the other parallel lane", async (t) => {
  const f = await operator(t, [10_000n, 10_000n]);
  await f.start(20, undefined, 0, { adminPort: 0 });
  await f.ready();
  await configureParallelSummons(f);
  const owner = await f.destination(60);
  const offer = f.add(paying(owner.script, f.manifest.lanes[0]!.price + CARRIER, 30));
  f.fail.add("finalize");
  f.before.set("finalize", () => { offer.isSpent = false; });
  assert.equal((await f.call("/api/offers", { destination: owner.text, lane: "0" })).status, 200);
  await until("the uncertain summon logged", () => f.logs.some((line) => line.step === "summon" && line.refused));
  const scans = f.count("offers");
  await until("a later scan still listing the payment", () => f.count("offers") > scans);
  assert.deepEqual(f.submitted.map(({ spent }) => spent), [[outpointOf(f.lanes[1]!), outpointOf(offer)]]);
  assert.deepEqual(f.unexpected, []);
});

test("an offer within OFFER_FLOOR plus a minute of expiry, or of unknown expiry, is skipped and logged once with its expiry; a fresh one is summoned", async (t) => {
  const f = await operator(t);
  await f.start();
  await f.ready();
  const d = await f.destination(60);
  const cost = f.manifest.lanes[0]!.price + CARRIER;
  const near = f.add(paying(d.script, cost, 32));
  assert.equal((await f.call("/api/offers", { destination: d.text, lane: "0" })).status, 200);
  near.expiresAt = String(nowSeconds() + OFFER_FLOOR + 60);
  const unknown = f.add(paying(d.script, cost, 33), { expiresAt: undefined });
  const at = (c: Vtxo) => `${c.outpoint.txid}:${c.outpoint.vout}`;
  const lines = (c: Vtxo) => f.logs.filter((l) => l.offer === at(c) && l.skipped);
  await until("both offers skipped", () => lines(near).length > 0 && lines(unknown).length > 0);
  const n = f.count("offers");
  await until("two more offer scans", () => f.count("offers") >= n + 2);
  assert.deepEqual([lines(near).map((l) => l.expiresAt), lines(unknown).map((l) => l.expiresAt)], [[Number(near.expiresAt)], [null]]);
  assert.equal(f.submitted.length, 0);
  const fresh = f.add(paying(d.script, cost, 34));
  await until("a summon", () => f.submitted.length > 0);
  await f.stop();
  assert.deepEqual(f.submitted.map((s) => s.spent), [[at(f.lanes[0]!), at(fresh)]]);
  assert.deepEqual(f.unexpected, []);
});

test("no summon is built while the lane coin is within LANE_FLOOR plus a minute of expiry, and that coin is logged once", async (t) => {
  const f = await operator(t);
  const lane = f.lanes[0]!;
  lane.expiresAt = String(nowSeconds() + LANE_FLOOR + 60);
  await f.start();
  await f.ready();
  const d = await f.destination(60);
  const offer = f.add(paying(d.script, f.manifest.lanes[0]!.price + CARRIER, 35));
  assert.equal((await f.call("/api/offers", { destination: d.text, lane: "0" })).status, 200);
  const at = (c: Vtxo) => `${c.outpoint.txid}:${c.outpoint.vout}`;
  const lines = () => f.logs.filter((l) => l.laneCoin === at(lane));
  await until("the lane skipped", () => lines().length > 0);
  const n = f.count("offers");
  await until("two more offer scans", () => f.count("offers") >= n + 2);
  assert.deepEqual(lines().map((l) => l.expiresAt), [Number(lane.expiresAt)]);
  assert.equal(f.submitted.length, 0);
  lane.expiresAt = String(nowSeconds() + 86_400);
  await until("a summon", () => f.submitted.length > 0);
  await f.stop();
  assert.deepEqual(f.submitted.map((s) => s.spent), [[at(lane), at(offer)]]);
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

test("an offer with only a wrong-value coin is dropped on its second complete miss with a failed read between them", async (t) => {
  const f = await operator(t);
  const d = await f.destination(60);
  await f.start();
  await f.ready();
  const paid = f.add(paying(d.script, f.manifest.lanes[0]!.price + CARRIER, 32));
  f.add(paying(d.script, 1_000n, 31));
  const watchedBeforeScan: string[][] = [];
  f.before.set("offers", () => {
    if (f.count("offers") === 1) return;
    paid.isSpent = true;
    watchedBeforeScan.push(f.watched());
    if (watchedBeforeScan.length === 2) f.fail.add("offers");
    else f.fail.delete("offers");
  });
  assert.equal((await f.call("/api/offers", { destination: d.text, lane: "0" })).status, 200);

  await ticks(f, 4);
  assert.deepEqual(f.watched(), []);
  await f.stop();
  assert.deepEqual(watchedBeforeScan, Array.from({ length: 3 }, () => [hex.encode(d.script)]));
  assert.equal(f.logs.filter((l) => l.step === "summon" && /503/.test(l.error ?? "")).length, 1);
  assert.deepEqual(f.submitted, []);
  assert.deepEqual(f.unexpected, []);
});

const ticks = async (f: Awaited<ReturnType<typeof operator>>, n: number) => {
  const from = f.count("heroes");
  await until(`${n} more ticks`, () => f.count("heroes") >= from + n);
};

test("an accepted item spend is completed after its watch is dropped and the grace period ends", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const f = await operator(t);
  await f.start();
  await f.ready();
  const terms = {
    giveAsset: f.manifest.wilds.trophy, giveAmount: 3n, wantAsset: NO_ASSET, wantAmount: 0n, wantValue: 2_000n,
    makerKey: keyOf(60), makerProgram: keyOf(61), notAfter: BigInt(nowSeconds() + 3_600),
  };
  const offer = itemOffer(f.world, terms);
  const paid = f.add(paying(offer.pkScript, CARRIER, 31), { assets: [{ assetId: terms.giveAsset, amount: "3" }] });
  assert.equal((await f.call("/api/items", { ...itemTermsJson(terms), address: offer.address })).status, 200);
  assert.deepEqual(f.watched("items"), [paid.script]);

  const checkpoint = new Transaction();
  checkpoint.addInput({ txid: hex.decode(paid.outpoint.txid), index: paid.outpoint.vout });
  checkpoint.addOutput({ script: offer.pkScript, amount: CARRIER });
  f.add(checkpoint, { isSpent: true });
  const accepted = new Transaction();
  accepted.addInput({ txid: hex.decode(checkpoint.id), index: 0 });
  accepted.addOutput({ script: p2tr(terms.makerProgram), amount: CARRIER });
  f.add(accepted);
  paid.isSpent = true;
  f.itemPending.push({ ...paid, arkTxid: accepted.id });
  f.before.set("finalize", () => { f.itemPending.length = 0; });

  await ticks(f, 3);
  assert.deepEqual(f.watched("items"), []);
  assert.ok(f.count("item pending") > 0);
  assert.equal(f.count("finalize"), 0);

  t.mock.timers.tick(3_000);
  await ticks(f, 2);
  await f.stop();
  assert.equal(f.count("finalize"), 1);
  assert.ok(f.logs.some((l) => l.step === "finish" && l.arkTxid === accepted.id && l.ok === true));
  assert.deepEqual(f.unexpected, []);
});

test("without a publisher key the server says so once, and ready carries it as a warning, not a blocker; nothing is renewed", async (t) => {
  const f = await operator(t);
  await f.start();
  await f.ready();
  await ticks(f, 3);
  const ready = await f.call("/api/ready");
  await f.stop();
  const said = f.logs.filter((l) => l.step === "renew");
  assert.equal(said.length, 1);
  assert.match(String(said[0]!.warning), /^no publisher key: /);
  assert.deepEqual([ready.status, ready.body], [200, { ready: true, warnings: [said[0]!.warning] }]);
  assert.equal(f.count("intent"), 0);
  assert.deepEqual(f.unexpected, []);
});

test("with the publisher key each due lane, stock and pool coin gets its own intent, logged by outpoint, retried no sooner than a minute; the key shows nowhere", async (t) => {
  const f = await operator(t);
  const stock = f.add(paying(f.world.wilds.pkScript, 11_220n, 40), { assets: [{ assetId: f.manifest.wilds.trophy, amount: "100" }] });
  const pool = f.add(paying(f.world.duel.pkScript, CARRIER, 41));
  // The operator lists no expiry for these, and a coin of unknown expiry is due.
  for (const c of [...f.lanes, stock, pool]) delete c.expiresAt;
  const key = "02".repeat(32);
  await f.start(20, key);
  await f.ready();
  const ready = await f.call("/api/ready");
  const due = [...f.lanes, stock, pool].map((c) => `${c.outpoint.txid}:${c.outpoint.vout}`);
  const renewals = () => f.logs.filter((l) => l.step === "renew");
  await until("a renewal logged for each coin", () => renewals().length >= due.length);
  await ticks(f, 3);
  await f.stop();
  assert.equal(ready.body.warnings, undefined);
  assert.deepEqual(renewals().map((l) => [l.coin, l.kind]).sort(), due.map((c, i) => [c, ["lane", "lane", "stock", "pool"][i]]).sort());
  assert.ok(renewals().every((l) => l.refused === "Failed to register intent: no batch in this test"), JSON.stringify(renewals()));
  assert.deepEqual(f.intents.map((p) => `${hex.encode(p.getInput(1).txid!)}:${p.getInput(1).index}`).sort(), [...due].sort());
  for (const shown of [JSON.stringify(f.logs), JSON.stringify(ready.body)]) assert.ok(!shown.toLowerCase().includes(key));
  assert.deepEqual(f.unexpected, []);
});

test("a lane whose control coin can no longer be spent closes, not the world: the server is ready, summons on the open lane only, and renews no coin it cannot spend", async (t) => {
  const f = await operator(t);
  const unspendable = { isUnrolled: true };
  const [closed, open] = f.lanes as [Vtxo, Vtxo];
  Object.assign(closed, unspendable);
  const stock = f.add(paying(f.world.wilds.pkScript, 11_220n, 40), { assets: [{ assetId: f.manifest.wilds.trophy, amount: "100" }], ...unspendable });
  const pool = f.add(paying(f.world.duel.pkScript, CARRIER, 41), unspendable);
  for (const c of [...f.lanes, stock, pool]) delete c.expiresAt;
  await f.start(20, "02".repeat(32));
  await until("ready", async () => (await f.call("/api/ready")).status === 200, Infinity);
  const d = await f.destination(60);
  const [, dear] = f.manifest.lanes.map((l, i) => f.add(paying(d.script, l.price + CARRIER, 30 + i)));
  assert.equal((await f.call("/api/offers", { destination: d.text, lane: "1" })).status, 200);
  await until("a summon and a renewal", () => f.submitted.length > 0 && f.logs.some((l) => l.step === "renew"), Infinity);
  const scans = f.count("offers");
  await until("three more offer scans", () => f.count("offers") >= scans + 3, Infinity);
  await f.stop();
  assert.deepEqual(f.logs.filter((l) => l.step === "audit").map((l) => [l.passed, l.closed]), [[true, ["0"]]]);
  assert.deepEqual(f.submitted.map((s) => s.spent), [[outpointOf(open), outpointOf(dear!)]]);
  assert.deepEqual(f.logs.filter((l) => l.step === "renew").map((l) => l.coin), [outpointOf(open)]);
  assert.deepEqual(f.unexpected, []);
});

test("a session past its deadline is aborted a page's grace after the server finds the step; a refusal is logged and retried 30 s on", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const f = await operator(t);
  const serial = serialOf(0n, 1n);
  const hero = entrant(f.world, serial, { module: f.world.wilds.pkScript.slice(2), t: BigInt(nowSeconds() - 200), length: 100n });
  const [c] = f.session([hero], [entryRoll(serial, 0, new Uint8Array(32))], 40);
  const keeps = () => f.logs.filter((l) => l.step === "keep");
  await f.start();
  await f.ready();
  await ticks(f, 3);
  assert.deepEqual([f.submitted.length, keeps()], [0, []]);
  f.fail.add("submit");
  t.mock.timers.tick(GRACE_MS);
  await until("a refusal", () => keeps().length > 0);
  assert.deepEqual([keeps()[0]!.fn, keeps()[0]!.serials, typeof keeps()[0]!.refused], ["abort", [serial.toString()], "string"]);
  f.fail.delete("submit");
  await ticks(f, 3);
  assert.deepEqual([f.submitted.length, keeps().length], [0, 1], "a refused step waits 30 s");
  t.mock.timers.tick(30_000);
  await until("the abort", () => f.submitted.length > 0);
  await f.stop();
  const { tx, spent } = f.submitted[0]!;
  assert.deepEqual(spent, [outpointOf(c!)]);
  assert.equal(hex.encode(tx.getOutput(0).script!), c!.script);
  assert.deepEqual(decode(State, packetOf(tx, State.type)), cleared(hero.state));
  assert.deepEqual(keeps().filter((l) => l.arkTxid).map((l) => [l.fn, l.arkTxid]), [["abort", tx.id]]);
  assert.deepEqual(f.unexpected, []);
});

test("each tick decides every session once: a duel's pair is revealed in one step with its round's beacon, beside another session's abort", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: AT_ROUND });
  const f = await operator(t);
  f.relay.body = DRAND;
  const now = nowSeconds();
  const [a, b, lone] = [serialOf(0n, 2n), serialOf(0n, 3n), serialOf(0n, 4n)];
  const t0 = BigInt(timeOfRound(DRAND.round, EVMNET) - DUEL_LEAD);
  const duelist = (serial: bigint, partner: bigint) => entrant(f.world, serial, {
    module: f.world.duel.pkScript.slice(2), t: t0, length: BigInt(now + 3_600) - t0, partner, sid: sessionId(a, 1n),
  });
  const pair = f.session([duelist(a, b), duelist(b, a)], [entryRoll(a, 0, duelTerms(0, 0xffff_ffff)), entryRoll(b, 1, new Uint8Array(32))], 41);
  const pool = f.add(paying(f.world.duel.pkScript, CARRIER, 42), { expiresAt: String(now + 3_600 + f.manifest.renewWindow) });
  const [alone] = f.session([entrant(f.world, lone, { module: f.world.wilds.pkScript.slice(2), t: BigInt(now - 200), length: 100n })],
    [entryRoll(lone, 0, new Uint8Array(32))], 43);
  await f.start();
  await f.ready();
  await ticks(f, 3);
  assert.equal(f.submitted.length, 0);
  t.mock.timers.tick(GRACE_MS);
  await until("two steps", () => f.submitted.length >= 2);
  await ticks(f, 3);
  await f.stop();
  assert.deepEqual(f.logs.filter((l) => l.step === "keep" && l.arkTxid).map((l) => l.fn).sort(), ["abort", "reveal"]);
  assert.deepEqual(f.submitted.map((s) => s.spent.join(" ")).sort(), [[pool, ...pair].map(outpointOf).join(" "), outpointOf(alone!)].sort());
  assert.ok(f.requests.some((r) => r.kind === "relay" && r.url.pathname.endsWith(`/public/${DRAND.round}`)));
  assert.deepEqual(f.unexpected, []);
});

function gate() {
  let open = () => {};
  const closed = new Promise<void>((r) => { open = () => r(); });
  return { closed, open: () => open() };
}

test("a lane renewal defers its funded summon while another lane continues to summon", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const intent = gate();
  t.after(() => intent.open());
  const f = await operator(t);
  const [renewing, other] = f.lanes as [Vtxo, Vtxo];
  renewing.expiresAt = String(nowSeconds() + LANE_WINDOW - 1);
  f.before.set("intent", () => intent.closed);
  await f.start(20, "02".repeat(32));
  await f.ready();
  await until("the lane renewal in flight", () => f.intents.length === 1);
  const offer = async (id: number) => {
    const owner = await f.destination(62 + id);
    const coin = f.add(paying(owner.script, f.manifest.lanes[id]!.price + CARRIER, 80 + id));
    assert.equal((await f.call("/api/offers", { destination: owner.text, lane: String(id) })).status, 200);
    return coin;
  };
  const waiting = await offer(0), ready = await offer(1);
  await ticks(f, 2);
  t.mock.timers.tick(GRACE_MS);
  await until("the other lane's summon", () => f.submitted.length > 0);
  assert.deepEqual(f.submitted.map((s) => s.spent), [[outpointOf(other), outpointOf(ready)]]);
  intent.open();
  await until("the deferred summon on the first lane", () => f.submitted.length === 2);
  assert.deepEqual(f.submitted[1]!.spent, [outpointOf(renewing), outpointOf(waiting)]);
  await f.stop();
  assert.deepEqual(f.unexpected, []);
});

/** A duel's pair due for its reveal, and two pool coins in the pool window that could each lead it: the renewal and the keeper both take the longer-lived, the world's own, first. */
function revealing(f: Awaited<ReturnType<typeof operator>>) {
  f.relay.body = DRAND;
  const now = nowSeconds();
  const [a, b] = [serialOf(0n, 2n), serialOf(0n, 3n)];
  const t0 = BigInt(timeOfRound(DRAND.round, EVMNET) - DUEL_LEAD);
  const duelist = (serial: bigint, partner: bigint) => entrant(f.world, serial, {
    module: f.world.duel.pkScript.slice(2), t: t0, length: BigInt(now + 3_600) - t0, partner, sid: sessionId(a, 1n),
  });
  const pair = f.session([duelist(a, b), duelist(b, a)], [entryRoll(a, 0, duelTerms(0, 0xffff_ffff)), entryRoll(b, 1, new Uint8Array(32))], 41);
  const longer = f.stepped(f.world.duel.pkScript, f.world.duel.pkScript, 42, { expiresAt: String(now + 60_000) });
  const shorter = f.add(paying(f.world.duel.pkScript, CARRIER, 43), { expiresAt: String(now + 50_000) });
  return { pair, longer, shorter };
}
const renewed = (f: Awaited<ReturnType<typeof operator>>) => f.intents.map((p) => `${hex.encode(p.getInput(1).txid!)}:${p.getInput(1).index}`);

test("a renewal and a session step never hold one pool coin: the reveal leads with another, and the renewal round passes over the coin the reveal is spending", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: AT_ROUND });
  const intent = gate(), submit = gate();
  // Registered before the server's stop, so a failing run still lets the tick it waits on finish.
  t.after(() => { intent.open(); submit.open(); });
  const f = await operator(t);
  const { pair, longer, shorter } = revealing(f);
  f.before.set("intent", () => intent.closed);
  f.before.set("submit", () => submit.closed);
  await f.start(20, "02".repeat(32));
  await f.ready();
  await until("the longer-lived coin's renewal in flight", () => f.intents.length === 1, Infinity);
  t.mock.timers.tick(GRACE_MS);
  await until("the reveal sent", () => f.submitted.length === 1);
  intent.open();
  await until("the renewal round past the coin the reveal holds", () => f.logs.some((l) => l.step === "renew" && l.coin === outpointOf(shorter) && l.skipped), Infinity);
  submit.open();
  await until("the reveal accepted", () => f.logs.some((l) => l.step === "keep" && l.arkTxid));
  t.mock.timers.tick(60_000);
  await until("the refused renewal retried a minute on, its coin no longer held", () => renewed(f).length === 2);
  await f.stop();
  assert.deepEqual(f.submitted.map((s) => s.spent), [[shorter, ...pair].map(outpointOf)]);
  assert.deepEqual(renewed(f), [outpointOf(longer), outpointOf(longer)]);
  assert.deepEqual(f.logs.filter((l) => l.step === "keep" && (l.refused || l.skipped)), []);
  assert.deepEqual(f.unexpected, []);
});

test("a pool coin the renewal round takes while the keeper waits on the beacon is passed over: the step is skipped, not refused, and leads with another coin", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: AT_ROUND });
  const lane = gate(), pool = gate(), relay = gate();
  t.after(() => { lane.open(); pool.open(); relay.open(); });
  const f = await operator(t);
  const { pair, longer, shorter } = revealing(f);
  delete f.lanes[0]!.expiresAt;
  const intents = [lane.closed, pool.closed];
  f.before.set("intent", () => intents.shift());
  f.before.set("relay", () => relay.closed);
  await f.start(20, "02".repeat(32));
  await f.ready();
  await until("the lane's renewal in flight", () => f.intents.length === 1);
  t.mock.timers.tick(GRACE_MS);
  await until("the keeper waiting on the beacon", () => f.count("relay") > 0);
  lane.open();
  await until("the renewal holding the longer-lived coin", () => f.intents.length === 2, Infinity);
  relay.open();
  await until("the reveal accepted", () => f.logs.some((l) => l.step === "keep" && l.arkTxid));
  pool.open();
  await f.stop();
  assert.deepEqual(f.submitted.map((s) => s.spent), [[shorter, ...pair].map(outpointOf)]);
  assert.deepEqual(renewed(f).slice(0, 2), [outpointOf(f.lanes[0]!), outpointOf(longer)]);
  assert.deepEqual(f.logs.filter((l) => l.step === "keep" && (l.refused || l.skipped)).map((l) => [l.fn, l.skipped]), [["reveal", "its coin is being renewed"]]);
  assert.deepEqual(f.unexpected, []);
});

const rounds = (f: Awaited<ReturnType<typeof operator>>) => f.logs.filter((l) => l.step === "round");

test("four refused coins at the pool's address keep no place: a due pool coin the server cannot tell from theirs gets one the next round", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const f = await operator(t);
  const now = nowSeconds();
  const refused = [0, 1, 2, 3].map((i) => f.add(paying(f.world.duel.pkScript, CARRIER + BigInt(i), 50 + i), { expiresAt: String(now + 1_000 + i) }));
  const pool = f.add(paying(f.world.duel.pkScript, CARRIER, 60), { expiresAt: String(now + 2_000) });
  await f.start(20, "02".repeat(32));
  await f.ready();
  await until("four refusals", () => f.logs.filter((l) => l.step === "renew" && l.refused).length >= 4, Infinity);
  const n = f.count("offers");
  await until("two more rounds", () => f.count("offers") >= n + 2, Infinity);
  await f.stop();
  assert.deepEqual(renewed(f), [...refused, pool].map(outpointOf));
  assert.deepEqual(f.unexpected, []);
});

test("the world's own pool coins, each output 0 of a step that spent a coin at its script, are renewed ahead of the others and not counted in their four", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const f = await operator(t);
  const now = nowSeconds();
  const { duel, deathMatch, wilds } = f.world;
  const theirs = Array.from({ length: 6 }, (_, i) => f.add(paying(duel.pkScript, CARRIER + BigInt(i), 50 + i), { expiresAt: String(now + 1_000 + i) }));
  const fromStock = f.stepped(duel.pkScript, wilds.pkScript, 1, { expiresAt: String(now + 900) });
  const own = [f.stepped(duel.pkScript, duel.pkScript, 2, { expiresAt: String(now + 3_000) }), f.stepped(deathMatch.pkScript, deathMatch.pkScript, 3, { expiresAt: String(now + 2_000) })];
  await f.start(20, "02".repeat(32));
  await f.ready();
  await until("the first round's renewals", () => f.count("offers") >= 2, Infinity);
  await f.stop();
  assert.deepEqual(renewed(f).slice(0, 6), [own[1]!, own[0]!, fromStock, ...theirs.slice(0, 3)].map(outpointOf));
  assert.deepEqual(rounds(f)[0]?.own, 2);
  assert.deepEqual(f.unexpected, []);
});

test("with 999 strangers' coins listed, a round starts no coin once it has made READS_PER_ROUND reads, no transaction is read twice, a round after them reads nothing, and the own coin read last is renewed first in its round", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const f = await operator(t);
  const now = nowSeconds();
  const elsewhere = hex.decode("5120" + hex.encode(keyOf(80)));
  // Each costs the most reads a coin can: its transaction, that transaction's checkpoint, and the coin spent through it.
  for (let i = 0; i < 999; i++) f.stepped(f.world.duel.pkScript, elsewhere, 100 + i, { expiresAt: String(now + 1_000 + i) });
  const mine = f.stepped(f.world.duel.pkScript, f.world.duel.pkScript, 99, { expiresAt: String(now + 30_000) });
  await f.start(20, "02".repeat(32));
  await f.ready();
  await until("every coin read", () => rounds(f).some((l) => l.unread === 0), Infinity);
  const read = rounds(f).findIndex((l) => l.unread === 0);
  await until("two rounds after", () => rounds(f).length >= read + 3, Infinity);
  await f.stop();
  const all = rounds(f);
  const txReads = f.requests.filter((r) => r.kind.startsWith("tx ")).map((r) => r.kind);
  t.diagnostic(`rounds to read 1,000 coins: ${read + 1}; ${JSON.stringify({ first: all[0], second: all[1], last: all[read], after: all.slice(read + 1, read + 3) })}`);
  assert.ok(all.every((l) => Number(l.reads) <= READS_PER_ROUND + 2), JSON.stringify(all.map((l) => l.reads)));
  assert.equal(all.reduce((s, l) => s + Number(l.reads), 0), 3 * 1_000);
  assert.equal(txReads.length, new Set(txReads).size);
  assert.deepEqual(all.slice(read + 1, read + 3).map((l) => l.reads), [0, 0]);
  assert.equal(renewed(f).indexOf(outpointOf(mine)), 4 * read);
  assert.deepEqual(f.unexpected, []);
});

test("the renewal round recovers a swept pool coin past an active duel's life and preserves the reserved and unseen coins", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: AT_ROUND });
  const f = await operator(t);
  const now = nowSeconds();
  const [a, b] = [serialOf(0n, 2n), serialOf(0n, 3n)];
  const t0 = BigInt(timeOfRound(DRAND.round, EVMNET) - DUEL_LEAD);
  const duelist = (serial: bigint, partner: bigint) => entrant(f.world, serial, {
    module: f.world.duel.pkScript.slice(2), t: t0, length: BigInt(now + 3_600) - t0, partner, sid: sessionId(a, 1n),
  });
  const records = [duelist(a, b), duelist(b, a)];
  const heroes = records.map((r, slot) => ({ ...r, serial: [a, b][slot]!, slot })) as unknown as Pair;
  const life = now + 3_600 + f.manifest.renewWindow + 600;
  for (const c of f.session(records, revealed(heroes, new Uint8Array(96)), 41)) c.expiresAt = String(life);
  const [within, past] = [life, life + 1].map((e, i) => f.add(paying(f.world.duel.pkScript, CARRIER, 42 + i), { expiresAt: String(e), isSwept: true })) as [Vtxo, Vtxo];
  const fresh = f.add(paying(f.world.duel.pkScript, CARRIER, 44), { expiresAt: String(life + 2), createdAt: String(now), isSwept: true });
  const wait = (what: string, check: () => boolean | Promise<boolean>) => until(what, check, Infinity);
  await f.start(20, "02".repeat(32));
  await wait("ready", async () => (await f.call("/api/ready")).status === 200);
  await wait("the renewal of the coin living past the duel's life", () => renewed(f).includes(outpointOf(past)));
  const from = f.count("heroes");
  await wait("three more ticks", () => f.count("heroes") >= from + 3);
  await f.stop();
  assert.ok(![within, fresh].some((c) => renewed(f).includes(outpointOf(c))), JSON.stringify(renewed(f)));
  assert.deepEqual(f.unexpected, []);
});

/** A duel past its reveal whose heroes' life ends before its deadline plus MAX_SESSION, a pool coin expiring within that life and one past it. */
function pastReveal(f: Awaited<ReturnType<typeof operator>>) {
  const now = nowSeconds();
  const [a, b] = [serialOf(0n, 2n), serialOf(0n, 3n)];
  const t0 = BigInt(timeOfRound(DRAND.round, EVMNET) - DUEL_LEAD);
  const duelist = (serial: bigint, partner: bigint) => entrant(f.world, serial, {
    module: f.world.duel.pkScript.slice(2), t: t0, length: BigInt(now + 3_600) - t0, partner, sid: sessionId(a, 1n),
  });
  const records = [duelist(a, b), duelist(b, a)];
  const heroes = records.map((r, slot) => ({ ...r, serial: [a, b][slot]!, slot })) as unknown as Pair;
  const life = now + 3_600 + f.manifest.renewWindow + 600;
  const pair = f.session(records, revealed(heroes, new Uint8Array(96)), 41);
  for (const c of pair) c.expiresAt = String(life);
  const [within, past] = [life, life + 1].map((e, i) => f.add(paying(f.world.duel.pkScript, CARRIER, 42 + i), { expiresAt: String(e) })) as [Vtxo, Vtxo];
  return { serials: [a, b] as const, pair, within, past };
}

const forever = (what: string, check: () => boolean | Promise<boolean>) => until(what, check, Infinity);
const poolLines = (f: Awaited<ReturnType<typeof operator>>) => f.logs.filter((l) => l.step === "round" && l.pools).map((l) => l.pools);

test("the renewal round passes over the pool coin of a session whose read failed on that tick", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: AT_ROUND });
  const f = await operator(t);
  const { past } = pastReveal(f);
  const pool = hex.encode(f.world.duel.pkScript);
  let refuse = false;
  // A round lists every address it renews at once, so refusing the keeper's one-address pool listing leaves the round itself working.
  f.before.set("offers", () => {
    const scripts = f.requests.at(-1)!.url.searchParams.getAll("scripts");
    if (refuse && scripts.length === 1 && scripts[0] === pool) throw new Error("the pool listing is not served");
  });
  await f.start(20, "02".repeat(32));
  await forever("ready", async () => (await f.call("/api/ready")).status === 200);
  await forever("the renewal of the coin living past the duel's life", () => renewed(f).includes(outpointOf(past)));
  refuse = true;
  await forever("the session's read failing", () => f.logs.some((l) => l.step === "keep" && l.error));
  const from = f.count("heroes");
  await forever("three more ticks", () => f.count("heroes") >= from + 3);
  await f.stop();
  assert.deepEqual(renewed(f), [outpointOf(past)]);
  assert.deepEqual(poolLines(f), ["passed over: a session the keep phase could not read"]);
  assert.deepEqual(f.unexpected, []);
});

test("the renewal round passes over the pool coin of a session whose hero coin it could not read on that tick", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: AT_ROUND });
  const f = await operator(t);
  const { serials, pair, past } = pastReveal(f);
  await f.start(20, "02".repeat(32));
  await forever("ready", async () => (await f.call("/api/ready")).status === 200);
  await forever("the renewal of the coin living past the duel's life", () => renewed(f).includes(outpointOf(past)));
  // The hero's unit moves to a coin whose transaction the operator will not serve, so the scan can no longer read that hero.
  const moved = f.add(paying(f.world.heroScript(serials[0]), CARRIER, 44), { assets: [{ assetId: f.world.assets.hero, amount: serials[0].toString() }] });
  f.fail.add(`tx ${moved.outpoint.txid}`);
  pair[0]!.isSpent = true;
  await forever("the hero coin unread", () => f.logs.some((l) => l.step === "scan" && l.error));
  const from = f.count("heroes");
  await forever("three more ticks", () => f.count("heroes") >= from + 3);
  await f.stop();
  assert.deepEqual(renewed(f), [outpointOf(past)]);
  assert.deepEqual(poolLines(f), ["passed over: a session the keep phase could not read"]);
  assert.deepEqual(f.unexpected, []);
});

const auditBlockers = async (f: Awaited<ReturnType<typeof operator>>) => (((await f.call("/api/ready")).body.blockers ?? []) as string[]).filter((b) => b.startsWith("audit: "));
const offLanes = (f: Awaited<ReturnType<typeof operator>>, seed: number, extra: Partial<Vtxo> = {}) =>
  f.add(paying(Uint8Array.of(0x51), CARRIER, seed), { assets: [{ assetId: f.world.assets.heroCtrl, amount: "1" }], ...extra });
const notPlaced = (c: Vtxo) => `audit: audit failed: 4 every unspent HERO_CTRL coin sits at a lane, one per lane: ${outpointOf(c)} at 51`;

test("a lane found closed after start: its registration is refused with 410, it gets no summon or renewal, the change is logged once, and /api/control names each control coin", async (t) => {
  const f = await operator(t);
  await f.start(20, "02".repeat(32));
  await until("ready", async () => (await f.call("/api/ready")).status === 200, Infinity);
  const [closed, open] = f.lanes as [Vtxo, Vtxo];
  const control = async () => ((await f.call("/api/control")).body.coins as string[]).sort();
  const atStart = await control();
  closed.isUnrolled = true;
  for (const c of f.lanes) delete c.expiresAt;
  await until("the lane closed", () => f.logs.some((l) => l.step === "live"), Infinity);
  const d = await f.destination(60);
  const [, dear] = f.manifest.lanes.map((l, i) => f.add(paying(d.script, l.price + CARRIER, 30 + i)));
  const refused = await f.call("/api/offers", { destination: d.text, lane: "0" });
  const accepted = await f.call("/api/offers", { destination: d.text, lane: "1" });
  await until("a summon and a renewal", () => f.submitted.length > 0 && f.logs.some((l) => l.step === "renew"), Infinity);
  const scans = f.count("offers");
  await until("three more offer scans", () => f.count("offers") >= scans + 3, Infinity);
  const atEnd = await control();
  await f.stop();
  const both = [outpointOf(closed), outpointOf(open)].sort();
  assert.deepEqual([atStart, atEnd], [both, both]);
  assert.deepEqual([refused.status, refused.body, accepted.status], [410, { error: "lane: closed, it summons no more heroes" }, 200]);
  assert.deepEqual(f.logs.filter((l) => l.step === "live").map((l) => [l.closed, l.closedForge]), [[["0"], []]]);
  assert.deepEqual(f.submitted.map((s) => s.spent), [[outpointOf(open), outpointOf(dear!)]]);
  assert.deepEqual(f.logs.filter((l) => l.step === "renew").map((l) => l.coin), [outpointOf(open)]);
  assert.deepEqual(f.unexpected, []);
});

test("a HERO_CTRL unit off the lanes on two live checks running makes /api/ready answer 503, as a failed start-up audit does; with a passing check between, it changes nothing", async (t) => {
  const f = await operator(t);
  await f.start();
  await until("ready", async () => (await f.call("/api/ready")).status === 200, Infinity);
  const [, open] = f.lanes as [Vtxo, Vtxo];
  const stray = offLanes(f, 77, { isSpent: true });
  const between: string[][] = [];
  let checks = 0;
  f.before.set("live", async () => {
    if (++checks > 1 && checks < 7) between.push(await auditBlockers(f));
    // Lane 1's unit sits off the lanes on checks 1, 3, 5 and 6, and back at its lane on 2 and 4.
    const off = checks % 2 === 1 || checks > 4;
    [stray.isSpent, open.isSpent] = [!off, off];
  });
  await until("four checks find it", () => f.logs.filter((l) => l.step === "live" && l.refused).length === 4, Infinity);
  const failed = await f.call("/api/ready");
  const blockers = await auditBlockers(f);
  await f.stop();
  assert.deepEqual(between, [[], [], [], [], []]);
  assert.deepEqual([failed.status, blockers], [503, [notPlaced(stray)]]);
  assert.deepEqual(f.unexpected, []);
});

test("live checks run while a lane spend is pending, and once a unit sits off the lanes the next two fail the audit and /api/ready answers 503", async (t) => {
  const f = await operator(t);
  await f.start();
  await until("ready", async () => (await f.call("/api/ready")).status === 200, Infinity);
  const [, open] = f.lanes as [Vtxo, Vtxo];
  // Its transaction is one the operator serves, so finishing it asks nothing unexpected.
  f.ctrlPending.push(f.coins.find((c) => c.arkTxid === open.outpoint.txid)!);
  const checks = f.count("live");
  await until("two checks while that spend is pending", () => f.count("live") >= checks + 2);
  const pendingSpend = await auditBlockers(f);
  open.isSpent = true;
  const stray = offLanes(f, 78);
  await until("the audit failed", async () => (await auditBlockers(f)).length > 0);
  const blockers = await auditBlockers(f);
  await f.stop();
  assert.deepEqual([pendingSpend, blockers], [[], [notPlaced(stray)]]);
  assert.deepEqual(f.unexpected, []);
});

test("a server started while a submitted transaction spends a lane's control coin reaches /api/ready 200, with that lane busy, and summons on the free lane", async (t) => {
  const f = await operator(t);
  const [held, free] = f.lanes as [Vtxo, Vtxo];
  held.isSpent = true;
  // Its transaction is one the operator serves, so finishing it asks nothing unexpected.
  f.ctrlPending.push({ ...held, arkTxid: held.outpoint.txid });
  await f.start();
  await until("ready", async () => (await f.call("/api/ready")).status === 200);
  const d = await f.destination(61);
  const offer = f.add(paying(d.script, f.manifest.lanes[1]!.price + CARRIER, 34));
  assert.equal((await f.call("/api/offers", { destination: d.text, lane: "1" })).status, 200);
  await until("a summon", () => f.submitted.length > 0);
  await f.stop();
  assert.deepEqual(f.submitted.map((s) => s.spent), [[outpointOf(free), outpointOf(offer)]]);
  assert.deepEqual(f.unexpected, []);
});

test("a unit not located on three checks running is read from every coin that held it, and a stray there fails the audit", async (t) => {
  const f = await operator(t);
  await f.start();
  await until("ready", async () => (await f.call("/api/ready")).status === 200, Infinity);
  const [lane] = f.lanes as [Vtxo, Vtxo];
  const full = () => f.requests.filter((r) => r.kind === "lanes" && !r.url.searchParams.has("spendableOnly")).length;
  const atStart = full();
  const reads: number[] = [];
  let checks = 0, stray: Vtxo | undefined;
  f.before.set("live", () => {
    reads.push(full() - atStart);
    // From the first check on, lane 0's unit sits in a coin no filtered listing shows, and a second unit sits off the lanes in another.
    if (++checks === 1) [lane.isSpent, stray] = [true, offLanes(f, 79, { isUnrolled: true })];
  });
  await until("the audit failed", async () => (await auditBlockers(f)).length > 0);
  const blockers = await auditBlockers(f);
  const refused = f.logs.filter((l) => l.step === "live" && l.refused);
  await f.stop();
  assert.deepEqual(reads.slice(0, 4), [0, 0, 0, 1]);
  assert.deepEqual(blockers, [notPlaced(stray!)]);
  assert.ok(refused.length >= 2, `${refused.length} checks logged a refusal`);
  assert.deepEqual(f.unexpected, []);
});

test("the server immediately submits a swept v2 lane outside the maintenance window", async (t) => {
  const f = await operator(t);
  const [swept] = f.lanes as [Vtxo, Vtxo];
  await f.start(20, "02".repeat(32));
  await until("ready", async () => (await f.call("/api/ready")).status === 200, Infinity);
  for (const c of f.lanes) delete c.expiresAt;
  Object.assign(swept, { isSwept: true, expiresAt: String(nowSeconds() + 2 * LANE_WINDOW) });
  const renewed = () => f.logs.filter((l) => l.step === "renew" && typeof l.coin === "string").map((l) => l.coin);
  await until("a renewal of each lane", () => f.lanes.every((l) => renewed().includes(outpointOf(l))));
  await f.stop();
  assert.deepEqual(f.unexpected, []);
});

test("failed module reads leave due controls renewing", async (t) => {
  const f = await operator(t);
  await f.start(20, "02".repeat(32));
  await f.ready();
  f.fail.add("module pools");
  const due = f.lanes[0]!;
  due.expiresAt = String(nowSeconds() + LANE_WINDOW - 100);
  await until("the lane renewal", () => renewed(f).includes(outpointOf(due)));
  await f.stop();
  assert.ok(f.logs.some((l) => l.step === "renew" && l.read === "pools" && l.error));
  assert.deepEqual(renewed(f), [outpointOf(due)]);
  assert.deepEqual(f.unexpected, []);
});

test("the server warns while every summon lane is swept or closed, renews a swept lane at once and swept stock once its window opens", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-09T01:18:25Z") });
  const f = await operator(t);
  const [swept, closed] = f.lanes as [Vtxo, Vtxo];
  const now = nowSeconds();
  const { stockWindow, trophy } = f.manifest.wilds;
  const expiresAt = String(now + LANE_WINDOW + 1);
  Object.assign(swept, { isSwept: true, expiresAt });
  closed.isUnrolled = true;
  const stock = f.add(paying(f.world.wilds.pkScript, 11_220n, 40), {
    assets: [{ assetId: trophy, amount: "100" }], isSwept: true, expiresAt,
  });
  await f.start(20, "02".repeat(32));
  await f.ready();
  await until("swept lane renewal intent", () => f.intents.length === 1);
  const ready = await f.call("/api/ready");
  assert.deepEqual([ready.status, ready.body], [200, { ready: true, warnings: ["summoning unavailable: all lanes are swept or closed"] }]);
  assert.deepEqual(renewed(f), [outpointOf(swept)]);
  Object.assign(swept, { isSwept: false, expiresAt: String(now + LANE_WINDOW * 2) });
  await until("the summon warning clears when a lane reopens", async () => (await f.call("/api/ready")).body.warnings === undefined);
  await ticks(f, 2);
  assert.deepEqual(renewed(f), [outpointOf(swept)]);
  t.mock.timers.tick((LANE_WINDOW + 1 - stockWindow) * 1_000);
  await until("swept stock renewal intent", () => f.intents.length === 2);
  assert.deepEqual(renewed(f), [outpointOf(swept), outpointOf(stock)]);
  await f.stop();
  assert.deepEqual(f.unexpected, []);
});

/** An idle hero's records under the seller key keyOf(70), and that seller's listing of it. */
const idle = (world: World, serial: bigint): { sheet: RecordData; state: RecordData } =>
  ({ sheet:{ ...eggSheet(serial, keyOf(70), keyOf(71)), genome: gen0Genome(sha256(world.heroScript(serial))) }, state: { ...eggState(serial, 0n), mode: Mode.IDLE } });
function listed(world: World, serial: bigint, price: bigint, notAfter: bigint) {
  const l = { serial, epoch: 0n, price, notAfter };
  return encodeListing({ ...l, sig: schnorr.sign(listingDigest({ worldId: world.worldId, ...l }), new Uint8Array(32).fill(70)) });
}

async function bidder(f: Awaited<ReturnType<typeof operator>>, n: number, serial: bigint, maxPrice: bigint, notAfter: bigint) {
  const d = await f.destination(n);
  const { key, program } = decodeDestination(f.world, d.text);
  const script = f.world.buyOffer(bidTerms(serial, maxPrice, notAfter), key, program).pkScript;
  const register = () => f.call("/api/bids", { destination: d.text, serial: String(serial), maxPrice: String(maxPrice), notAfter: String(notAfter) });
  return { key, program, maxPrice, script, register };
}

test("a page's grace after a bid is paid, the keeper sells a listed hero to the first registered bid covering its price, once: the price to the seller, the rest to the buyer", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const f = await operator(t);
  const serial = serialOf(0n, 4n);
  const records = idle(f.world, serial);
  const [hero] = f.session([records], [], 40);
  hero!.expiresAt = String(nowSeconds() + 86_400);
  await f.start();
  await f.ready();
  const notAfter = BigInt(nowSeconds() + 3_600);
  assert.equal((await f.call("/api/listings", { listing: listed(f.world, serial, 4_000n, notAfter) })).status, 200);
  const bids = [await bidder(f, 60, serial, 3_999n, notAfter), await bidder(f, 61, serial, 5_000n, notAfter), await bidder(f, 62, serial, 6_000n, notAfter)];
  const coins = bids.map((b, i) => f.add(paying(b.script, b.maxPrice + CARRIER, 50 + i)));
  for (const b of bids) assert.equal((await b.register()).status, 200);
  await ticks(f, 3);
  assert.equal(f.submitted.length, 0);
  t.mock.timers.tick(GRACE_MS);
  await until("a sale", () => f.submitted.length > 0);
  await until("the listing pruned", async () => ((await f.call("/api/listings")).body.listings as string[]).length === 0);
  await f.stop();
  assert.equal(f.submitted.length, 1);
  const { tx, spent } = f.submitted[0]!;
  assert.deepEqual(spent, [outpointOf(hero!), outpointOf(coins[1]!)]);
  assert.deepEqual([0, 1, 2].map((i) => [hex.encode(tx.getOutput(i).script!), tx.getOutput(i).amount]), [
    [hex.encode(f.world.heroScript(serial)), CARRIER], [hex.encode(p2tr(keyOf(71))), 4_000n], [hex.encode(p2tr(bids[1]!.program)), 1_330n],
  ]);
  const sheet = decode(Sheet, packetOf(tx, Sheet.type)), state = decode(State, packetOf(tx, State.type));
  assert.deepEqual([sheet.ownerKey, sheet.ownerProgram, state.epoch, state.seq], [bids[1]!.key, bids[1]!.program, 1n, (records.state.seq as bigint) + 1n]);
  assert.deepEqual(f.logs.filter((l) => l.step === "buy").map((l) => [l.serial, l.bid, l.arkTxid]), [[serial.toString(), outpointOf(coins[1]!), tx.id]]);
  assert.deepEqual(f.unexpected, []);
});

test("an expired bid, a bid coin within the hero's renewal window, the owner's own bid and a hero due for renewal are each skipped and logged once, and nothing is sold", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const f = await operator(t);
  const [s1, s2] = [serialOf(0n, 5n), serialOf(0n, 6n)];
  const [fresh] = f.session([idle(f.world, s1)], [], 41);
  const [due] = f.session([idle(f.world, s2)], [], 42);
  fresh!.expiresAt = String(nowSeconds() + 86_400);
  due!.expiresAt = String(nowSeconds() + f.manifest.renewWindow - 1);
  await f.start();
  await f.ready();
  const later = BigInt(nowSeconds() + 3_600);
  for (const s of [s1, s2]) assert.equal((await f.call("/api/listings", { listing: listed(f.world, s, 4_000n, later) })).status, 200);
  const bids = [
    await bidder(f, 60, s1, 5_000n, BigInt(nowSeconds() + 1)), await bidder(f, 61, s1, 5_000n, later), await bidder(f, 70, s1, 5_000n, later), await bidder(f, 62, s2, 5_000n, later),
  ];
  const coins = bids.map((b, i) => f.add(paying(b.script, b.maxPrice + CARRIER, 60 + i)));
  for (const b of bids) assert.equal((await b.register()).status, 200);
  coins[1]!.expiresAt = String(nowSeconds() + f.manifest.renewWindow - 1);
  t.mock.timers.tick(GRACE_MS);
  const reasons = ["bid expired", "bid within the hero's renewal window", "the bid is the owner's own", "the hero is due for renewal"];
  const lines = (skipped: string) => f.logs.filter((l) => l.step === "buy" && l.skipped === skipped);
  await until("each bid skipped", () => reasons.every((r) => lines(r).length > 0));
  await ticks(f, 3);
  await f.stop();
  assert.deepEqual(reasons.map((r) => lines(r).map((l) => [l.serial, l.bid])), [s1, s1, s1, s2].map((s, i) => [[s.toString(), outpointOf(coins[i]!)]]));
  assert.deepEqual([f.submitted, f.unexpected], [[], []]);
});
