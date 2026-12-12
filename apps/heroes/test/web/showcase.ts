import assert from "node:assert/strict";
import { chromium, type Page } from "playwright-core";
import { createServer } from "vite";
import { trialLook } from "../../src/web/costume.ts";
import { FRAMES } from "../../src/web/render/foundry/appearance.ts";
import { readShowcase } from "../../src/web/showcase.ts";

const server = await createServer({ server: { host: "127.0.0.1", port: 0 }, logLevel: "error" });
await server.listen();
const base = server.resolvedUrls!.local[0]!;
const host = new URL(base).origin;
const fixture = base + "test/web/game-mocks.html?canvas";
const browser = await chromium.launch({ channel: "chrome" });
const query = (href: string) => new URLSearchParams(href.split("?")[1]);
try {
  for (const width of [390, 1280]) {
    const errors: string[] = [];
    async function open(guest = false) {
      const page = await browser.newPage({
        viewport: { width, height: 844 }, reducedMotion: width === 390 ? "reduce" : "no-preference",
      });
      page.setDefaultTimeout(10000);
      page.on("pageerror", e => errors.push(e.message));
      page.on("response", r => { if (r.status() >= 400) errors.push(r.url()); });
      await page.addInitScript(`
        Object.defineProperty(navigator, "share", { value: undefined });
        let text = "";
        Object.defineProperty(navigator, "clipboard", { value: {
          writeText: async value => { text = value; }, readText: async () => text,
        } });
      `);
      await page.route("**/*", route => {
        const request = route.request(), url = new URL(request.url());
        const online = guest && /^\/src\/web\/(online|game|wallet)\.ts$/.test(url.pathname);
        if (!online && request.method() === "GET" && url.origin === host && !/^\/(world\.json|api\/|v1\/)/.test(url.pathname)) {
          return route.continue();
        }
        errors.push("Unexpected request to " + request.url());
        return route.abort();
      });
      return page;
    }
    const fit = async (page: Page) => {
      const spills = await page.evaluate(async () => {
        await document.fonts.ready;
        return [...document.querySelectorAll("html, dialog[open], .book-cover, .showcase-stamps, .showcase-stamps button")]
          .filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.className || el.tagName);
      });
      assert.deepEqual(spills, [], "Overflow at " + width + "px in " + spills.join(", "));
      assert.equal(await page.locator("dialog.sheet").count(), 0);
    };
    const page = await open();
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    const link = (name: string) => page.getByRole("link", { name, exact: true });
    const cover = page.locator(".book-cover h2");
    const dialog = page.getByRole("dialog", { name: "Share form book" });
    await page.goto(fixture + "&nursery#/collection?hero=4294967303");
    await button("Share book").click();
    await dialog.waitFor();
    assert.equal(await cover.innerText(), "Foundry Titan");
    await button("Next cover").click();
    assert.notEqual(await cover.innerText(), "Foundry Titan");
    await button("Previous cover").click();
    assert.equal(await cover.innerText(), "Foundry Titan");
    await button("Share snapshot").click();
    await dialog.getByText("Link copied.").waitFor();
    const url = new URL(await page.evaluate(() => navigator.clipboard.readText()));
    assert.equal(url.origin, host);
    assert.equal(url.search, "");
    assert.match(url.hash, /^#\/showcase\?book=[a-f0-9]{12}&look=[0-9-]+$/);
    assert.ok(!url.href.includes("4294967303"));
    const snapshot = readShowcase(query(url.hash));
    assert.ok(snapshot);
    assert.deepEqual(snapshot.frames, [1, 3, 8, 22]);
    assert.equal(snapshot.look.frame, 22);
    await fit(page);
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });

    const guest = await open(true);
    await guest.goto(base + url.hash);
    await guest.getByRole("heading", { name: "Shared form book", level: 1 }).waitFor();
    assert.equal(await guest.locator(".book-cover h2").innerText(), "Foundry Titan");
    assert.equal(await guest.locator(".showcase-stamps button").count(), 4);
    for (const [name, path] of [["Wear in Trials", "#/trials?"], ["Remix look", "#/gallery?"]] as const) {
      const href = await guest.getByRole("link", { name, exact: true }).getAttribute("href");
      assert.ok(href?.startsWith(path));
      assert.deepEqual(trialLook(query(href!)), snapshot.look);
    }
    await fit(guest);
    await guest.getByRole("link", { name: "Wear in Trials" }).click();
    await guest.locator(".trial-costume[data-worn=true]").waitFor();
    await guest.goto(base + url.hash + "&book=000000000000");
    await guest.getByRole("alert").waitFor();
    assert.equal(await guest.locator(".showcase-stamps button").count(), 0);
    await guest.goto(base + "#/showcase?book=ffffffffffff&look=47-12-14-0-1-1");
    const grid = guest.locator(".showcase-stamps");
    await grid.waitFor();
    assert.equal(await grid.getByRole("button").count(), 48);
    await guest.setViewportSize({ width: 320, height: 680 });
    await guest.waitForFunction(() => {
      const list = document.querySelector(".showcase-stamps")!;
      const tile = list.querySelector<HTMLButtonElement>('[aria-pressed="true"]')!;
      return tile.offsetTop >= list.scrollTop && tile.offsetTop + tile.offsetHeight <= list.scrollTop + list.clientHeight;
    });
    await guest.getByRole("button", { name: "Next cover" }).click();
    assert.equal(await grid.getByRole("button", { pressed: true }).innerText(), "Ember Guard");
    await fit(guest);
    await guest.close();

    await page.goto(fixture + url.hash);
    await button("All 4").waitFor();
    const stamps = page.locator(".showcase-stamps button");
    for (const [tab, action] of [["In both 2", "View in my book"], ["Missing 2", "Find this form"]] as const) {
      await button(tab).click();
      assert.equal(await stamps.count(), 2);
      await stamps.last().click();
      const name = await cover.innerText();
      const form = FRAMES.findIndex(frame => frame.name === name) + 1;
      assert.ok(form > 0);
      assert.equal(await link(action).getAttribute("href"), "#/collection?form=" + form);
      await fit(page);
    }
    const target = await cover.innerText();
    await link("Find this form").click();
    assert.equal(await page.locator(".book-caption h2").innerText(), target);
    await page.goto(fixture + "&newcomer#/collection");
    await page.locator(".book-index").waitFor();
    assert.equal(await button("Share book").count(), 0);
    await page.goto(fixture + "&nursery&solo#/collection?form=48");
    await button("Share book").click();
    assert.equal(await cover.innerText(), "Foundry Titan");
    assert.equal(await button("Next cover").count(), 0);
    await page.close();
    assert.deepEqual(errors, []);
  }
  console.log("Form book sharing, guest costumes, invalid snapshots and roster comparison passed at 390 and 1280px");
} finally {
  await browser.close();
  await server.close();
}
