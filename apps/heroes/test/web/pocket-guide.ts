import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { createServer } from "vite";

const server = await createServer({ server: { host: "127.0.0.1", port: 0 }, logLevel: "error" });
await server.listen();
const base = server.resolvedUrls!.local[0]!;
const host = new URL(base).origin;
const fixture = base + "test/web/game-mocks.html?canvas";
const browser = await chromium.launch({ channel: "chrome" });
try {
  for (const width of [390, 1280]) {
    const mobile = width === 390;
    const page = await browser.newPage({
      viewport: { width, height: 844 }, reducedMotion: mobile ? "reduce" : "no-preference",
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
    const trigger = page.locator('.nav a.guide-trigger[aria-haspopup="dialog"]');
    const guide = page.locator('dialog.pocket-guide[open][aria-label="Field guide"]');
    const link = (name: string) => guide.getByRole("link", { name, exact: true });
    const button = (name: string) => guide.getByRole("button", { name, exact: true });
    const heading = (name: string) => guide.getByRole("heading", { name, exact: true }).waitFor();
    const state = () => page.evaluate(() => [location.href, history.length, document.querySelector(".topbar .pill")?.textContent]);
    const fits = async () => {
      const spill = await page.evaluate(async () => {
        await document.fonts.ready;
        return [...document.querySelectorAll("html, dialog[open], .field-guide")]
          .filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.className || el.tagName);
      });
      assert.deepEqual(spill, [], "Overflow at " + width + "px");
      assert.ok(await guide.evaluate(el => el.contains(document.activeElement)));
    };
    const returned = async () => {
      await guide.waitFor({ state: "hidden" });
      assert.ok(await trigger.evaluate(el => el === document.activeElement));
      assert.equal(await page.locator("dialog[open]").count(), 0);
    };

    await page.goto(fixture + "#/hunt?hero=4294967303&element=5&depth=8");
    const depth = page.getByRole("slider", { name: "Depth" });
    await depth.fill("18");
    assert.equal(await depth.inputValue(), "18");
    const hunt = await state();
    await trigger.click();
    await heading("Choose your trail");
    await fits();
    await link("Next").click();
    await heading("Meet your monster");
    await link("Transactions").click();
    await button("Fight seed").click();
    await heading("Fight seed");
    await page.keyboard.press("Escape");
    await heading("Meet your monster");
    await fits();
    assert.deepEqual(await state(), hunt);
    await link("Wilds.hunt").click();
    const source = guide.locator(".script-line[aria-current]").filter({ hasText: "function hunt(" });
    await source.waitFor();
    const jump = guide.getByLabel("Jump to function");
    await jump.click();
    await page.keyboard.press("Escape");
    assert.equal(await guide.locator(".script-tools details[open]").count(), 0);
    await button("See in game").click();
    await guide.getByRole("dialog", { name: "Script scenes" }).getByRole("link", { name: "Open chapter" }).click();
    await heading("Meet your monster");
    assert.deepEqual(await state(), hunt);
    await link("Browse scripts").click();
    await source.waitFor();
    await link("Back to story").click();
    await link("Browse scripts").click();
    await source.waitFor();
    if (mobile) await guide.getByRole("button", { name: /Browse \d+ scripts/ }).click();
    await button("MintLane").click();
    await guide.getByRole("region", { name: "MintLane Arkade Script source" }).waitFor();
    await fits();
    assert.deepEqual(await state(), hunt);
    await link("Back to story").click();
    await link("Story").click();
    await heading("Meet your monster");
    if (mobile) {
      await guide.getByRole("button", { name: /Chapters/ }).click();
      await page.getByRole("dialog", { name: "Choose a chapter" }).getByRole("link", { name: "Summon" }).click();
      await heading("Reserve an egg");
      await fits();
    }
    await page.keyboard.press("Escape");
    await returned();
    assert.equal(await depth.inputValue(), "18");
    assert.deepEqual(await state(), hunt);

    await page.goto(fixture + "&duelGear#/arena?hero=4294967303&item=1");
    const plan = page.locator(".duel-plan");
    const ward = plan.getByRole("button", { name: "Oak Ward (defence +8%)", exact: true });
    await ward.click();
    assert.equal(await ward.getAttribute("aria-pressed"), "true");
    const duel = await state();
    await trigger.click();
    await heading("Agree on terms");
    await fits();
    await button("Back to game").click();
    await returned();
    assert.equal(await ward.getAttribute("aria-pressed"), "true");
    assert.deepEqual(await state(), duel);
    assert.deepEqual(errors, []);
    await page.close();
  }
  console.log("Pocket guide, chapter and script navigation, focus and preserved game choices passed at 390 and 1280px");
} finally {
  await browser.close();
  await server.close();
}
