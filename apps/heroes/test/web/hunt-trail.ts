import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { createServer } from "vite";

const server = await createServer({ server: { host: "127.0.0.1", port: 0 }, logLevel: "error" });
await server.listen();
const base = server.resolvedUrls!.local[0]!;
const host = new URL(base).origin;
const browser = await chromium.launch({ channel: "chrome" });
try {
  for (const width of [390, 1280]) {
    const page = await browser.newPage({
      viewport: { width, height: 844 }, reducedMotion: width === 390 ? "reduce" : "no-preference",
    });
    page.setDefaultTimeout(15000);
    const errors: string[] = [];
    page.on("pageerror", e => errors.push(e.message));
    page.on("response", r => { if (r.status() >= 400) errors.push(r.url()); });
    await page.route("**/*", route => {
      const request = route.request();
      if (request.method() === "GET" && new URL(request.url()).origin === host) return route.continue();
      errors.push("Unexpected request to " + request.url());
      return route.abort();
    });
    const fits = async () => {
      const spill = await page.evaluate(async () => {
        await document.fonts.ready;
        return [...document.querySelectorAll("html, .hunt-trail, .hunt-forecast, .hunt-xp, dialog[open]")]
          .filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.className || el.tagName);
      });
      assert.deepEqual(spill, [], "Overflow at " + width + "px in " + spill.join(", "));
    };
    const heroState = () => page.locator(".xp-gauge, .energy-gauge, .mastery-meter, .mock-game-topbar .pill").allTextContents();
    await page.goto(base + "test/web/game-mocks.html?canvas#/hero/4294967303");
    const goal = page.locator(".mastery-goal a");
    await goal.filter({ hasText: /Frost at depth 8.*\+2 on win/ }).waitFor();
    const before = await heroState();
    await goal.click();
    await page.getByRole("heading", { name: "Frost Wilds" }).waitFor();
    const depth = page.getByRole("slider", { name: "Depth" });
    const posts = page.locator(".hunt-post");
    const forecast = page.locator(".hunt-forecast");
    const toggle = page.locator(".hunt-switch");
    assert.equal(await page.locator(".hunt-trail").count(), 1, "The hunt must show the hero’s mastery trail");
    await forecast.filter({ hasText: "+2 mastery on win" }).waitFor();
    assert.match(await forecast.innerText(), /7 → 9/);
    assert.match(await page.locator(".hunt-xp").innerText(), /1,575 XP to level 34/);
    assert.deepEqual(await posts.allTextContents(), ["1", "8", "18", "32"]);
    assert.equal(await posts.nth(1).getAttribute("aria-pressed"), "true");
    assert.equal(await depth.inputValue(), "8");
    const xp = page.locator(".hunt-xp summary");
    await xp.click();
    assert.match(await page.locator(".hunt-xp h3").innerText(), /Level 33 → 34/);
    assert.equal(await page.locator(".hunt-xp dd").first().innerText(), "154 → 156");
    await fits();
    await xp.click();
    await fits();

    await posts.nth(2).click();
    assert.equal(await depth.inputValue(), "18");
    assert.equal(await page.locator('.hunt-post[data-mark="on win"]').count(), 3);
    assert.match(await forecast.innerText(), /\+3 mastery on win/);
    await page.getByRole("radio", { name: "Gale", exact: true }).click();
    await page.getByRole("group", { name: "Gale mastery depths" }).waitFor();
    assert.equal(await depth.inputValue(), "18");
    await depth.fill("0");
    assert.match(await forecast.innerText(), /No new zone marks/);
    assert.equal(await page.locator('.hunt-post[data-mark="on win"]').count(), 0);
    await toggle.click();
    await page.locator(".wilds-stops button").filter({ hasText: "Abyss" }).click();
    assert.equal(await depth.inputValue(), "32");
    assert.match(await forecast.innerText(), /\+4 mastery on win/);
    await fits();
    await toggle.click();
    assert.equal(await posts.last().getAttribute("aria-pressed"), "true");
    await posts.nth(1).click();
    await page.getByRole("button", { name: "Scout for free" }).click();
    const scout = page.getByRole("dialog", { name: "Practice fight" });
    await scout.getByText("Depth 8", { exact: false }).first().waitFor();
    await fits();
    await scout.getByRole("button", { name: "Close" }).click();
    await scout.waitFor({ state: "hidden" });
    assert.equal(await depth.inputValue(), "8");
    assert.equal(await page.getByTestId("energy").innerText(), "100 of 100");
    assert.match(await forecast.innerText(), /7 → 9/);
    await page.locator(".hunt-hero a").click();
    await goal.waitFor();
    assert.deepEqual(await heroState(), before);
    assert.deepEqual(errors, []);
    await page.close();
  }
  console.log("Hunt mastery, mark selection, XP preview, depth presets and free scouting passed at 390 and 1280px");
} finally {
  await browser.close();
  await server.close();
}
