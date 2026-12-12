import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { createServer } from "vite";
import { CHAMPIONS } from "../../src/web/trials.ts";

const server = await createServer({ server: { host: "127.0.0.1", port: 0 }, logLevel: "error" });
await server.listen();
const base = server.resolvedUrls!.local[0]!;
const host = new URL(base).origin;
const mock = base + "test/web/game-mocks.html?canvas";
const browser = await chromium.launch({ channel: "chrome" });
try {
  for (const width of [390, 1280]) {
    const page = await browser.newPage({
      viewport: { width, height: 844 }, reducedMotion: width === 390 ? "reduce" : "no-preference",
    });
    page.setDefaultTimeout(10000);
    await page.clock.setFixedTime(new Date("2026-03-15T12:00:00Z"));
    const errors: string[] = [];
    page.on("pageerror", e => errors.push(e.message));
    page.on("response", r => { if (r.status() >= 400) errors.push(r.url()); });
    await page.route("**/*", route => {
      const request = route.request(), url = new URL(request.url());
      if (request.method() === "GET" && url.origin === host && !/^\/(world\.json|api\/|v1\/)/.test(url.pathname)) {
        return route.continue();
      }
      errors.push("Unexpected request to " + request.url());
      return route.abort();
    });
    const open = async (flags = "") => {
      await page.goto(mock + "&newcomer" + flags + "#/");
      await page.locator(".roster-head").waitFor();
    };
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    const link = (name: string) => page.getByRole("link", { name, exact: true });
    const sanctuary = page.locator(".roster-sanctuary");
    const hatch = button("Practice hatch");
    const wallet = button("Go to your wallet");
    const summon = button("Summon a hero");
    const saved = () => page.evaluate(() => [JSON.stringify(localStorage), JSON.stringify(sessionStorage)]);
    const fits = async () => {
      const overflow = await page.evaluate(async () => {
        await document.fonts.ready;
        return [...document.querySelectorAll("html, .roster-sanctuary, .roster-sanctuary .btn, .offers")]
          .filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.className || el.textContent);
      });
      assert.deepEqual(overflow, [], "Overflow at " + width + "px in " + overflow.join(", "));
    };
    await open();
    await page.getByRole("heading", { name: "No heroes yet" }).waitFor();
    assert.equal(await link("Play free trials").getAttribute("href"), "#/trials");
    assert.ok(await wallet.isVisible());
    await fits();
    const before = await saved();
    await hatch.focus();
    for (const [i, hero] of CHAMPIONS.entries()) {
      await page.keyboard.press(i ? "Space" : "Enter");
      await sanctuary.getByRole("heading", { name: hero.name, exact: true }).waitFor();
      assert.ok(await sanctuary.locator(".hatch-portrait").isVisible());
      assert.ok(await button("Hatch another").evaluate(el => el === document.activeElement));
      assert.equal(await link("Play as " + hero.name).getAttribute("href"), "#/trials?hero=" + i);
      if (width === 390) assert.ok(await sanctuary.locator(".opening-shell").isHidden());
      await fits();
    }
    assert.deepEqual(await saved(), before);
    const last = CHAMPIONS.at(-1)!.name;
    await link("Play as " + last).click();
    assert.equal(await page.locator(".trial-champs [aria-pressed=true]").innerText(), last);
    await link("Roster").click();
    await hatch.waitFor();
    await link("How summoning works").click();
    assert.equal(await page.locator(".guide-banner h2").textContent(), "Hatch a founder");
    assert.equal(await page.locator(".guide-words h3").textContent(), "Reserve an egg");

    await open("&partialFunds");
    assert.match(await page.locator("main").innerText(), /1,930 sat/);
    assert.equal(await summon.count(), 0);
    await wallet.click();
    await page.waitForURL(url => url.hash === "#/wallet");
    await open("&readyFunds");
    assert.equal(await wallet.count(), 0);
    await summon.click();
    assert.equal(await page.getByTestId("total").textContent(), "2,830 sat");
    assert.ok(await button("Pay 2,830 sat").isVisible());
    for (const flags of ["&checkingFunds", "&noLane", "&staleFunds&readyFunds", "&unlisted", "&pendingOffer&readyFunds", "&stuckOffer&readyFunds"]) {
      await open(flags);
      assert.equal(await wallet.count(), 0);
      assert.equal(await summon.count(), 0);
      assert.equal(await hatch.isVisible(), !flags.includes("Offer") && flags !== "&unlisted");
      assert.equal(await button("Take my sats back").isVisible(), flags.includes("stuckOffer"));
      if (flags.includes("pendingOffer")) assert.match(await page.locator(".offers").innerText(), /2,830 sat/);
      if (flags.includes("unlisted")) assert.match(await page.locator(".offers").innerText(), /payment was sent/);
      if (flags.includes("checkingFunds") || flags.includes("staleFunds")) assert.match(await page.locator("main").innerText(), /balance/i);
      if (flags.includes("noLane")) assert.match(await page.locator("main").innerText(), /closed/i);
      await fits();
    }
    await open("&firstEgg");
    assert.ok(await link("Watch the egg").isVisible());
    assert.equal(await sanctuary.count(), 0);
    await page.goto(mock + "#/");
    await page.getByTestId("roster").waitFor();
    assert.equal(await page.locator(".roster-item").count(), 2);
    assert.equal(await sanctuary.count(), 0);
    assert.deepEqual(errors, []);
    await page.close();
  }
  console.log("Practice hatches, Trials, guide, summon review and recovery prompts passed at 390 and 1280px");
} finally {
  await browser.close();
  await server.close();
}
