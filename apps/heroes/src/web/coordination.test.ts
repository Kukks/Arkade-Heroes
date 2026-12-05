import assert from "node:assert/strict";
import { test } from "node:test";
import { OFFER_READ_MS } from "../server/api.ts";
import { LOCK_WAIT_MS } from "../server/offers.ts";
import { OfferRegistration, controlHints, detectServer } from "./coordination.ts";

test("the health response identifies a world server", async () => {
  assert.equal(await detectServer(async (url) => {
    assert.equal(url, "/api/health");
    return Response.json({ ok: true });
  }), true);
});

test("the development server's HTML fallback is ignored", async () => {
  assert.equal(await detectServer(async () => new Response("<!doctype html>", {
    headers: { "content-type": "text/html" },
  })), false);
});

test("a missing health endpoint is ignored", async () => {
  assert.equal(await detectServer(async () => Response.json({ ok: true }, { status: 404 })), false);
});

test("an unreachable health endpoint is ignored", async () => {
  assert.equal(await detectServer(async () => { throw new TypeError("fetch failed"); }), false);
});

test("the page waits out the server's slowest registration answer: its coin read's deadline, then a database lock", async (t) => {
  const slowest = OFFER_READ_MS + LOCK_WAIT_MS;
  t.mock.method(globalThis, "fetch", (_url: string, init: RequestInit) => new Promise<Response>((resolve, reject) => {
    const timer = setTimeout(() => resolve(Response.json({ address: "", amount: "0" })), slowest);
    init.signal!.addEventListener("abort", () => { clearTimeout(timer); reject(init.signal!.reason); });
  }));
  const r = new OfferRegistration(Promise.resolve(true), { key: new Uint8Array(32).fill(1), program: new Uint8Array(32).fill(2), card: new Uint8Array(64).fill(3) });
  assert.equal(await r.register("aa:0", 0n), true);
  assert.equal(r.acknowledged("aa:0"), true);
});

test("a 409, the paid coin too near expiry to summon with, is final and known as such; another refusal is still tried four times", async (t) => {
  let status = 409;
  const answered: number[] = [];
  t.mock.method(globalThis, "fetch", async () => {
    answered.push(status);
    return Response.json({ error: "the server's text" }, { status });
  });
  const r = new OfferRegistration(Promise.resolve(true), { key: new Uint8Array(32).fill(1), program: new Uint8Array(32).fill(2), card: new Uint8Array(64).fill(3) });
  for (let i = 0; i < 3; i++) assert.equal(await r.register("aa:0", 0n), false);
  status = 503;
  for (let i = 0; i < 6; i++) assert.equal(await r.register("bb:0", 0n), false);
  assert.deepEqual(
    { answered, tooNear: [r.tooNear("aa:0"), r.tooNear("bb:0")], acknowledged: [r.acknowledged("aa:0"), r.acknowledged("bb:0")] },
    { answered: [409, 503, 503, 503, 503], tooNear: [true, false], acknowledged: [false, false] },
  );
});

test("a 410, the lane asked for is closed, is final and keeps that lane; it is not a 409", async (t) => {
  const asked: unknown[] = [];
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    asked.push((JSON.parse(String(init.body)) as { lane: unknown }).lane);
    return Response.json({ error: "the server's text" }, { status: 410 });
  });
  const r = new OfferRegistration(Promise.resolve(true), { key: new Uint8Array(32).fill(1), program: new Uint8Array(32).fill(2), card: new Uint8Array(64).fill(3) });
  for (let i = 0; i < 3; i++) assert.equal(await r.register("aa:0", 1n), false);
  assert.deepEqual({ asked, closed: r.closedLane("aa:0"), tooNear: r.tooNear("aa:0") }, { asked: ["1"], closed: 1n, tooNear: false });
});

test("control hints are the server's strings as given, and none when its answer holds no list", async (t) => {
  let body: unknown = { coins: ["aa:0", 7, null, "bb:1"] };
  t.mock.method(globalThis, "fetch", async (url: string) => (url === "/api/health" ? Response.json({ ok: true }) : Response.json(body)));
  assert.deepEqual(await controlHints(), ["aa:0", "bb:1"]);
  body = { coins: "aa:0" };
  assert.deepEqual(await controlHints(), []);
});
