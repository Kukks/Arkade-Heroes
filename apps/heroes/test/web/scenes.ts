import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { createServer } from "vite";

const server = await createServer({ server: { host: "127.0.0.1", port: 0 }, logLevel: "error" });
await server.listen();
const base = server.resolvedUrls!.local[0]!;
const host = new URL(base).origin;
const guide = base + "#/guide";
const browser = await chromium.launch({ channel: "chrome" });
try {
  for (const width of [390, 1280]) {
    const mobile = width === 390;
    const page = await browser.newPage({ viewport: { width, height: 844 }, reducedMotion: mobile ? "reduce" : "no-preference" });
    page.setDefaultTimeout(7500);
    const errors: string[] = [];
    page.on("pageerror", e => errors.push(e.message));
    page.on("response", r => { if (r.status() >= 400) errors.push(r.url()); });
    await page.route("**/*", route => {
      const request = route.request(), { origin, pathname } = new URL(request.url());
      if (request.method() === "GET" && origin === host && !/^\/(world\.json|src\/web\/(game|wallet|online)\.ts)$/.test(pathname)) {
        return route.continue();
      }
      errors.push("Unexpected request to " + request.url());
      return route.abort();
    });
    const open = page.getByRole("button", { name: "See in game", exact: true });
    const dialog = page.getByRole("dialog", { name: "Script scenes" });
    const press = (name: string) => dialog.getByRole("button", { name, exact: true }).click();
    const chapter = dialog.getByRole("link", { name: "Open chapter", exact: true });
    const title = async (name: string) => {
      await dialog.getByRole("heading", { name, exact: true }).waitFor();
      assert.ok(await dialog.evaluate(async el => {
        await document.fonts.ready;
        return el.scrollWidth <= el.clientWidth && document.documentElement.scrollWidth <= innerWidth;
      }), name + " fits at " + width + "px");
    };
    const closed = async () => {
      await dialog.waitFor({ state: "hidden" });
      assert.ok(await open.evaluate(el => el === document.activeElement));
    };
    const line = (fn: string) => page.locator(".script-line[aria-current]").filter({ hasText: "function " + fn + "(" });

    await page.addInitScript(`
      let copied = "";
      Object.defineProperty(navigator, "clipboard", {value: {
        writeText: async value => { copied = value; }, readText: async () => copied,
      }});
    `);
    await page.goto(guide);
    await page.getByRole("button", { name: "Rift Mage" }).click();
    await page.getByRole("link", { name: "Browse scripts" }).click();
    if (mobile) await page.getByRole("button", { name: /Browse \d+ scripts/ }).click();
    await page.getByRole("button", { name: "Forge", exact: true }).click();
    await page.getByRole("region", { name: "Forge Arkade Script source" }).waitFor();
    await open.click();
    await title("Fire up the forge");
    await dialog.locator(".guide-name").filter({ hasText: "Rift Mage" }).waitFor();
    assert.equal(await chapter.getAttribute("href"), "#/guide?chapter=forge");
    await press("Copy scene");
    await dialog.getByText("Link copied.").waitFor();
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), guide + "?chapter=forge");
    await press("Transactions");
    const flow = dialog.locator(".guide-transfer");
    await flow.waitFor();
    assert.match(await flow.innerText(), /Inputs.*Wallet coins with TROPHY.*Outputs.*Boots and change/is);
    assert.match(await dialog.innerText(), /Approval.*wallet signs.*Execution.*GEAR_CTRL/is);
    const control = (name: string) => flow.getByRole("group", { name }).getByRole("button", { name: "Forge control coin" });
    const speech = dialog.locator(".guide-words");
    await control("Inputs").click();
    assert.match(await speech.innerText(), /create gear/);
    await control("Outputs").click();
    assert.match(await speech.innerText(), /control token and sats back/);
    await press("Close explanation");
    assert.ok(await control("Outputs").evaluate(el => el === document.activeElement));
    await press("GEAR_CTRL");
    assert.match(await speech.innerText(), /issue new gear/);
    await page.keyboard.press("Escape");
    await speech.waitFor({ state: "hidden" });
    assert.ok(await dialog.isVisible());
    await press("Copy scene");
    await dialog.getByText("Link copied.").waitFor();
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), guide + "?chapter=forge&view=tx");
    await title("Fire up the forge");
    await press("Story");
    await dialog.locator(".guide-name").filter({ hasText: "Rift Mage" }).waitFor();
    await press("Back to code");
    await closed();

    await page.goto(guide + "?script=forge.pays");
    await line("pays").waitFor();
    await open.click();
    await title("Fire up the forge");
    assert.match(await dialog.innerText(), /No scene cites this function\./);
    await dialog.getByRole("button", { name: /Forge\.forge/ }).click();
    await dialog.waitFor({ state: "hidden" });
    await line("forge").waitFor();

    const act = guide + "?script=hero.act";
    await page.goto(act);
    await line("act").waitFor();
    await line("act").evaluate(async el => {
      await document.fonts.ready;
      el.closest("pre")!.scrollBy(0, -80);
    });
    const position = () => line("act").evaluate(el => el.closest("pre")!.scrollTop);
    const before = await position();
    assert.ok(before > 0);
    await open.click();
    await title("Step into the world");
    await press("Next scene");
    await title("Train for a level");
    await press("Previous scene");
    await title("Step into the world");
    const picker = dialog.getByRole("button", { name: /^Scene 1 of / });
    await picker.click();
    const list = dialog.getByRole("group", { name: "Choose a scene" });
    assert.ok(await list.locator("[aria-current]").evaluate(el => el === document.activeElement));
    await page.keyboard.press("Escape");
    assert.ok(await picker.evaluate(el => el === document.activeElement));
    await picker.click();
    await list.getByRole("button", { name: /Name your price/ }).click();
    await title("Name your price");
    assert.equal(await chapter.getAttribute("href"), "#/guide?chapter=market");
    await page.keyboard.press("Escape");
    await closed();
    assert.equal(page.url(), act);
    assert.equal(await position(), before);

    const hatch = "#/guide?chapter=summon&step=3";
    await page.goto(base + hatch + "&view=tx&script=hero.hatch");
    await line("hatch").waitFor();
    await open.click();
    await title("Meet your founder");
    assert.equal(await chapter.getAttribute("href"), hatch);
    assert.equal(await dialog.getByRole("button", { name: "Next scene", disabled: false }).count(), 0);
    await press("Transactions");
    assert.equal(await chapter.getAttribute("href"), hatch + "&view=tx");
    await chapter.click();
    await page.getByRole("link", { name: "Hero.hatch", exact: true }).waitFor();
    assert.equal(page.url(), base + hatch + "&view=tx");
    assert.deepEqual(errors, []);
    await page.close();
  }
  console.log("Script scenes, matching stories, transaction diagrams and return to code passed at 390 and 1280px");
} finally {
  await browser.close();
  await server.close();
}
