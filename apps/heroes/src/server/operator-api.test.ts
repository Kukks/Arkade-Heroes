import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { Hono } from "hono";
import { EMPTY_CONTENT } from "../operator.ts";
import { contentRoutes, operatorRoutes } from "./operator-api.ts";
import { openOperatorStore } from "./operator-store.ts";

const PORT = 5301;
const HOST = `127.0.0.1:${PORT}`;
const ORIGIN = `http://${HOST}`;

function fixture(t: TestContext, token?: string) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const store = openOperatorStore(db, "test-world", new Set(["1", "2"]));
  const game = new Hono();
  const admin = new Hono();
  let reads = 0;
  contentRoutes(game, store);
  operatorRoutes(admin, store, () => {
    reads++;
    return {
      lastLedgerAt: null, stale: true, blockers: [], warnings: [],
      census: { heroes: 0, players: 0, eggs: 0, activeSessions: 0, watchedOffers: 0 },
      lanes: [], laneCheckedAt: null, emptyModules: [], activity: store.activity(), settings: store.getSettings(),
    };
  }, () => PORT, token);
  admin.get("/", (c) => c.text("Operator console"));
  const privateRequest = (path: string, init?: RequestInit, peer = "127.0.0.1") => {
    const headers = new Headers({ Host: HOST });
    new Headers(init?.headers).forEach((value, name) => headers.set(name, value));
    return admin.request(ORIGIN + path, { ...init, headers }, { incoming: { socket: { remoteAddress: peer } } });
  };
  return { game, privateRequest, store, reads: () => reads };
}

test("admin reads, writes and documents are isolated to the admin port", async (t) => {
  const { game, privateRequest, reads } = fixture(t);
  assert.equal((await game.request("/api/admin/overview")).status, 404);
  assert.equal((await game.request("/api/admin/settings", { method: "PUT" })).status, 404);
  assert.equal((await privateRequest("/api/content")).status, 404);
  assert.equal((await privateRequest("/", { headers: { Host: `game.example:${PORT}` } })).status, 403);
  assert.equal((await privateRequest("/api/admin/overview", { headers: { Host: "127.0.0.1:5300" } })).status, 403);
  assert.equal(reads(), 0);
  const accepted = await privateRequest("/api/admin/overview");
  assert.equal(accepted.status, 200);
  assert.equal(accepted.headers.get("Cache-Control"), "no-store");
  assert.equal(reads(), 1);
});

test("the console accepts direct interface addresses and scopes writes to that origin", async (t) => {
  const { privateRequest, store } = fixture(t);
  const host = `192.168.10.2:${PORT}`;
  for (const address of [host, `[fd00::2]:${PORT}`, `localhost:${PORT}`]) {
    assert.equal((await privateRequest("/api/admin/overview", { headers: { Host: address } })).status, 200);
  }
  const put = (origin: string) => privateRequest("/api/admin/settings", {
    method: "PUT",
    headers: { Host: host, Origin: origin, "Content-Type": "application/json", "Sec-Fetch-Site": "same-origin" },
    body: JSON.stringify({ ...store.getSettings(), preferredLane: "1" }),
  });
  assert.equal((await put(ORIGIN)).status, 403);
  assert.equal(store.getSettings().revision, 0);
  assert.equal((await put(`http://${host}`)).status, 200);
  assert.equal(store.getSettings().preferredLane, "1");
});

test("beyond the server itself, the console answers only with a token set and the operator's password", async (t) => {
  const [domain, remote] = ["admin.example", "172.18.0.5"];
  for (const Host of [HOST, domain]) {
    assert.equal((await fixture(t).privateRequest("/api/admin/overview", { headers: { Host } }, remote)).status, 403);
  }
  const token = "0123456789abcdef0123456789abcdef";
  const { privateRequest, store } = fixture(t, token);
  const login = (password: string) => ({ Host: domain, Authorization: `Basic ${btoa(`operator:${password}`)}` });
  const anonymous = await privateRequest("/api/admin/overview", { headers: { Host: HOST } }, remote);
  assert.equal(anonymous.status, 401);
  assert.match(anonymous.headers.get("WWW-Authenticate") ?? "", /^Basic /);
  assert.equal((await privateRequest("/api/admin/overview", { headers: { Host: domain } })).status, 401);
  assert.equal((await privateRequest("/api/admin/overview", { headers: login("wrong") }, remote)).status, 401);
  assert.equal((await privateRequest("/api/admin/overview", { headers: login(token) }, remote)).status, 200);
  assert.equal((await privateRequest("/api/admin/overview")).status, 200);
  const put = (origin: string) => privateRequest("/api/admin/settings", {
    method: "PUT",
    headers: { ...login(token), Origin: origin, "Content-Type": "application/json", "Sec-Fetch-Site": "same-origin" },
    body: JSON.stringify({ ...store.getSettings(), preferredLane: "1" }),
  }, remote);
  assert.equal((await put("https://other.example")).status, 403);
  assert.equal(store.getSettings().revision, 0);
  assert.equal((await put(`https://${domain}`)).status, 200);
  assert.equal(store.getSettings().preferredLane, "1");
});

test("browser writes require a same-origin JSON request", async (t) => {
  const { privateRequest, store } = fixture(t);
  const put = (headers: Record<string, string>) => privateRequest("/api/admin/settings", {
    method: "PUT", headers, body: JSON.stringify({ ...store.getSettings(), preferredLane: "1" }),
  });
  const json = { "Content-Type": "application/json; charset=utf-8" };
  assert.equal((await put({ ...json, Origin: "http://127.0.0.1:5300" })).status, 403);
  assert.equal((await put({ ...json, "Sec-Fetch-Site": "cross-site" })).status, 403);
  assert.equal((await put({ ...json, "Sec-Fetch-Site": "same-site" })).status, 403);
  assert.equal((await put({ "Content-Type": "text/plain", Origin: ORIGIN })).status, 415);
  assert.equal(store.getSettings().revision, 0);
  assert.equal((await put({ ...json, Origin: ORIGIN, "Sec-Fetch-Site": "same-origin" })).status, 200);
});

test("settings are bounded and revisioned; only world content is public", async (t) => {
  const { game, privateRequest } = fixture(t);
  const initial = await game.request("/api/content");
  assert.equal(initial.headers.get("Cache-Control"), "no-store");
  assert.deepEqual(await initial.json(), EMPTY_CONTENT);

  const put = (body: string) => privateRequest("/api/admin/settings", {
    method: "PUT", headers: { "Content-Type": "application/json" }, body,
  });
  assert.equal((await put("{")).status, 400);
  assert.equal((await put("x".repeat(32_769))).status, 413);

  const content = { lore: "The old world waits.", dungeons: [{ name: "Old Vault", lore: "Follow the blue lights.", element: 2, depth: 8 }] };
  const settings = { revision: 0, preferredLane: "1", summonConcurrency: 2, content };
  assert.equal((await put(JSON.stringify({ ...settings, summonConcurrency: 3 }))).status, 400);
  const saved = await put(JSON.stringify(settings));
  assert.equal(saved.status, 200);
  assert.deepEqual(await saved.json(), { settings: { ...settings, revision: 1 } });
  assert.equal((await put(JSON.stringify({ ...settings, content: EMPTY_CONTENT }))).status, 409);
  assert.deepEqual(await (await game.request("/api/content")).json(), content);
});
