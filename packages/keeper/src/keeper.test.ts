import { test } from "node:test";
import assert from "node:assert/strict";
import { base64, hex } from "@scure/base";
import { Transaction } from "@arkade-os/sdk";
import { Grace, every, finish, pending, type Finalizer } from "./index.ts";

const URL_ = "http://indexer";

function tx(inputs: readonly string[], tag: number): Transaction {
  const t = new Transaction();
  for (const id of inputs) t.addInput({ txid: hex.decode(id), index: 0 });
  t.addOutput({ script: Uint8Array.of(0x51), amount: BigInt(tag) });
  return t;
}

function serve(t: { mock: { method: (o: object, k: string, f: (u: string) => Promise<Response>) => unknown } }, routes: Record<string, unknown>) {
  const asked: string[] = [];
  t.mock.method(globalThis, "fetch", async (u: string) => {
    asked.push(u);
    const body = routes[u.replace(URL_, "")];
    return body === undefined ? new Response("not found", { status: 404 }) : new Response(JSON.stringify(body));
  });
  return asked;
}

const psbt = (t: Transaction) => ({ txs: [base64.encode(t.toPSBT())] });

function world() {
  const cp1 = tx(["11".repeat(32)], 1), cp2 = tx(["22".repeat(32)], 2);
  const ark = tx([cp1.id, cp2.id], 3);
  return { cp1, cp2, ark, routes: { [`/v1/indexer/virtualTx/${ark.id}`]: psbt(ark), [`/v1/indexer/virtualTx/${cp1.id}`]: psbt(cp1), [`/v1/indexer/virtualTx/${cp2.id}`]: psbt(cp2) } as Record<string, unknown> };
}

function operator(fail?: string) {
  const calls: { arkTxid: string; checkpoints: string[] }[] = [];
  const op: Finalizer = {
    async finalizeTx(arkTxid, checkpoints) {
      calls.push({ arkTxid, checkpoints });
      if (fail) throw new Error(fail);
    },
  };
  return { op, calls };
}

test("pending pages through the indexer and leaves out coins with no arkTxid", async (t) => {
  const q = (i: number) => `/v1/indexer/vtxos?assetIds=a1&pendingOnly=true&page.size=500&page.index=${i}`;
  const [aa, bb, cc, dd] = ["aa", "bb", "cc", "dd"].map((b) => b.repeat(32));
  serve(t, {
    [q(1)]: { vtxos: [{ outpoint: { txid: aa, vout: 1 }, arkTxid: "t1" }, { outpoint: { txid: bb, vout: 0 }, arkTxid: "" }], page: { current: 1, total: 2 } },
    [q(2)]: { vtxos: [{ outpoint: { txid: cc, vout: 2 }, arkTxid: "t2" }, { outpoint: { txid: dd, vout: 0 } }], page: { current: 2, total: 2 } },
  });
  assert.deepEqual(await pending(URL_, { assetId: "a1" }), [{ txid: aa, vout: 1, arkTxid: "t1" }, { txid: cc, vout: 2, arkTxid: "t2" }]);
});

test("pending leaves out a row whose txid is not 64 hex characters or whose vout is not a non-negative integer", async (t) => {
  const txid = "ab".repeat(32);
  serve(t, {
    "/v1/indexer/vtxos?assetIds=a1&pendingOnly=true&page.size=500&page.index=1": { vtxos: [
      { arkTxid: "t1" }, { outpoint: { txid: "ab", vout: 0 }, arkTxid: "t2" }, { outpoint: { txid: "zz".repeat(32), vout: 0 }, arkTxid: "t3" },
      { outpoint: { txid, vout: -1 }, arkTxid: "t4" }, { outpoint: { txid, vout: 1.5 }, arkTxid: "t5" }, { outpoint: { txid, vout: "1" }, arkTxid: "t6" },
      { outpoint: { txid, vout: 0 }, arkTxid: "t7" },
    ] },
  });
  assert.deepEqual(await pending(URL_, { assetId: "a1" }), [{ txid, vout: 0, arkTxid: "t7" }]);
});

test("pending queries by scripts", async (t) => {
  const asked = serve(t, { "/v1/indexer/vtxos?scripts=s1&scripts=s2&pendingOnly=true&page.size=500&page.index=1": { vtxos: [] } });
  assert.deepEqual(await pending(URL_, { scripts: ["s1", "s2"] }), []);
  assert.equal(asked.length, 1);
});

