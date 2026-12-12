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
    page.setDefaultTimeout(10000);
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
    const link = (name: string) => page.getByRole("link", { name, exact: true });
    const fit = async () => {
      const spills = await page.evaluate(async () => {
        await document.fonts.ready;
        return [...document.querySelectorAll("html, .body-forecast, dialog[open], .book-total, .finder-body, .finder-pairs, .finder-forms")]
          .filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.className || el.tagName);
      });
      assert.deepEqual(spills, [], "Overflow at " + width + "px in " + spills.join(", "));
      assert.equal(await page.locator("dialog.sheet").count(), 0, "Exploring forms must never ask for a signature");
    };
    const balance = page.locator(".mock-game-topbar .pill");
    const forecast = page.locator(".body-forecast");
    const odds = button("Body odds");
    const dialog = page.getByRole("dialog", { name: "Body odds" });
    const bodies = dialog.getByRole("group", { name: "Choose a body" }).getByRole("button");
    const partner = button("Select hero #12");
    await page.goto(fixture + "#/collection");
    await button("03 Moonblade, Common body, missing, hidden gene").click();
    const before = await balance.innerText();
    await link("Preview pair with #7").click();
    await partner.waitFor();
    assert.equal(page.url(), fixture + "#/breed?hero=4294967303&form=3");
    assert.match(await partner.innerText(), /Moonblade.*7\.6%/s);
    await fit();
    await partner.click();
    await forecast.filter({ hasText: "Moonblade" }).waitFor();
    assert.match(await forecast.innerText(), /7\.6%.*13\.1%/s);
    const cost = button("Breed for 1,210 sat");
    await cost.waitFor();
    await fit();
    await odds.click();
    await dialog.waitFor();
    assert.equal(await bodies.count(), 48);
    assert.equal(await dialog.getByRole("button", { name: /^Moonblade, 7\.6%/ }).getAttribute("aria-pressed"), "true");
    const owned = dialog.getByRole("button", { name: /in roster/ });
    assert.equal(await owned.count(), 2);
    await button("Missing 46").click();
    assert.equal(await bodies.count(), 46);
    assert.equal(await owned.count(), 0);
    const atlas = dialog.getByRole("button", { name: /^Atlas Prime/ });
    assert.match(await atlas.innerText(), /<0\.1%/);
    await fit();
    await atlas.click();
    await dialog.waitFor({ state: "hidden" });
    await forecast.filter({ hasText: "Atlas Prime" }).waitFor();
    assert.match(await forecast.innerText(), /<0\.1%.*0\.00252%/s);
    await fit();
    await odds.click();
    await dialog.waitFor();
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    assert.ok(await odds.evaluate(el => el === document.activeElement));
    assert.equal(await balance.innerText(), before);
    assert.ok(await cost.isVisible());
    await button("Choose sire").click();
    assert.match(await partner.innerText(), /Atlas Prime.*<0\.1%/s);
    await button("Keep this pair").click();
    await forecast.filter({ hasText: "0.00252%" }).waitFor();
    await button("Choose dam").click();
    assert.equal(await partner.locator(".partner-odds").count(), 0);
    assert.match(await button("Select hero #7").innerText(), /Atlas Prime.*<0\.1%/s);
    await button("Keep this pair").click();
    await link("View in form book").click();
    await page.getByRole("heading", { name: "Atlas Prime" }).waitFor();
    assert.equal(page.url(), fixture + "#/collection?form=48");
    await link("Explore breeding").click();
    await forecast.filter({ hasText: "Atlas Prime" }).waitFor();
    assert.equal(page.url(), fixture + "#/breed?form=48");
    await fit();

    for (const query of ["", "?form=49", "?form=3&form=48"]) {
      await page.goto(fixture + "#/breed" + query);
      await page.reload();
      await button("Select hero #7").click();
      await partner.click();
      await forecast.filter({ hasText: /New body/i }).waitFor();
      assert.match(await forecast.innerText(), /13\.1%/);
      assert.doesNotMatch(await forecast.innerText(), /Moonblade|Atlas Prime/);
      await fit();
    }
    await odds.click();
    await dialog.getByRole("button", { name: /^Moonblade,/ }).click();
    await forecast.filter({ hasText: "Moonblade" }).waitFor();
    await odds.click();
    await button("Clear goal").click();
    await forecast.filter({ hasText: /New body.*13\.1%/i }).waitFor();
    assert.equal(await link("View in form book").count(), 0);
    await fit();
    assert.equal(await balance.innerText(), before);

    const nursery = fixture + "&nursery";
    const find = button("Find a pair");
    const finder = page.getByRole("dialog", { name: "Find a pair" });
    const choose = (name: RegExp) => finder.getByRole("button", { name }).click();
    const preview = finder.getByRole("link", { name: "Preview pair" });
    const stage = finder.getByRole("region", { name: "Selected parents" });
    await page.goto(nursery + "#/collection?form=3");
    await find.click();
    await stage.filter({ hasText: /Moonblade.*23\.6%/s }).waitFor();
    await finder.getByText("6 pairs checked").waitFor();
    assert.match(await finder.innerText(), /Related parents raise mutation odds/);
    assert.equal(await preview.getAttribute("href"), "#/breed?hero=4294967302&sire=4294967303&form=3");
    assert.equal(await finder.getByRole("group", { name: "Top pairs" }).getByRole("button").count(), 3);
    await fit();
    await choose(/#6 \+ #12/);
    assert.match(await stage.innerText(), /Moonblade.*21\.2%/s);
    assert.match(await finder.innerText(), /Unrelated parents/);
    await choose(/Moonblade/);
    await stage.filter({ hasText: /23\.6%/ }).waitFor();
    await choose(/Any new body/);
    await stage.filter({ hasText: /Any new body.*29%/s }).waitFor();
    assert.equal(await preview.getAttribute("href"), "#/breed?hero=4294967302&sire=4294967303");
    await choose(/Moonblade/);
    await stage.filter({ hasText: /Moonblade/ }).waitFor();
    await choose(/#6 \+ #12/);
    await preview.click();
    await forecast.filter({ hasText: /Moonblade.*21\.2%.*27\.3%/s }).waitFor();
    assert.ok(await cost.isVisible());
    assert.equal(page.url(), nursery + "#/breed?hero=4294967302&sire=4294967308&form=3");
    await fit();
    assert.equal(await balance.innerText(), before);

    await page.goto(nursery + "#/collection");
    await find.click();
    await stage.filter({ hasText: /Any new body/ }).waitFor();
    await page.keyboard.press("Escape");
    await finder.waitFor({ state: "hidden" });
    assert.ok(await find.evaluate(el => el === document.activeElement));
    await button("Uncommon + 0/24").click();
    await button("48 Atlas Prime, Legendary body, missing").click();
    await find.click();
    await stage.filter({ hasText: /Atlas Prime.*0\.00252%/s }).waitFor();
    await fit();
    await finder.getByRole("button", { name: "Close" }).click();
    for (const [variant, message] of [["solo", "Two ready heroes needed"], ["lowPurses", "No pair can cover the cost"]] as const) {
      await page.goto(nursery + "&" + variant + "#/collection?form=3");
      await find.click();
      await finder.getByText(message).waitFor();
      assert.equal(await preview.count(), 0);
      await fit();
      await finder.getByRole("button", { name: "Close" }).click();
      assert.equal(await balance.innerText(), before);
    }
    assert.deepEqual(errors, []);
    await page.close();
  }
  console.log("Form book, pair ranking, preview, odds, rare outcomes and invalid targets passed at 390 and 1280px");
} finally {
  await browser.close();
  await server.close();
}
