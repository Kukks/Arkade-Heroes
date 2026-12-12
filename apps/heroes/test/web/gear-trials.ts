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
    const page = await browser.newPage({
      viewport: { width, height: 844 }, reducedMotion: width === 390 ? "reduce" : "no-preference",
    });
    page.setDefaultTimeout(15000);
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
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    const dialog = page.getByRole("dialog", { name: "Gear trials" });
    const open = button("Test all gear");
    const watch = button("Watch a win gained");
    const balance = page.locator(".mock-game-topbar .pill");
    const trophies = page.getByTestId("trophy");
    const wins = async () => {
      const meters = dialog.locator(".forge-trial meter");
      await meters.nth(4).waitFor({ state: "attached" });
      return meters.evaluateAll(items => items.map(el => (el as HTMLMeterElement).value));
    };
    const fits = async () => {
      const spills = await page.evaluate(async () => {
        await document.fonts.ready;
        return [...document.querySelectorAll("html, dialog[open], .forge-trial, .replay-shell")]
          .filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.className || el.tagName);
      });
      assert.deepEqual(spills, [], "Overflow at " + width + "px in " + spills.join(", "));
      assert.equal(await page.locator("dialog.sheet").count(), 0, "A trial must never ask for a signature");
    };
    const finish = async (result: RegExp) => {
      const jump = button("Jump to the end");
      await jump.waitFor();
      if (await jump.isEnabled()) await jump.click();
      assert.match(await page.getByTestId("fight-verdict").innerText(), result);
      await fits();
    };

    await page.goto(fixture + "#/forge");
    await trophies.filter({ hasText: /8 TROPHY/ }).waitFor();
    const before = await balance.innerText();
    await page.getByTestId("kind-2").click();
    await open.click();
    await dialog.getByRole("region", { name: "Mirror trial" }).waitFor();
    const mirror = [139, 145, 155, 150, 151];
    assert.deepEqual(await wins(), mirror);
    assert.ok(await dialog.evaluate(el => el.contains(document.activeElement)));
    await fits();
    await watch.click();
    assert.equal(await button("With Oak Ward").getAttribute("aria-pressed"), "true");
    await finish(/^You won/);
    await button("No gear").click();
    await finish(/^You lost/);
    await button("Back to results").click();
    assert.deepEqual(await wins(), mirror);
    assert.equal(await button("Test Oak Ward").getAttribute("aria-pressed"), "true");
    await button("Test Swift Boots").click();
    assert.match(await watch.innerText(), /23 wins gained/);
    const lost = button("Watch a win lost");
    assert.match(await lost.innerText(), /12 wins lost/);
    await lost.click();
    await finish(/^You lost/);
    await button("No gear").click();
    await finish(/^You won/);
    const example = dialog.locator(".gear-draw strong");
    const first = await example.innerText();
    await button("Next example ›").click();
    assert.notEqual(await example.innerText(), first);
    await button("Back to results").click();
    assert.ok(await lost.evaluate(el => el === document.activeElement));
    await button("Challenge").click();
    assert.equal((await wins())[0], 117);
    await button("Accept").click();
    assert.deepEqual(await wins(), mirror);
    await button("Hero #12").click();
    const current = await wins();
    assert.deepEqual(current, [256, 256, 256, 256, 256]);
    await button("Equal levels").click();
    assert.deepEqual(await wins(), [142, 142, 147, 143, 146]);
    await fits();
    await button("Mirror").click();
    assert.deepEqual(await wins(), mirror);
    await button("Test Lucky Charm").click();
    await button("Close trial").click();
    await dialog.waitFor({ state: "hidden" });
    assert.equal(await page.getByTestId("kind-4").getAttribute("aria-pressed"), "true");
    assert.equal(await balance.innerText(), before);
    assert.match(await trophies.innerText(), /8\s+TROPHY/);
    await fits();

    await page.goto(fixture + "&rookie#/forge?item=1");
    await open.click();
    const rookie = await wins();
    assert.equal(rookie[1], rookie[0]);
    assert.equal(await watch.count(), 0);
    await fits();
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    assert.ok(await open.evaluate(el => el === document.activeElement));
    assert.deepEqual(errors, []);
    await page.close();
  }
  console.log("Forge gear trials, paired replays, sides, roster rivals and zero-gain gear passed at 390 and 1280px");
} finally {
  await browser.close();
  await server.close();
}
