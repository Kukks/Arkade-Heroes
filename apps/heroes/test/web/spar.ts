import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { createServer } from "vite";
import { parseFightLink, PRACTICE_ROUNDS } from "../../src/web/fight-link.ts";

const server = await createServer({ server: { host: "127.0.0.1", port: 0 }, logLevel: "error" });
await server.listen();
const base = server.resolvedUrls!.local[0]!;
const host = new URL(base).origin;
const fixture = base + "test/web/game-mocks.html?canvas";
const pair = "#/compare/4294967303?with=4294967308";
const even = pair + "&level=10";
const geared = even + "&gear=14";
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
    await page.addInitScript(`
      let copied = "";
      Object.defineProperty(navigator, "share", { value: undefined });
      Object.defineProperty(navigator, "clipboard", { value: {
        writeText: async (value) => { copied = value; }, readText: async () => copied,
      } });
    `);
    const press = (name: string) => page.getByRole("button", { name, exact: true }).click();
    const share = async (label: string) => {
      await press(label);
      await page.getByText("Link copied.").waitFor();
      return new URL(await page.evaluate(() => navigator.clipboard.readText())).hash;
    };
    const fits = async () => {
      const spills = await page.evaluate(async () => {
        await document.fonts.ready;
        return [...document.querySelectorAll("html, .spar-gear, dialog[open]")]
          .filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.className || el.tagName);
      });
      assert.deepEqual(spills, [], "Overflow at " + width + "px in " + spills.join(", "));
    };
    const pick = async (hero: number, item: RegExp, preview?: RegExp) => {
      await press("Try gear for #" + hero);
      const dialog = page.getByRole("dialog");
      await dialog.waitFor();
      await fits();
      const option = dialog.getByRole("button", { name: item });
      if (preview) assert.match(await option.innerText(), preview);
      await option.click();
      await dialog.waitFor({ state: "hidden" });
      // The dialog closes before the new matchup route has rendered.
      const selected = item.test("No gear") ? /^Try gear$/ : item;
      await page.getByRole("button", { name: "Try gear for #" + hero, exact: true })
        .locator("b").filter({ hasText: selected }).waitFor();
    };
    const stats = (name: string) => page.locator(".compare-stats tr").filter({ hasText: name }).locator(".compare-value b");
    const check = async (wins: number, attack: number, fortune: number) => {
      await page.getByText("Both heroes at practice level 10").waitFor();
      assert.equal(await page.locator(".arena-fighter .compare-identity").filter({ hasText: /Lv 10\b/ }).count(), 2);
      assert.match(await page.locator(".spar-forecast").innerText(), new RegExp(wins + ".*" + (256 - wins), "s"));
      assert.equal(await stats("Attack").first().innerText(), String(attack));
      assert.equal(await stats("Fortune").last().innerText(), String(fortune));
      await fits();
    };
    await page.goto(fixture + pair);
    await press("Both at level 10");
    await check(113, 41, 71);
    await pick(7, /Iron Blade/, /113.*No change/is);
    await check(113, 42, 71);
    await pick(12, /Lucky Charm/, /146.*\+3 wins/is);
    await check(110, 42, 73);
    assert.equal(await share("Share matchup"), geared);

    await page.reload();
    await check(110, 42, 73);
    for (const name of ["Iron Blade", "Lucky Charm"]) {
      await page.locator(".spar-gear").filter({ hasText: name }).first().waitFor();
    }
    await press("Spar for free");
    const shared = await share("Share replay");
    const link = parseFightLink(shared.slice(1));
    assert.ok("a" in link && "genome" in link.b);
    assert.deepEqual([link.a.level, link.b.level, link.a.item, link.b.item, link.rounds], [10, 10, 1, 4, PRACTICE_ROUNDS]);
    assert.deepEqual(await page.locator(".corner-item").allInnerTexts(), ["Blade", "Charm"]);
    await press("Review moves");
    const move = await page.getByRole("slider", { name: "Fight move" }).inputValue();
    await press("Share moment");
    await page.getByText("Moment copied.").waitFor();
    const moment = new URL(await page.evaluate(() => navigator.clipboard.readText())).hash;
    assert.equal(moment, shared + "&move=" + move);
    await press("Back to result");
    await press("Back to stats");
    await pick(7, /No gear/);
    await pick(12, /No gear/);
    await check(113, 41, 71);
    assert.equal(await share("Share matchup"), even);
    await page.goto(fixture + even + "&gear=15");
    await page.reload();
    await check(113, 41, 71);
    await page.goto(base + moment);
    assert.equal(await page.getByRole("slider", { name: "Fight move" }).inputValue(), move);
    await page.locator(".corner-item").first().waitFor();
    assert.deepEqual(await page.locator(".corner-item").allInnerTexts(), ["Blade", "Charm"]);
    await fits();
    assert.deepEqual(errors, []);
    await page.close();
  }
  console.log("Spar levels, borrowed gear, forecasts, share links and replay loadouts passed at 390 and 1280px");
} finally {
  await browser.close();
  await server.close();
}
