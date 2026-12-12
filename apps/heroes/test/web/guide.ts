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
    const page = await browser.newPage({
      viewport: { width, height: 844 }, reducedMotion: mobile ? "reduce" : "no-preference",
    });
    page.setDefaultTimeout(7500);
    const errors: string[] = [];
    page.on("pageerror", e => errors.push(e.message));
    page.on("console", m => { if (m.type() === "error") errors.push(m.text()); });
    page.on("response", r => { if (r.status() >= 400) errors.push(r.url()); });
    await page.route("**/*", route => {
      const { origin, pathname } = new URL(route.request().url());
      if (route.request().method() === "GET" && origin === host && !/^\/(world\.json|src\/web\/(game|wallet|online)\.ts)$/.test(pathname)) {
        return route.continue();
      }
      errors.push("Unexpected request to " + pathname);
      return route.abort();
    });
    const link = (name: string) => page.getByRole("link", { name, exact: true });
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    const fits = async () => {
      const spill = await page.evaluate(async () => {
        await document.fonts.ready;
        return document.documentElement.scrollWidth - innerWidth;
      });
      assert.equal(spill, 0, page.url() + " overflows by " + spill + "px at " + width + "px");
    };
    const checkLine = async (fn: string) => {
      const line = page.locator(".script-line[aria-current]").filter({ hasText: "function " + fn + "(" });
      await line.waitFor();
      assert.ok(await line.evaluate(el => {
        const code = el.closest("pre")!.getBoundingClientRect();
        const top = el.getBoundingClientRect().top;
        return top >= code.top && top < code.bottom;
      }), fn + " scrolled into the source viewport");
      await fits();
    };

    await page.goto(base + "#/guide");
    await button("Rift Mage").click();
    assert.equal(await button("Rift Mage").getAttribute("aria-pressed"), "true");
    await fits();
    await link("Next").click();
    await page.locator(".guide-name").filter({ hasText: "Rift Mage" }).waitFor();
    if (mobile) await page.getByRole("button", { name: /Chapters/ }).click();
    await link("Summon").click();
    await page.getByRole("heading", { name: "Reserve an egg" }).waitFor();
    await link("Next").click();
    await page.getByRole("heading", { name: "Seal the egg" }).waitFor();
    await link("Transactions").click();
    const mint = page.url();
    const answer = page.locator(".guide-words [role=status]");
    await button("Mint lane").click();
    assert.match(await answer.innerText(), /limited supply of founders/);
    await button("Egg · 330 sats").click();
    assert.match(await answer.innerText(), /keeps 330 sats/);
    assert.equal(await button("Mint lane").getAttribute("aria-pressed"), "false");
    await button("SEQ").click();
    assert.match(await answer.innerText(), /serial number/);
    await button("Packet 72").click();
    assert.match(await answer.innerText(), /who owns the hero/);
    await page.keyboard.press("Escape");
    assert.ok(await button("Packet 72").evaluate(el => el === document.activeElement));
    assert.match(await answer.innerText(), /Seal the egg/);
    assert.equal(page.url(), mint);
    await button("Treasury fee").click();
    await fits();
    await link("Next").click();
    await link("Hero.hatch").waitFor();
    assert.match(await answer.innerText(), /Meet your founder/);
    await fits();
    const chapter = page.url();
    await link("Hero.hatch").click();
    await checkLine("hatch");
    await page.reload();
    await checkLine("hatch");
    await button("Wrap lines").click();
    await checkLine("hatch");
    if (mobile) await page.getByRole("button", { name: /Browse \d+ scripts/ }).click();
    await button("MintLane").click();
    await page.getByRole("region", { name: "MintLane Arkade Script source" }).waitFor();
    await page.locator(".script-tools summary").click();
    await button("summon").click();
    await checkLine("summon");
    await link("Back to story").click();
    await link("Hero.hatch").waitFor();
    assert.equal(page.url(), chapter);

    await page.goto(base + "#/guide?chapter=unknown&step=999");
    await button("Rift Mage").waitFor();
    await page.goto(base + "#/guide?script=unknown");
    await page.getByText(/Unknown script/).waitFor();
    await page.getByRole("region", { name: "Hero Arkade Script source" }).waitFor();
    await fits();
    await page.goto(base + "#/guide");
    await button("Rift Mage").click();
    if (mobile) await page.getByRole("button", { name: /Chapters/ }).click();
    await link("Transfer").click();
    await page.getByRole("link", { name: /Step 4 · Finish the handoff/ }).click();
    await link("Play Trials").click();
    const mage = page.locator(".trial-champs button").filter({ hasText: "Rift Mage" });
    await mage.waitFor();
    assert.equal(await mage.getAttribute("aria-pressed"), "true");
    assert.deepEqual(errors, []);
    await page.close();
  }
  console.log("Field guide, transaction steps and source navigation passed at 390 and 1280px");
} finally {
  await browser.close();
  await server.close();
}