test("pending with no scripts returns no rows without asking the indexer", async (t) => {
  const asked = serve(t, {});
  assert.deepEqual(await pending(URL_, { scripts: [] }), []);
  assert.equal(asked.length, 0);
});

test("pending escapes each query value, so the indexer reads it as given", async (t) => {
  const asked: string[] = [];
  t.mock.method(globalThis, "fetch", async (u: string) => (asked.push(u), new Response(JSON.stringify({ vtxos: [] }))));
  const scripts = ["a&b=c", "x y#z", "1+2/?"];
  await pending(URL_, { scripts });
  await pending(URL_, { assetId: "a1&pendingOnly=false" });
  const [byScripts, byAsset] = asked.map((u) => new URL(u).searchParams);
  assert.deepEqual(byScripts!.getAll("scripts"), scripts);
  assert.deepEqual(byAsset!.getAll("assetIds"), ["a1&pendingOnly=false"]);
  for (const q of [byScripts!, byAsset!]) assert.deepEqual(q.getAll("pendingOnly"), ["true"]);
});

test("pending follows the indexer's page cursor, and rejects after 1 000 pages or at a cursor that does not advance", async (t) => {
  const asked: number[] = [];
  let page = (_i: number): object => ({ current: 1, total: 2 });
  t.mock.method(globalThis, "fetch", async (u: string) => {
    const i = Number(new URL(u).searchParams.get("page.index"));
    asked.push(i);
    if (asked.length > 1_001) throw new Error("the listing did not stop");
    return new Response(JSON.stringify({ vtxos: [], page: page(i) }));
  });
  await assert.rejects(pending(URL_, { assetId: "a1" }), /did not end after 1000 pages/);
  assert.equal(asked.length, 1_000);

  asked.length = 0;
  page = (i) => ({ current: i, next: i + 2, total: 5 });
  assert.deepEqual(await pending(URL_, { assetId: "a1" }), []);
  assert.deepEqual(asked, [1, 3, 5]);

  asked.length = 0;
  page = (i) => ({ current: i, next: i, total: 3 });
  await assert.rejects(pending(URL_, { assetId: "a1" }), /page cursor does not advance from 1/);
  assert.deepEqual(asked, [1]);
});

test("finish sends the served checkpoints, in input order, to the operator", async (t) => {
  const w = world();
  serve(t, w.routes);
  const { op, calls } = operator();
  assert.deepEqual(await finish(op, URL_, w.ark.id), { arkTxid: w.ark.id, ok: true });
  assert.deepEqual(calls, [{ arkTxid: w.ark.id, checkpoints: [psbt(w.cp1).txs[0], psbt(w.cp2).txs[0]] }]);
});

test("finish does not call the operator when the indexer serves another transaction", async (t) => {
  const w = world();
  serve(t, { ...w.routes, [`/v1/indexer/virtualTx/${w.cp2.id}`]: psbt(tx(["33".repeat(32)], 9)) });
  const { op, calls } = operator();
  const r = await finish(op, URL_, w.ark.id);
  assert.equal(r.ok, false);
  assert.match(!r.ok ? r.reason : "", new RegExp(`for checkpoint ${w.cp2.id}`));
  assert.equal(calls.length, 0);

  serve(t, { ...w.routes, [`/v1/indexer/virtualTx/${w.ark.id}`]: psbt(w.cp1) });
  assert.equal((await finish(op, URL_, w.ark.id)).ok, false);
  assert.equal(calls.length, 0);
});

test("an operator refusal is a result, not a throw", async (t) => {
  const w = world();
  serve(t, w.routes);
  const { op } = operator("missing signature");
  assert.deepEqual(await finish(op, URL_, w.ark.id), { arkTxid: w.ark.id, ok: false, reason: "missing signature" });
});

test("a transaction or checkpoint the indexer does not serve is a result, not a throw", async (t) => {
  const w = world();
  const { op, calls } = operator();
  for (const missing of [w.ark.id, w.cp2.id]) {
    const { [`/v1/indexer/virtualTx/${missing}`]: _, ...routes } = w.routes;
    serve(t, routes);
    const r = await finish(op, URL_, w.ark.id);
    assert.equal(r.ok, false);
    assert.match(!r.ok ? r.reason : "", new RegExp(`virtualTx/${missing} -> 404`));
  }
  assert.equal(calls.length, 0);
});

