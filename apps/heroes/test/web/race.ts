import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { createServer } from "vite";

const server = await createServer({ server: { host: "127.0.0.1", port: 0 }, logLevel: "error" });
await server.listen();
const base = server.resolvedUrls!.local[0]!;
const challenge = base + "#/trials?day=2026-03-15&rival=";
const browser = await chromium.launch({ channel: "chrome" });
const errors: string[] = [];

try {
  for (const width of [390, 1280]) {
    const page = await browser.newPage({ viewport: { width, height: 844 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(10000);
    await page.clock.setFixedTime(new Date("2026-03-15T12:00:00Z"));
    await page.addInitScript(`
      let copied = "";
      Object.defineProperty(navigator, "share", { value: undefined });
      Object.defineProperty(navigator, "clipboard", { value: {
        writeText: async url => { copied = url; }, readText: async () => copied,
      } });
    `);
    page.on("pageerror", e => errors.push(e.message));
    page.on("response", r => { if (r.status() >= 400) errors.push(r.url()); });
    await page.route("**/*", route => {
      const req = route.request(), url = new URL(req.url());
      if (req.method() === "GET" && url.origin === new URL(base).origin && !url.pathname.endsWith("/world.json")) return route.continue();
      errors.push("Unexpected request to " + req.url());
      return route.abort();
    });
    const press = (name: string) => page.getByRole("button", { name, exact: true }).click();
    const compare = page.getByRole("button", { name: "Compare runs", exact: true });
    const dialog = page.getByRole("dialog", { name: /^(Compare runs|Gate scores)$/ });
    const saved = () => page.evaluate(() => [localStorage, sessionStorage].map(s => Object.entries(s).sort()));
    const plan = page.locator("details.chase-plan");
    const summary = plan.locator("summary");
    const example = plan.locator(".chase-example");
    const fits = async (container = dialog) => assert.ok(await container.evaluate(async el => {
      await document.fonts.ready;
      return el.scrollWidth <= el.clientWidth + 1 && document.documentElement.scrollWidth <= innerWidth;
    }));
    const checkRound = async (round: number, hp: string, points: number) => {
      const option = plan.locator(".chase-rounds").getByRole("button", { name: "Round " + round, exact: true });
      await option.click();
      assert.equal(await option.getAttribute("aria-pressed"), "true");
      const text = await example.innerText();
      assert.ok(text.includes(hp + " HP"), text);
      assert.ok(text.includes(points + " pts"), text);
      await fits(plan);
    };
    const sealed = async (target: number) => {
      await dialog.getByText(`Rival · ${target} pts`, { exact: true }).waitFor();
      assert.doesNotMatch(await dialog.innerText(), /Grove Ranger|Rift Mage|Ember Guard|Sunblade|Aegis|Windstep|Nightglass/);
      assert.equal(await dialog.getByRole("button", { name: /Replay/ }).count(), 0);
      await fits();
    };
    const replay = async (who: string, hero: string) => {
      await dialog.getByRole("button", { name: who, exact: true }).click();
      await dialog.locator(".replay-shell").getByText(hero, { exact: true }).waitFor();
      await fits();
    };

    await page.goto(challenge + "09b02");
    await compare.click();
    assert.equal(await dialog.getAttribute("aria-label"), "Compare runs");
    assert.equal(await dialog.getByRole("button", { name: /^Share/ }).count(), 0);
    assert.equal(await dialog.getByRole("button", { name: "Gate 1 · Greenway" }).getAttribute("aria-pressed"), "true");
    await sealed(156);
    await press("Close");
    await press("Grove Ranger");
    await page.locator(".trial-items button").filter({ hasText: "Sunblade" }).click();
    const draft = await saved();
    assert.match(await summary.innerText(), /157 pts/);
    await summary.click();
    await checkRound(3, "26 / 68", 158);
    await checkRound(5, "39 / 68", 157);
    await page.locator(".trial-items button").filter({ hasText: "Windstep" }).click();
    assert.match(await example.innerText(), /34 \/ 58 HP/);
    await summary.click();
    assert.deepEqual(await saved(), draft);
    await page.locator(".trial-items button").filter({ hasText: "Aegis" }).click();
    await press("Fight gate 1");
    await page.locator(".trial-retry").waitFor();
    await compare.click();
    await sealed(156);
    await page.keyboard.press("Escape");
    await press("Change loadout");
    await press("Rift Mage");
    await page.locator(".trial-items button").filter({ hasText: "Windstep" }).click();
    await press("Fight gate 1");
    await page.locator(".trial-reward").filter({ hasText: "+203" }).waitFor();
    await page.getByText("47 pts ahead at gate 1").waitFor();
    const before = await saved();
    await compare.click();
    const builds = await dialog.locator(".gate-panorama .gate-pair > div").allTextContents();
    assert.match(builds[0]!, /You · 203 pts.*Rift Mage.*Windstep/);
    assert.match(builds[1]!, /Rival · 156 pts.*Grove Ranger.*Sunblade/);
    const bonuses = await dialog.locator(".gate-tally b").allTextContents();
    assert.deepEqual(bonuses, ["+100", "+83", "+20", "+100", "+36", "+20"]);
    await fits();
    await replay("Replay rival", "Grove Ranger");
    const verdict = dialog.getByTestId("fight-verdict");
    assert.doesNotMatch(await verdict.innerText(), /You won/);
    await press("Back to scores");
    assert.ok(await dialog.getByRole("button", { name: "Replay rival" }).evaluate(el => el === document.activeElement));
    await press("Gate 2 · Moonwell");
    await sealed(183);
    await press("Gate 1 · Greenway");
    await replay("Replay mine", "Rift Mage");
    assert.match(await verdict.innerText(), /You won/);
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    assert.ok(await compare.evaluate(el => el === document.activeElement));
    assert.deepEqual(await saved(), before);
    assert.equal(await page.locator(".trial-score strong").innerText(), "203 pts");
    await press("Next gate");
    assert.match(await summary.innerText(), /137 pts/);
    assert.ok(await page.locator(".trial-items button").filter({ hasText: "Windstep" }).isDisabled());
    await page.locator(".trial-items button").filter({ hasText: "Aegis" }).click();
    await press("Fight gate 2");
    await page.locator(".trial-reward").filter({ hasText: "+183" }).waitFor();
    await press("Next gate");
    await page.goto(challenge + "0");
    await page.getByText("You beat them!").waitFor();
    await compare.click();
    await press("Gate 2 · Moonwell");
    assert.equal(await dialog.getByRole("button", { name: "Replay rival" }).count(), 0);
    await replay("Replay mine", "Rift Mage");
    await page.keyboard.press("Escape");
    await page.goto(challenge + "00");
    await page.getByText(/score couldn’t be replayed/).waitFor();
    assert.equal(await plan.count(), 0);
    assert.equal(await compare.count(), 0);
    await press("Gate scores, 386 points");
    assert.equal(await dialog.getAttribute("aria-label"), "Gate scores");
    assert.equal(await dialog.getByRole("button", { name: "Replay rival" }).count(), 0);
    await replay("Replay mine", "Rift Mage");
    await dialog.getByText("You · Moonwell · 183 pts").waitFor();
    await press("Close");
    assert.equal(await page.locator(".trial-score strong").innerText(), "386 pts");

    await page.goto(challenge + "09b02");
    const podium = async () => {
      await page.evaluate(() => {
        const key = "heroes.trials.v1.2026-03-15";
        localStorage.setItem(key, "a9b02");
        localStorage.setItem(key + ".best", "a9b02");
      });
      await page.reload();
      await page.getByRole("button", { name: "Rematch rival", exact: true }).waitFor();
      await page.getByRole("button", { name: "Beat your best", exact: true }).waitFor();
      assert.equal(await page.locator(".trial-score strong").innerText(), "774 pts");
    };
    const goal = page.locator(".rival-goal");
    const target = (name: string) => dialog.getByRole("button", { name, exact: true });
    await podium();
    await press("Beat your best");
    await goal.getByText("Personal best · 774 pts").waitFor();
    await goal.getByText("Gate 1 target · 203 pts").waitFor();
    assert.match(await summary.innerText(), /204 pts/);
    await page.reload();
    await goal.getByText("Personal best · 774 pts").waitFor();
    await press("Grove Ranger");
    await page.locator(".trial-items button").filter({ hasText: "Sunblade" }).click();
    await press("Fight gate 1");
    await goal.getByText("47 pts behind at gate 1").waitFor();
    const retry = await saved();
    await compare.click();
    assert.equal(await target("Personal best").getAttribute("aria-pressed"), "true");
    await fits();
    assert.ok(await page.evaluate(() => Object.hasOwn(navigator, "clipboard") && !navigator.share));
    for (const [label, code, score] of [["Share run", "0", 156], ["Share best", "a9b02", 774]] as const) {
      await target(label).click();
      assert.equal(await page.evaluate(() => navigator.clipboard.readText()), challenge + code);
      await dialog.getByText(`${score} pts copied.`).waitFor();
      assert.equal(await dialog.locator(".share-copied:visible").count(), 1);
    }
    assert.deepEqual(await saved(), retry);
    await target("Rival").click();
    assert.equal(await target("Rival").getAttribute("aria-pressed"), "true");
    assert.equal(await target("Personal best").getAttribute("aria-pressed"), "false");
    await dialog.getByText("Rival · 156 pts", { exact: true }).waitFor();
    await target("Replay rival").waitFor();
    await press("Gate 2 · Moonwell");
    await sealed(183);
    await press("Close");
    await goal.getByText("Rival · 5/5 gates · 727 pts").waitFor();
    await page.reload();
    await goal.getByText("Tied at gate 1").waitFor();
    assert.deepEqual((await saved())[0], retry[0]);
    await podium();
    await press("Rematch rival");
    await goal.getByText("Rival · 5/5 gates · 727 pts").waitFor();
    await goal.getByText("Gate 1 target · 156 pts").waitFor();
    assert.equal(await page.locator(".trial-score strong").innerText(), "0 pts");
    await page.close();
  }
  assert.deepEqual(errors, []);
  console.log("Trial chase plans, comparisons, hidden picks, replays, partial challenges, rematches and sharing passed at 390 and 1280px");
} finally {
  await browser.close();
  await server.close();
}
