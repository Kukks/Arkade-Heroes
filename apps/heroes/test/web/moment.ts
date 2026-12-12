import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { createServer } from "vite";
import vectors from "../../src/engine/fight-vectors.json" with { type: "json" };

const server = await createServer({ server: { host: "127.0.0.1", port: 0 }, logLevel: "error" });
await server.listen();
const base = server.resolvedUrls!.local[0]!;
const host = new URL(base).origin;
function fight(index: number) {
  const { seed, a, b } = vectors[index]!;
  const opponent = "element" in b ? `wild.${b.element}.${b.depth}` : `${b.genome}.${b.level}`;
  return `${base}#/fight?seed=${seed}&a=${a.genome}.${a.level}&b=${opponent}&rounds=6`;
}
const duel = fight(32), wild = fight(3);
const browser = await chromium.launch({ channel: "chrome" });
try {
  for (const width of [390, 1280]) {
    const still = width === 390;
    const page = await browser.newPage({ viewport: { width, height: 844 }, reducedMotion: still ? "reduce" : "no-preference" });
    page.setDefaultTimeout(7500);
    const errors: string[] = [];
    page.on("pageerror", e => errors.push(e.message));
    page.on("response", r => { if (r.status() >= 400) errors.push(r.url()); });
    await page.route("**/*", route => {
      const request = route.request(), url = new URL(request.url());
      if (request.method() === "GET" && url.origin === host && !/^\/(world\.json|api\/|v1\/)/.test(url.pathname)) return route.continue();
      errors.push("Unexpected request to " + request.url());
      return route.abort();
    });
    await page.addInitScript(`
      Object.defineProperties(navigator, {
        share: { value: undefined },
        clipboard: { value: { async writeText(url) { this.copied = url; }, copied: "" } },
      });
    `);
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    const copied = async (label: string) => {
      assert.ok(await page.evaluate(() => !navigator.share && "copied" in navigator.clipboard));
      await button(label).click();
      return page.evaluate(() => (navigator.clipboard as Clipboard & { copied: string }).copied);
    };
    const cursor = page.getByRole("slider", { name: "Fight move" });
    const check = async (move: number) => {
      assert.equal(await cursor.inputValue(), String(move));
      assert.ok(await cursor.evaluate(async el => {
        await document.fonts.ready;
        const panel = el.closest(".move-inspector")!;
        return panel.scrollWidth <= panel.clientWidth + 1 && document.documentElement.scrollWidth <= innerWidth;
      }), `Move ${move} fits at ${width}px`);
      return [await page.getByTestId("hp-a").innerText(), await page.getByTestId("hp-b").innerText(), await page.locator(".move-story").innerText()];
    };

    await page.goto(duel);
    if (!still) await button("Jump to the end").click();
    await button("Review moves").click();
    await button("Previous move").click();
    const dodge = await check(10);
    assert.deepEqual(dodge.slice(0, 2), ["132", "16"]);
    assert.match(dodge[2]!, /Hero A dodges/);
    const link = await copied("Share moment");
    assert.equal(link, duel + "&move=10");
    await page.goto("about:blank");
    await page.goto(link);
    assert.deepEqual(await check(10), dodge);
    assert.ok(await cursor.evaluate(el => el === document.activeElement));
    assert.equal(await copied("Copy link"), link);
    await button("Play moment").click();
    await button("Stop moment").waitFor();
    if (!still) await page.locator(".fight-stage[data-inspecting=false]").waitFor();
    await button("Play moment").waitFor();
    assert.deepEqual(await check(10), dodge);
    await button("Next move").click();
    assert.equal((await check(11))[1], "0");
    assert.equal(await copied("Share moment"), duel + "&move=11");
    await cursor.press("Escape");
    await page.getByTestId("fight-verdict").waitFor();
    assert.equal(await copied("Copy link"), duel);

    await page.goto(fight(6) + "&move=7");
    const burn = await check(7);
    assert.deepEqual(burn.slice(0, 2), ["0", "185"]);
    await button("Play moment").click();
    await page.locator('[data-moment="ready"]').waitFor();
    assert.equal(await page.getByTestId("hp-b").innerText(), "200");
    assert.equal(await page.getByTestId("ko").count(), 1);
    await page.locator('[data-moment="impact"]').waitFor();
    assert.equal(await page.getByTestId("ko").count(), 1);
    await button("Stop moment").click();
    assert.deepEqual(await check(7), burn);
    await button("Play moment").click();
    await cursor.press("ArrowLeft");
    assert.deepEqual((await check(6)).slice(0, 2), ["0", "200"]);
    assert.equal(await button("Stop moment").count(), 0);

    await page.goto(wild + "&move=1");
    await page.locator(".wild-stage").waitFor();
    assert.match((await check(1))[2]!, /Wild Gale creature/);
    assert.equal(await copied("Share moment"), wild + "&move=1");
    for (const suffix of ["0", "12", "2&move=3", "1.5"]) {
      await page.goto(duel + "&move=" + suffix);
      await button(still ? "Replay" : "Play").waitFor();
      assert.equal(await cursor.count(), 0, "Ignored move " + suffix);
    }
    const landscape = still ? { width: 568, height: 320 } : { width: 1366, height: 768 };
    await page.setViewportSize(landscape);
    await page.goto(fight(16).replace("rounds=6", "rounds=4&move=4"));
    await button("Play moment").waitFor();
    assert.match((await check(4))[2]!, /critical hit/);
    await page.waitForFunction(() => {
      const round = document.querySelector(".stage-round")!.getBoundingClientRect();
      const bar = document.querySelector(".topbar")!.getBoundingClientRect();
      const actions = document.querySelector(".moment-actions")!.getBoundingClientRect();
      return round.top >= bar.bottom && actions.bottom <= innerHeight;
    });
    assert.deepEqual(errors, []);
    await page.close();
  }
  console.log("Shared moments, playback, whole-fight links and invalid moves passed at 390 and 1280px");
} finally {
  await browser.close();
  await server.close();
}
