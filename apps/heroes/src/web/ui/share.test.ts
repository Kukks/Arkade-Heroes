import { test } from "node:test";
import assert from "node:assert/strict";
import { acceptRoute, matchedRange } from "../pages/challenges.ts";
import { shareLink, shareUrl } from "./share.ts";

test("the matched preset only includes rivals within 10 percent of the signed fighter rating", () => {
  assert.deepEqual(matchedRange(397), { low: 358, high: 436 });
  assert.deepEqual(matchedRange(400), { low: 360, high: 440 });
});

test("invite links keep the exact order, game and path, without carrying the current page search", () => {
  const page = new URL("https://heroes.test/game/?param=private#/hero/4294967297");
  assert.equal(shareUrl("#/compare/4294967297?with=4294967298", page), "https://heroes.test/game/#/compare/4294967297?with=4294967298");
  for (const kind of ["duel", "deathMatch"] as const) {
    const url = new URL(shareUrl(`#${acceptRoute(kind, "a-b_C")}`, page));
    assert.equal(url.search, "");
    assert.equal(url.hash, `#/arena/accept?${kind === "duel" ? "" : "mode=death&"}o=a-b_C`);
    assert.equal(shareUrl(url.href, page), url.href);
  }
});

test("sharing falls back to copying the URL, respects cancellation and offers manual copy on failure", async () => {
  const data = { url: "https://heroes.test/#/compare/4294967297", title: "Beat my hero" };
  const sent: ShareData[] = [], copied: string[] = [];
  const browser = {
    share: async (value?: ShareData) => { if (value) sent.push(value); },
    clipboard: { writeText: async (text: string) => { copied.push(text); } } as Clipboard,
  };
  assert.equal(await shareLink(data, browser), "shared");
  assert.deepEqual(sent, [data]);
  browser.share = async () => { throw new DOMException("cancelled", "AbortError"); };
  assert.equal(await shareLink(data, browser), "cancelled");
  assert.deepEqual(copied, []);
  assert.equal(await shareLink(data, browser, true), "copied");
  browser.share = async () => { throw new Error("failed"); };
  assert.equal(await shareLink(data, browser), "copied");
  assert.deepEqual(copied, [data.url, data.url]);
  browser.clipboard.writeText = async () => { throw new Error("denied"); };
  assert.equal(await shareLink(data, browser), "manual");
});
