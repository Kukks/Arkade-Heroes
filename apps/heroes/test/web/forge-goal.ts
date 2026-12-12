import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { createServer } from "vite";

const server = await createServer({ server: { host: "127.0.0.1", port: 0 }, logLevel: "error" });
await server.listen();
const base = server.resolvedUrls!.local[0]!;
const host = new URL(base).origin;
const fixture = base + "test/web/game-mocks.html?canvas";
const hunt = "#/hunt?hero=4294967303";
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
      const spills = await page.evaluate(async () => {
        await document.fonts.ready;
        return [...document.querySelectorAll("html, .hunt-goal, dialog[open]")]
          .filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.className || el.tagName);
      });
      assert.deepEqual(spills, [], "Overflow at " + width + "px in " + spills.join(", "));
      assert.equal(await page.locator("dialog.sheet").count(), 0, "Planning must never prompt for a signature");
    };
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    const goal = page.locator(".hunt-goal");
    const dialog = page.getByRole("dialog");
    const balance = page.locator(".mock-game-topbar .pill");
    await page.goto(fixture + "#/forge");
    await page.getByTestId("kind-4").click();
    const trophies = page.getByRole("link", { name: "Hunt trophies", exact: true });
    assert.equal(await trophies.getAttribute("href"), hunt + "&depth=1&forge=4");
    const before = await balance.innerText();
    await trophies.click();
    await goal.filter({ hasText: /8\s*\/\s*9\s*TROPHY/i }).waitFor();
    assert.match(await goal.innerText(), /Lucky Charm/);
    assert.match(await goal.innerText(), /after a win\D*12\b/i);
    await fits();
    await page.getByRole("slider", { name: "Depth" }).fill("8");
    await goal.filter({ hasText: /after a win\D*19\b/i }).waitFor();
    assert.equal(await page.getByTestId("energy").innerText(), "100 of 100");
    await page.getByRole("link", { name: "Change hero" }).click();
    await page.getByTestId("hunt-pick").getByRole("button", { name: /#12/ }).click();
    await goal.filter({ hasText: "Lucky Charm" }).waitFor();
    const recipe = goal.getByRole("link");
    assert.equal(await recipe.getAttribute("href"), "#/forge?item=4&hero=4294967308");
    await recipe.click();
    await page.locator(".forge-subject").filter({ hasText: "#12" }).waitFor();
    assert.equal(await page.getByTestId("kind-4").getAttribute("aria-pressed"), "true");
    await page.getByTestId("trophy").filter({ hasText: /8 TROPHY/ }).waitFor();
    await fits();

    await page.goto(fixture + hunt);
    const depth = page.getByRole("slider", { name: "Depth" });
    await depth.fill("8");
    await button("Choose gear goal").click();
    await dialog.waitFor();
    await fits();
    for (const name of ["Iron Blade", "Oak Ward", "Swift Boots", "Lucky Charm"]) {
      assert.equal(await dialog.getByRole("button", { name: new RegExp(name) }).count(), 1);
    }
    await dialog.getByRole("button", { name: /Iron Blade/ }).filter({ hasText: /Collected/i }).waitFor();
    await dialog.getByRole("button", { name: /Oak Ward/ }).click();
    await dialog.waitFor({ state: "hidden" });
    await goal.filter({ hasText: "Oak Ward" }).waitFor();
    await goal.filter({ hasText: /Price covered/i }).waitFor();
    assert.equal(await depth.inputValue(), "8");
    await fits();
    await button("Change gear goal").click();
    await button("Clear goal").click();
    await dialog.waitFor({ state: "hidden" });
    await button("Choose gear goal").waitFor();
    assert.equal(await goal.count(), 0);
    assert.equal(await depth.inputValue(), "8");
    assert.equal(await balance.innerText(), before);
    for (const query of ["&forge=5", "&forge=1&forge=4"]) {
      await page.goto(fixture + hunt + query);
      await page.reload();
      await button("Choose gear goal").waitFor();
      assert.equal(await goal.count(), 0);
    }
    await page.goto(fixture + "&emptyTrophies" + hunt + "&depth=1&forge=4");
    await goal.filter({ hasText: "3 wins at this depth" }).waitFor();
    await fits();
    await goal.getByRole("button", { name: /Try depth 6/ }).click();
    await goal.filter({ hasText: "1 win away" }).waitFor();
    assert.equal(await page.getByRole("slider", { name: "Depth" }).inputValue(), "6");
    assert.match(await goal.innerText(), /After a win 9 TROPHY/);
    assert.equal(await page.getByTestId("energy").innerText(), "100 of 100");
    await fits();
    assert.deepEqual(errors, []);
    await page.close();
  }
  console.log("Forge goals, trophy projections, hero changes and recipe return passed at 390 and 1280px");
} finally {
  await browser.close();
  await server.close();
}
