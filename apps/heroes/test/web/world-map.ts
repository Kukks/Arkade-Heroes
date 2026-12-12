import assert from "node:assert/strict";
import { chromium, type Locator } from "playwright-core";
import { createServer } from "vite";

const server = await createServer({ server: { host: "127.0.0.1", port: 0 }, logLevel: "error" });
await server.listen();
const base = server.resolvedUrls!.local[0]!;
const host = new URL(base).origin;
const fixture = base + "test/web/game-mocks.html?canvas";
const destinations = ["Hunt", "Arena", "Summon", "Market", "Breed", "Forge"];
const urls = destinations.map(name => "#/" + name.toLowerCase());
const browser = await chromium.launch({ channel: "chrome" });
try {
  for (const width of [390, 1280]) {
    const mobile = width === 390;
    const page = await browser.newPage({
      viewport: { width, height: 844 }, hasTouch: mobile, reducedMotion: mobile ? "reduce" : "no-preference",
    });
    page.setDefaultTimeout(15000);
    const errors: string[] = [];
    page.on("pageerror", e => errors.push(e.message));
    page.on("response", r => { if (r.status() >= 400) errors.push(r.url()); });
    await page.route("**/*", route => {
      const request = route.request();
      const { origin, pathname } = new URL(request.url());
      if (request.method() === "GET" && origin === host && pathname !== "/world.json") return route.continue();
      errors.push("Unexpected request to " + pathname);
      return route.abort();
    });
    const press = (target: Locator) => mobile ? target.tap() : target.click();
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    const links = page.locator(".realm-map a.map-pin");
    const pins = page.locator(".realm-map button.map-pin");
    const intel = page.locator(".map-intel");
    const state = () => page.evaluate(() => [location.href, history.length, document.querySelector(".topbar .pill")?.textContent]);
    const fits = async () => {
      const spill = await page.evaluate(async () => {
        await document.fonts.ready;
        return [...document.querySelectorAll("html, nav, .map-pin b, .map-intel")]
          .filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.className || el.tagName);
      });
      assert.deepEqual(spill, [], "Overflow at " + width + "px");
    };
    const arrive = async (flags = "") => {
      await page.goto(fixture + flags + "#/play");
      await links.first().waitFor();
      assert.deepEqual(await links.evaluateAll(as => as.map(a => a.getAttribute("href"))), urls);
      await fits();
    };

    await arrive();
    assert.ok(await page.locator(".play-hub .share-trigger svg").isVisible());
    for (const [i, name] of destinations.entries()) assert.ok((await links.nth(i).innerText()).includes(name));
    for (const [i, text] of [[0, "10 energy"], [2, "2,830 sat"]] as const) {
      const label = links.nth(i).locator("small");
      assert.ok(await label.isVisible());
      assert.ok((await label.innerText()).includes(text));
    }
    const before = await state();
    await press(button("Scout map"));
    await pins.first().waitFor();
    assert.equal(await pins.count(), destinations.length);
    for (const [i, href] of urls.entries()) {
      const pin = pins.nth(i);
      await press(pin);
      assert.equal(await pin.getAttribute("aria-pressed"), "true");
      assert.equal(await pins.and(page.locator('[aria-pressed="true"]')).count(), 1);
      assert.equal(await intel.locator("a.map-visit").getAttribute("href"), href);
      assert.deepEqual(await state(), before);
      await fits();
    }
    await press(intel.locator("a.guide-trigger"));
    const guide = page.locator("dialog.pocket-guide[open]");
    await guide.getByRole("heading", { name: "Fire up the forge" }).waitFor();
    await press(guide.getByRole("button", { name: "Back to game" }));
    await guide.waitFor({ state: "hidden" });
    assert.equal(await pins.last().getAttribute("aria-pressed"), "true");
    assert.equal(await intel.locator("a.map-visit").getAttribute("href"), "#/forge");
    await press(button("Quick travel"));
    await links.first().waitFor();
    assert.deepEqual(await state(), before);
    await press(links.first());
    await page.getByRole("heading", { name: "Into the Wilds" }).waitFor();

    for (const flags of ["&partialFunds", "&partialFunds&staleFunds", "&noLane"]) {
      await arrive("&newcomer" + flags);
      const start = await state();
      await press(button("Scout map"));
      await press(pins.nth(2));
      const copy = await intel.innerText();
      assert.equal(copy.includes("1,930 sat"), flags === "&partialFunds", flags);
      if (flags === "&noLane") assert.doesNotMatch(copy + await pins.nth(2).innerText(), /[\d,]+ sat/);
      assert.deepEqual(await state(), start);
      await fits();
    }
    await arrive("&newcomer&firstEgg");
    await page.getByRole("link", { name: "Watch the egg" }).waitFor();
    for (const [flag, expected] of [["pendingOffer", "In progress"], ["stuckOffer", "Check payment"]] as const) {
      await arrive("&newcomer&" + flag);
      await press(button("Scout map"));
      await intel.filter({ hasText: expected }).waitFor();
      assert.doesNotMatch(await intel.innerText(), /[\d,]+ sat/);
    }
    assert.deepEqual(errors, []);
    await page.close();
  }
  console.log("World map, travel links, scouting, Forge guide and summon states passed at 390 and 1280px");
} finally {
  await browser.close();
  await server.close();
}
