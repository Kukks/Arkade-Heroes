import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { createServer } from "vite";

const server = await createServer({ server: { host: "127.0.0.1", port: 0 }, logLevel: "error" });
await server.listen();
const base = server.resolvedUrls!.local[0]!;
const host = new URL(base).origin;
const welcome = base + "test/web/game-mocks.html?canvas#/welcome";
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
    const yard = page.getByRole("dialog", { name: "Practice yard" });
    const trigger = page.getByRole("button", { name: "Try moves", exact: true });
    const press = (name: string) => yard.getByRole("button", { name, exact: true }).click();
    const saved = () => page.evaluate(() => [JSON.stringify(localStorage), JSON.stringify(sessionStorage)]);
    const fits = async () => {
      await yard.waitFor();
      const overflow = await page.evaluate(async () => {
        await document.fonts.ready;
        return [...document.querySelectorAll("html, dialog[open], .yard-moves, .yard-gear, .yard-report, dialog[open] button")]
          .filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.className || el.textContent);
      });
      assert.deepEqual(overflow, [], "Overflow at " + width + "px in " + overflow.join(", "));
    };
    const hit = async (name: string, damage: number) => {
      await press("Try " + name);
      assert.equal(await yard.locator(".yard-hit").textContent(), "−" + damage);
      assert.match(await yard.locator(".yard-report").innerText(), new RegExp(damage + " damage"));
    };
    const draft = async (hero: string, relic: string, score: number) => {
      await yard.waitFor({ state: "hidden" });
      assert.equal(await page.locator(".trial-champs [aria-pressed=true]").innerText(), hero);
      assert.equal(await page.locator(".trial-items [aria-pressed=true] b").innerText(), relic);
      assert.equal(await page.locator(".trial-score strong").innerText(), score + " pts");
      assert.equal(await page.locator(".trial-battle, dialog.sheet").count(), 0);
    };

    await page.goto(welcome);
    await page.getByRole("button", { name: "Rift Mage", exact: true }).click();
    const fresh = await saved();
    await trigger.click();
    await fits();
    await hit("Frost Bind", 15);
    assert.match(await yard.locator(".yard-tip").innerText(), /Boosts Strike/);
    await hit("Umbral Drain", 17);
    await press("Nightglass");
    assert.match(await yard.locator(".yard-report").innerText(), /25 damage.*12 missing HP/s);
    await hit("Umbral Drain", 25);
    await hit("Strike", 11);
    await hit("Frost Bind", 22);
    await yard.getByRole("link", { name: "Take to gate 1" }).click();
    await draft("Rift Mage", "Nightglass", 0);
    await trigger.click();
    await press("Previous hero");
    assert.match(await yard.locator(".yard-tip").innerText(), /No spells/);
    await press("Aegis");
    assert.match(await yard.locator(".yard-stats").innerText(), /Incoming .*→/);
    await page.keyboard.press("Escape");
    await draft("Rift Mage", "Nightglass", 0);
    assert.ok(await trigger.evaluate(el => el === document.activeElement));
    await trigger.click();
    await press("Next hero");
    await press("Windstep");
    await press("Use loadout");
    await draft("Grove Ranger", "Windstep", 0);
    assert.deepEqual(await saved(), fresh);

    await page.evaluate(() => localStorage.setItem("heroes.trials.v1.2026-03-15", "0"));
    await page.goto(welcome);
    const progress = await saved();
    await trigger.click();
    await fits();
    const resting = yard.getByRole("button", { name: /Sunblade/ });
    assert.ok(await resting.isDisabled());
    await press("Nightglass");
    await yard.getByRole("link", { name: "Take to gate 2" }).click();
    await draft("Grove Ranger", "Nightglass", 156);
    assert.ok(await page.locator(".trial-items button").filter({ hasText: "Sunblade" }).isDisabled());
    await trigger.click();
    assert.ok(await resting.isDisabled());
    await press("Aegis");
    await press("Close");
    await draft("Grove Ranger", "Nightglass", 156);
    assert.deepEqual(await saved(), progress);
    assert.deepEqual(errors, []);
    await page.close();
  }
  console.log("Practice hits, relic tradeoffs, draft choices, cooldowns and unchanged progress passed at 390 and 1280px");
} finally {
  await browser.close();
  await server.close();
}
