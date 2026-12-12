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
    const mobile = width === 390;
    const context = await browser.newContext({
      viewport: { width, height: 844 }, reducedMotion: mobile ? "reduce" : "no-preference",
    });
    const page = await context.newPage();
    page.setDefaultTimeout(7500);
    await page.clock.setFixedTime(new Date("2026-03-15T12:00:00Z"));
    const errors: string[] = [];
    page.on("pageerror", e => errors.push(e.message));
    page.on("response", r => { if (r.status() >= 400) errors.push(r.url()); });
    await context.route("**/*", route => {
      const { origin, pathname } = new URL(route.request().url());
      if (origin === host && !/^\/(world\.json|src\/web\/(game|wallet|online)\.ts)$/.test(pathname)) {
        return route.continue();
      }
      errors.push("Unexpected request to " + pathname);
      return route.abort();
    });
    const press = (name: string) => page.getByRole("button", { name, exact: true }).click();
    const trigger = page.locator(".mantle-trigger");
    const dialog = page.locator("dialog.mantle-dialog");
    const relics = dialog.locator("button.mantle-relic");
    const looks = dialog.locator(".mantle-looks");
    const unlock = page.locator(".mantle-unlock");
    const score = page.locator(".trial-score strong");
    const items = page.locator(".trial-items button");
    const state = () => page.evaluate(() => ({
      stats: document.querySelector(".trial-stats")?.textContent,
      selected: document.querySelector(".trial-items [aria-pressed=true]")?.textContent,
      trials: Object.fromEntries(Object.entries(localStorage).filter(([key]) => key.startsWith("heroes.trials."))),
    }));
    const fits = async () => {
      assert.equal(await page.evaluate(async () => {
        await document.fonts.ready;
        const el = document.querySelector("dialog[open]") ?? document.documentElement;
        return el.scrollWidth <= el.clientWidth && document.documentElement.scrollWidth <= innerWidth;
      }), true, "Horizontal overflow at " + width + "px");
    };
    const run = [2, 0, 1, 3];
    const checkMarks = async (count: number) => {
      const earned = [0, 1, 2, 3].map(pick => run.slice(0, count).includes(pick));
      const labels = await dialog.locator(".mantle-relic small").allTextContents();
      assert.deepEqual(labels, earned.map(mark => mark ? "★ Earned" : "Unclaimed"));
    };
    const older = mobile ? await context.newPage() : null;
    if (older) {
      older.setDefaultTimeout(7500);
      older.on("pageerror", e => errors.push(e.message));
      await older.goto(base + "#/trials?day=2026-03-14");
      await older.locator(".trial-marks summary").filter({ hasText: "0/12" }).waitFor();
    }
    await page.goto(base + "#/trials?day=2026-03-15");
    await press("Grove Ranger");
    assert.equal(await trigger.count(), 1, "The draft must expose mantle progress");
    for (const [i, pick] of run.entries()) {
      assert.match(await trigger.innerText(), new RegExp(i + "/4"));
      assert.equal(await items.locator(".relic-star").count(), i);
      await fits();
      const before = await state();
      await trigger.click();
      await dialog.waitFor();
      assert.equal(await relics.count(), 4);
      await checkMarks(i);
      if (i === 3) assert.match(await dialog.locator(".mantle-goal").innerText(), /Win with Nightglass/);
      if (i) assert.ok(await relics.nth(run[i - 1]!).isDisabled());
      if (!i) {
        for (const name of ["Base", "Gilded"]) {
          const button = looks.getByRole("button", { name, exact: true });
          await button.click();
          assert.equal(await button.getAttribute("aria-pressed"), "true");
        }
      }
      await fits();
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      assert.ok(await trigger.evaluate(el => el === document.activeElement));
      assert.deepEqual(await state(), before);
      await trigger.click();
      await relics.nth(pick).click();
      await dialog.waitFor({ state: "hidden" });
      assert.equal(await items.nth(pick).getAttribute("aria-pressed"), "true");
      assert.deepEqual((await state()).trials, before.trials);
      await press("Fight gate " + (i + 1));
      if (!mobile) await press("Jump to the end");
      await page.locator(".trial-reward").waitFor();
      assert.match(await page.locator(".trial-marks summary").innerText(), new RegExp((i + 1) + "/12"));
      if (i < 3) {
        assert.equal(await unlock.count(), 0);
        assert.equal(await page.locator(".mark-won [data-earned=true]").count(), i + 1);
        await press("Next gate");
      }
    }
    await unlock.waitFor();
    await fits();
    const cleared = await state();
    assert.equal(await score.innerText(), "565 pts");
    await unlock.click();
    await dialog.waitFor();
    await checkMarks(4);
    assert.equal(await relics.count(), 0);
    await fits();
    await dialog.getByRole("button", { name: "Close", exact: true }).click();
    await dialog.waitFor({ state: "hidden" });
    await press("Replay");
    await press("Jump to the end");
    await page.locator(".trial-reward").waitFor();
    assert.equal(await score.innerText(), "565 pts");
    assert.deepEqual(await state(), cleared);
    await press("Next gate");
    await page.reload();
    await trigger.waitFor();
    assert.equal(await score.innerText(), "565 pts");
    assert.match(await trigger.innerText(), /4\/4/);
    assert.equal(await items.locator(".relic-star").count(), 4);
    assert.ok(await items.nth(3).isDisabled());
    await press("Rift Mage");
    assert.match(await trigger.innerText(), /0\/4/);
    assert.equal(await items.locator(".relic-star").count(), 0);
    await press("Grove Ranger");
    await items.nth(2).click();
    await press("Fight gate 5");
    if (!mobile) await press("Jump to the end");
    await page.getByRole("button", { name: "Claim the crown" }).waitFor();
    assert.equal(await unlock.count(), 0);
    assert.equal(await page.locator(".mark-won").count(), 0);
    assert.match(await page.locator(".trial-marks summary").innerText(), /4\/12/);
    if (older) {
      await older.locator(".trial-marks summary").filter({ hasText: "4/12" }).click();
      await older.locator(".mantle-row").nth(1).click();
      await older.locator("button.mantle-relic").first().click();
      await older.locator(".trial-items button:focus").waitFor();
      await older.getByRole("button", { name: "Fight gate 1" }).click();
      await older.locator(".trial-marks summary").filter({ hasText: "5/12" }).waitFor();
      await page.reload();
      await page.locator(".trial-marks summary").filter({ hasText: "5/12" }).waitFor();
      assert.equal(await page.evaluate(() => localStorage.getItem("heroes.trials.v1.marks")), "01234");
    }
    assert.deepEqual(errors, []);
    await context.close();
  }
  console.log("Mantle preview, relic choices, fourth win, replay and saved unlock passed at 390 and 1280px");
} finally {
  await browser.close();
  await server.close();
}
