import assert from "node:assert/strict";
import { chromium, type Page } from "playwright-core";
import { createServer } from "vite";

const server = await createServer({ server: { host: "127.0.0.1", port: 0 }, logLevel: "error" });
await server.listen();
const base = server.resolvedUrls!.local[0]!;
const browser = await chromium.launch({ channel: "chrome" });
const look = "22-12-14-0-1-1";
const errors: string[] = [];

async function guest(width: number) {
  const page = await browser.newPage({ viewport: { width, height: 844 }, reducedMotion: "reduce" });
  page.setDefaultTimeout(10000);
  await page.clock.setFixedTime(new Date("2026-03-15T12:00:00Z"));
  page.on("pageerror", e => errors.push(e.message));
  page.on("response", r => { if (r.status() >= 400) errors.push(r.url()); });
  await page.route("**/*", route => {
    const req = route.request(), url = new URL(req.url());
    if (req.method() === "GET" && url.origin === new URL(base).origin && !url.pathname.endsWith("/world.json")) return route.continue();
    errors.push("Unexpected request to " + req.url());
    return route.abort();
  });
  await page.addInitScript(`
    let copied = "";
    Object.defineProperty(navigator, "share", { value: undefined });
    Object.defineProperty(navigator, "clipboard", { value: {
      writeText: async (value) => { copied = value; }, readText: async () => copied,
    } });
  `);
  return page;
}

async function fits(page: Page) {
  const spills = await page.evaluate(async () => {
    await document.fonts.ready;
    return [...document.querySelectorAll("html, .trial-costume, .trial-draft, .gallery-preview, .gallery-share, dialog[open]")]
      .filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.className || el.tagName);
  });
  assert.deepEqual(spills, []);
}

