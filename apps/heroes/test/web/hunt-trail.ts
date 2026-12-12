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
        return [...document.querySelectorAll("html, .mastery-goal, .mastery-goal a, .hunt-trail, .hunt-forecast, .hunt-xp, dialog[open]")]
          .filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.className || el.tagName);
      });
      assert.deepEqual(spill, [], "Overflow at " + width + "px in " + spill.join(", "));
    };
    const heroState = () => page.locator(".xp-gauge, .energy-gauge, .mastery-meter, .mock-game-topbar .pill").allTextContents();
    const fixture = base + "test/web/game-mocks.html?canvas";
    const hero = "#/hero/4294967303";
    const goal = page.locator('.mastery-goal a[href^="#/hunt"]');
    const rival = page.locator('.mastery-goal a[href^="#/arena"]');
    const checkDuel = async (item: number, gain: number) => {
      await rival.waitFor();
      const score = "7 → " + (7 + gain);
      const link = await rival.innerText();
      for (const text of ["New rival", "+" + gain + " on win", score, "Scout"]) assert.ok(link.includes(text), link);
      await fits();
      const state = await heroState();
      await rival.click();
      const plan = page.locator(".duel-plan");
      await plan.filter({ hasText: "+" + gain + " mastery" }).waitFor();
      const params = new URLSearchParams(new URL(page.url()).hash.split("?")[1]);
      assert.equal(params.get("hero"), "4294967303");
      assert.equal(Number(params.get("item")), item);
      assert.ok((await plan.innerText()).includes(score));
      assert.equal(await page.locator("dialog[open]").count(), 0);
      await page.goBack();
      await rival.waitFor();
      assert.deepEqual(await heroState(), state);
    };
    await page.goto(fixture + hero);
    await goal.waitFor();
    const hunt = await goal.innerText();
    for (const text of ["Frost at depth 8", "+2 on win", "7 → 9"]) assert.ok(hunt.includes(text), hunt);
    assert.equal(await goal.getAttribute("href"), "#/hunt?hero=4294967303&element=5&depth=8");
    await checkDuel(0, 7);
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

    await page.goto(fixture + "&rookie" + hero);
    await goal.waitFor();
    const rookie = await goal.innerText();
    for (const text of ["+1 on entry", "+1 on win", "0 → 2"]) assert.ok(rookie.includes(text), rookie);
    await fits();
    const fresh = await heroState();
    await goal.click();
    await forecast.filter({ hasText: "+1 mastery on win" }).waitFor();
    assert.match(await forecast.innerText(), /\+1 training on entry/);
    assert.match(await forecast.innerText(), /0 → 2/);
    await page.locator(".hunt-hero a").click();
    await goal.waitFor();
    assert.deepEqual(await heroState(), fresh);

    await page.goto(fixture + "&duelGear" + hero + "?panel=record");
    await checkDuel(1, 12);

    await page.goto(fixture + "&huntReplay#/hunt?hero=4294967303");
    const result = page.getByTestId("hunt-result");
    const settled = await result.innerText();
    assert.match(settled, /Won.*6 TROPHY/);
    const replay = page.getByRole("button", { name: "Replay", exact: true });
    const another = page.getByRole("button", { name: "Plan another hunt" });
    await replay.click();
    await result.waitFor({ state: "hidden" });
    assert.equal(await another.count(), 0);
    await page.getByRole("log", { name: "The fight" }).filter({ hasText: "Hero A uses Bolt: 15 damage" }).waitFor();
    await page.getByText("Round 3 of 3", { exact: true }).waitFor();
    assert.equal(await result.innerText(), settled, "Normal playback must finish while both Hunt clocks tick");
    assert.match(await page.getByTestId("fight-verdict").innerText(), /after 3 rounds/);
    await another.waitFor();
    await replay.click();
    await page.getByRole("button", { name: "Show result" }).click();
    assert.equal(await result.innerText(), settled);
    await another.click();
    await forecast.waitFor();
    assert.deepEqual(errors, []);
    await page.close();
  }
  console.log("Mastery paths, duel gear, hunt marks, XP preview, depth presets, scouting and timed Hunt playback passed at 390 and 1280px");
} finally {
  await browser.close();
  await server.close();
}