test("Grace yields a transaction after graceMs, a refused one again after retryMs, and forgets what is no longer pending", () => {
  let now = 0;
  const g = new Grace(3_000, 30_000, () => now);
  assert.deepEqual(g.due(["a"]), []);
  now = 2_999;
  assert.deepEqual(g.due(["a", "b"]), []);
  now = 3_000;
  assert.deepEqual(g.due(["a", "b"]), ["a"]);
  g.refused("a");
  now = 6_000;
  assert.deepEqual(g.due(["a", "b"]), ["b"]);
  now = 32_999;
  assert.deepEqual(g.due(["a", "b"]), ["b"]);
  now = 33_000;
  assert.deepEqual(g.due(["a", "b"]), ["a", "b"]);
  assert.deepEqual(g.due(["b"]), ["b"]);
  assert.deepEqual(g.due(["a", "b"]), ["b"]);
});

test("every never overlaps runs, carries on after a throw, and stop waits for the run in flight", async () => {
  let active = 0, runs = 0, maxActive = 0;
  const errors: unknown[] = [];
  let release!: () => void;
  const lastRun = new Promise<void>((r) => (release = r));
  const stop = every(1, async () => {
    active++;
    maxActive = Math.max(maxActive, active);
    runs++;
    if (runs === 4) release();
    await new Promise((r) => setTimeout(r, 5));
    active--;
    if (runs === 2) throw new Error("boom");
  }, (e) => errors.push(e));
  await lastRun;
  assert.equal(active, 1);
  await stop();
  assert.equal(active, 0);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(runs, 4);
  assert.equal(maxActive, 1);
  assert.equal(errors.length, 1);
});

test("every carries on when the log function throws", { timeout: 2_000 }, async () => {
  let runs = 0;
  let reached!: () => void;
  const third = new Promise<void>((r) => (reached = r));
  const stop = every(1, async () => {
    if (++runs === 3) reached();
    throw new Error("poll failed");
  }, () => {
    throw new Error("log failed");
  });
  await third;
  await stop();
  assert.ok(runs >= 3);
});

test("a request past its deadline rejects like any failed request, so a tick and its stop end", { timeout: 2_000 }, async (t) => {
  t.mock.method(globalThis, "fetch", (_u: string, init?: RequestInit) =>
    new Promise<Response>((_, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal!.reason))));
  const errors: unknown[] = [];
  let failed!: () => void;
  const tickFailed = new Promise<void>((r) => (failed = r));
  const stop = every(1, async () => {
    await pending(URL_, { assetId: "a1" }, { timeoutMs: 20 });
  }, (e) => {
    errors.push(e);
    failed();
  });
  await tickFailed;
  await stop();
  assert.equal((errors[0] as Error).name, "TimeoutError");
  const r = await finish(operator().op, URL_, "ab".repeat(32), { timeoutMs: 20 });
  assert.match(!r.ok ? r.reason : "", /timeout/);
});

test("finish counts a finalizeTx past its deadline as failed", { timeout: 2_000 }, async (t) => {
  const w = world();
  serve(t, w.routes);
  const r = await finish({ finalizeTx: () => new Promise<never>(() => {}) }, URL_, w.ark.id, { timeoutMs: 20 });
  assert.match(!r.ok ? r.reason : "", /timeout/);
});

test("every request carries a deadline, 10 000 ms by default", async (t) => {
  const timeout = t.mock.method(AbortSignal, "timeout");
  const w = world();
  const signals: unknown[] = [];
  t.mock.method(globalThis, "fetch", async (u: string, init?: RequestInit) => {
    signals.push(init?.signal);
    return new Response(JSON.stringify(w.routes[u.replace(URL_, "")] ?? { vtxos: [] }));
  });
  await pending(URL_, { assetId: "a1" });
  assert.equal((await finish(operator().op, URL_, w.ark.id)).ok, true);
  assert.equal(signals.length, 4);
  assert.ok(signals.every((s) => s instanceof AbortSignal));
  assert.deepEqual(timeout.mock.calls.map((c) => c.arguments[0]), [10_000, 10_000, 10_000, 10_000, 10_000]);
});