try {
  for (const width of [390, 681, 1280]) {
    const page = await guest(width);
    const press = (name: string) => page.getByRole("button", { name, exact: true }).click();
    await page.goto(base + "#/gallery?look=" + look);
    const pixels = await page.locator(".gallery-stage canvas[data-portrait-art=foundry]").evaluate(el => (el as HTMLCanvasElement).toDataURL());
    const portrait = (where: string, match = true, viewer = page) => viewer.waitForFunction(({ where, pixels, match }) => {
      const canvas = document.querySelector<HTMLCanvasElement>(where + " canvas");
      return canvas?.dataset.portraitArt === "foundry" && (canvas.toDataURL() === pixels) === match;
    }, { where, pixels, match });
    const play = page.getByRole("link", { name: /Play trials/ });
    assert.equal(await play.getAttribute("href"), "#/trials?hero=1&look=" + look);
    await fits(page);
    await play.click();
    await page.locator(".trial-costume").filter({ hasText: "Foundry Titan" }).waitFor();
    await portrait(".trial-corner");
    await fits(page);
    const stats = page.locator(".trial-stats");
    const before = await stats.innerText();
    await press("Use original");
    await portrait(".trial-corner", false);
    assert.equal(await stats.innerText(), before);
    await press("Wear look");
    await portrait(".trial-corner");
    await press("Grove Ranger");
    await portrait(".trial-corner", false);
    await press("Wear look");
    await portrait(".trial-corner");
    await press("Scout matchup");
    await portrait(".scout-hero");
    await fits(page);
    await press("Done");
    await press("Fight gate 1");
    await portrait(".fight-sprite");
    await page.locator(".trial-reward").filter({ hasText: "+156" }).waitFor();
    await press("Next gate");
    assert.ok(await page.evaluate(() => Object.hasOwn(navigator, "clipboard")));
    await press("Challenge a friend");
    await page.getByText("Link copied.").waitFor();
    const shared = await page.evaluate(() => navigator.clipboard.readText());
    assert.equal(shared, base + "#/trials?day=2026-03-15&rival=0&hero=0&look=" + look);
    const friend = await guest(width);
    await friend.goto(shared);
    await friend.getByText("Gate 1 target · 156 pts").waitFor();
    assert.equal(await friend.locator(".trial-score strong").innerText(), "0 pts");
    await portrait(".trial-corner", true, friend);
    await fits(friend);
    await friend.locator(".trial-items button").nth(2).click();
    await friend.getByRole("link", { name: /Edit look/ }).click();
    await friend.getByRole("link", { name: /Play trials/ }).click();
    await friend.getByText("Gate 1 target · 156 pts").waitFor();
    await portrait(".trial-corner", true, friend);
    assert.equal(await friend.locator(".trial-items button").nth(2).getAttribute("aria-pressed"), "true");
    for (const code of ["48-0-0-0-0-0", look + "&look=" + look]) {
      await friend.goto(base + "#/trials?hero=1&look=" + code);
      await friend.reload();
      await friend.getByRole("button", { name: "Fight gate 1" }).waitFor();
      await portrait(".trial-corner", false, friend);
      assert.equal(await friend.getByRole("button", { name: /Use original|Wear look/ }).count(), 0);
    }
    await friend.close();

    const atlas = "47-12-14-0-1-1";
    const saved = () => page.evaluate(() => JSON.parse(localStorage.getItem("heroes.wardrobe.v1") ?? "[]"));
    const wardrobe = page.getByRole("dialog", { name: "Wardrobe" });
    const slots = wardrobe.locator("button.wardrobe-slot");
    await page.goto(base + "#/showcase?book=ffffffffffff&look=" + atlas);
    await press("Save look");
    assert.deepEqual(await saved(), [atlas]);
    await page.goto(base + "#/gallery?look=" + look + "&hero=2&relic=1&day=2026-03-15&rival=0");
    await press("Save look");
    await page.reload();
    await press("Open wardrobe");
    assert.deepEqual(await saved(), [look, atlas]);
    await slots.last().click();
    await wardrobe.getByRole("button", { name: "Share", exact: true }).click();
    await wardrobe.getByText("Link copied.").waitFor();
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), base + "#/gallery?look=" + atlas);
    await fits(page);
    await page.keyboard.press("Escape");
    await wardrobe.waitFor({ state: "hidden" });
    const course = (code: string) => "#/trials?day=2026-03-15&rival=0&hero=2&look=" + code + "&relic=1";
    assert.equal(await play.getAttribute("href"), course(look));
    await press("Open wardrobe");
    await slots.last().click();
    await press("Use look");
    await wardrobe.waitFor({ state: "hidden" });
    assert.equal(await play.getAttribute("href"), course(atlas));
    assert.equal(await page.locator('.gallery-pieces [aria-pressed="true"]').innerText(), "Atlas Prime");
    assert.equal(await page.locator('.gallery-tiers [aria-pressed="true"]').innerText(), "Legendary");
    await fits(page);
    await press("Saved look");
    await press("Remove");
    await press("Remove look");
    assert.deepEqual(await saved(), [look]);
    await page.close();
  }
  const blocked = await guest(390);
  await blocked.addInitScript(() => {
    Object.defineProperty(window, "localStorage", { get() { throw new DOMException("Blocked", "SecurityError"); } });
  });
  await blocked.goto(base + "#/gallery?look=" + look);
  await blocked.getByRole("button", { name: "Save look", exact: true }).click();
  const unable = blocked.getByRole("dialog", { name: "Wardrobe" });
  await unable.getByText(/couldn’t save changes/).waitFor();
  await unable.getByRole("button", { name: "Share", exact: true }).click();
  await unable.getByText("Link copied.").waitFor();
  assert.equal(await blocked.evaluate(() => navigator.clipboard.readText()), base + "#/gallery?look=" + look);
  await blocked.keyboard.press("Escape");
  await blocked.getByRole("link", { name: /Play trials/ }).click();
  await blocked.locator(".trial-costume").waitFor();
  await blocked.goto(base + "#/wallet");
  await blocked.getByText(/blocked site storage/).waitFor();
  assert.equal(await blocked.locator(".start-world, #restore-wallet").count(), 0);
  await blocked.close();
  assert.deepEqual(errors, []);
  console.log("Gallery wardrobe, scouting, combat, challenge and invalid links passed at 390, 681 and 1280px");
} finally {
  await browser.close();
  await server.close();
}
