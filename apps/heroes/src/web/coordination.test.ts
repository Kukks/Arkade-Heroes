import assert from "node:assert/strict";
import { test } from "node:test";
import { OFFER_READ_MS } from "../server/api.ts";
import { LOCK_WAIT_MS } from "../server/offers.ts";
import { OfferRegistration, detectServer } from "./coordination.ts";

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
  const r = new OfferRegistration(Promise.resolve(true), { key: new Uint8Array(32).fill(1), program: new Uint8Array(32).fill(2), card: new Uint8Array(64).fill(3) }, 0n);
  assert.equal(await r.register("aa:0"), true);
  assert.equal(r.acknowledged("aa:0"), true);
});
