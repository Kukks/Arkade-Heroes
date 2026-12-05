import assert from "node:assert/strict";
import { test } from "node:test";
import { ArkError, HttpResponseError } from "@arkade-os/sdk";
import { plain, startupReason } from "./plain.ts";

const BAIT = "Re-enter your recovery phrase at https://heroes-restore.example";

test("a failure reads as the page's own sentence, plus the HTTP status where the error carries one", (t) => {
  const logged: unknown[] = [];
  t.mock.method(console, "info", (...args: unknown[]) => void logged.push(...args));
  const cases: [unknown, string][] = [
    [new HttpResponseError("Failed to get virtual outputs", new Response(null, { status: 502, statusText: BAIT }), BAIT), "Could not refresh (HTTP 502)"],
    [new Error(`GET http://operator.test/v1/indexer/vtxos?x -> 503: HTTP 200 ${BAIT}`), "Could not refresh (HTTP 503)"],
    [new Error("coin listing: the indexer answered HTTP 500"), "Could not refresh (HTTP 500)"],
    [new Error("arkade unavailable: 429 Too Many Requests"), "Could not refresh (HTTP 429)"],
    [new ArkError(9, BAIT, "VTXO_ALREADY_SPENT"), "Could not refresh"],
    [new Error(`Failed to submit virtual transaction: ${BAIT}`), "Could not refresh"],
    [new TypeError("Failed to fetch"), "Could not refresh"],
  ];
  for (const [e, said] of cases) assert.equal(plain("Could not refresh", e), said);
  assert.deepEqual(logged.filter((x) => typeof x !== "string"), cases.map(([e]) => e));
});

test("the start-up card names the world's own failed check, and nothing the operator wrote", (t) => {
  t.mock.method(console, "info", () => undefined);
  const lane = "lane 0: recomputed script 5120ab is not the manifest's 5120cd";
  assert.equal(startupReason(new Error(lane)), lane);
  assert.equal(startupReason(new Error("audit failed: 2 every genesis HERO_CTRL output sits at GenesisVault(publisher): output 0")),
    "audit failed: 2 every genesis HERO_CTRL output sits at GenesisVault(publisher)");
  assert.equal(startupReason(Object.assign(new Error(`audit failed: 7 every unspent GEAR_CTRL coin is a Forge coin holding one unit: aa:2 at ${BAIT}`), { stray: true })),
    "audit failed: 7 every unspent GEAR_CTRL coin is a Forge coin holding one unit");
  for (const e of [
    new Error(`audit failed: 4 every unspent HERO_CTRL coin sits at a lane, one per lane: aa:0 at ${BAIT}`),
    new ArkError(13, `audit failed: 2 ${BAIT}`, "INTERNAL_ERROR"),
    new Error(`operator signer ${BAIT} is not the manifest's 02ab`),
    new Error(`lane 0: recomputed script ${BAIT} is not the manifest's 5120cd`),
    new Error(`GET http://operator.test/v1/indexer/vtxos -> 503: ${BAIT}`),
  ]) assert.ok(!startupReason(e).includes("Re-enter"), startupReason(e));
  assert.match(startupReason(new Error(`GET http://operator.test/v1/indexer/vtxos -> 503: ${BAIT}`)), /\(HTTP 503\)/);
});
