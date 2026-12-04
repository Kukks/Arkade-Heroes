import assert from "node:assert/strict";
import { test } from "node:test";
import { detectServer } from "./coordination.ts";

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
