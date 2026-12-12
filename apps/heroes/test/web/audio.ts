import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { createServer } from "vite";

type MeterWindow = typeof window & { meter: { contexts: number; signal: boolean } };

const server = await createServer({ server: { host: "127.0.0.1", port: 0 }, logLevel: "error" });
await server.listen();
const base = server.resolvedUrls!.local[0]!;
const host = new URL(base).origin;
const fixture = base + "test/web/game-mocks.html?canvas";
const browser = await chromium.launch({ channel: "chrome", args: ["--mute-audio"] });

try {
  for (const width of [390, 1280]) {
    const still = width === 390;
    const page = await browser.newPage({ viewport: { width, height: 844 }, reducedMotion: still ? "reduce" : "no-preference" });
    page.setDefaultTimeout(10000);
    await page.clock.setFixedTime(new Date("2026-03-15T12:00:00Z"));
    const errors: string[] = [];
    page.on("pageerror", e => errors.push(e.message));
    page.on("response", r => { if (r.status() >= 400) errors.push(r.url()); });
    await page.route("**/*", route => {
      const request = route.request(), url = new URL(request.url());
      if (request.method() === "GET" && url.origin === host && !/^\/(world\.json|api\/|v1\/)/.test(url.pathname)) return route.continue();
      errors.push("Unexpected request to " + request.url());
      return route.abort();
    });

    // Measure real PCM just before a silent sink, including any notes left running after mute.
    await page.addInitScript(`
      window.meter = { contexts: 0, signal: false };
      window.AudioContext = new URLSearchParams(location.search).has("silent") ? undefined : class extends AudioContext {
        constructor(...args) {
          super(...args);
          window.meter.contexts++;
          const tap = this.createAnalyser(), mute = this.createGain();
          mute.gain.value = 0;
          tap.connect(mute).connect(this.destination);
          Object.defineProperty(this, "destination", { value: tap });
          const samples = new Float32Array(tap.fftSize);
          setInterval(() => {
            if (this.state !== "running") return;
            tap.getFloatTimeDomainData(samples);
            if (samples.some(x => Math.abs(x) > .0005)) window.meter.signal = true;
          }, 16);
        }
      };
    `);
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    const music = button("Game music"), effects = button("Game sounds");
    const saved = () => page.evaluate(() => [localStorage.getItem("heroes.chimes"), localStorage.getItem("heroes.music")]);
    const meter = () => page.evaluate(() => (window as MeterWindow).meter);
    const reset = () => page.evaluate(() => { (window as MeterWindow).meter.signal = false; });
    const audible = () => page.waitForFunction(() => (window as MeterWindow).meter.signal);
    const quiet = async () => {
      await page.waitForTimeout(450);
      await reset();
      await button("Grove Ranger").click();
      await page.waitForTimeout(700);
      assert.deepEqual(await meter(), { contexts: 1, signal: false });
    };

    await page.goto(fixture + "#/welcome");
    await button("Rift Mage").click();
    assert.equal(await effects.getAttribute("aria-pressed"), "false");
    assert.equal(await music.getAttribute("aria-pressed"), "false");
    assert.deepEqual(await meter(), { contexts: 0, signal: false });

    await effects.click();
    assert.equal(await effects.getAttribute("aria-pressed"), "true");
    assert.equal(await music.getAttribute("aria-pressed"), "false");
    assert.equal((await saved())[0], "on");
    await button("Try moves").click();
    await page.waitForTimeout(600);
    await reset();
    await button("Try Frost Bind").click();
    await page.locator(".yard-cast[data-fired=true] .yard-hit").waitFor();
    await audible();
    await page.getByRole("dialog").getByRole("button", { name: "Game sounds" }).click();
    await button("Close").click();
    assert.equal(await effects.getAttribute("aria-pressed"), "false");
    await quiet();

    await music.click();
    assert.deepEqual(await saved(), ["off", "on"]);
    await audible();
    assert.equal((await meter()).contexts, 1);
    await page.reload();
    assert.equal(await music.getAttribute("aria-pressed"), "true");
    assert.equal(await effects.getAttribute("aria-pressed"), "false");
    assert.deepEqual(await meter(), { contexts: 0, signal: false });
    await button("Grove Ranger").click();
    await page.waitForTimeout(1000);
    await reset();
    await audible();
    await page.evaluate(() => {
      Object.defineProperty(document, "hidden", { configurable: true, value: true });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await quiet();
    await page.evaluate(() => {
      Reflect.deleteProperty(document, "hidden");
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await audible();

    await page.getByRole("link", { name: "Play daily trials" }).click();
    await button("Fight gate 1").click();
    if (!still) {
      await page.getByTestId("callout").waitFor();
      await reset();
      await audible();
      await button("Jump to the end").click();
    }
    await button("Next gate").click();
    assert.equal(await page.locator(".trial-score strong").innerText(), "156 pts");
    await music.click();
    assert.deepEqual(await saved(), ["off", "off"]);
    await quiet();

    await page.evaluate(() => { localStorage.setItem("heroes.chimes", "on"); localStorage.setItem("heroes.music", "on"); });
    await page.goto(fixture + "&silent#/welcome");
    assert.equal(await page.evaluate(() => typeof AudioContext), "undefined");
    await button("Rift Mage").click();
    await button("Try moves").click();
    await button("Try Frost Bind").click();
    await page.locator(".yard-hit").waitFor();
    assert.deepEqual(errors, []);
    await page.close();
  }
  console.log("Independent effects, music, silent output, saved preferences and unavailable audio passed at 390 and 1280px");
} finally {
  await browser.close();
  await server.close();
}
