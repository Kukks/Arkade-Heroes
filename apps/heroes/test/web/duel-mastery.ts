import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { createServer } from "vite";

const server = await createServer({ server: { host: "127.0.0.1", port: 0 }, logLevel: "error" });
await server.listen();
const base = server.resolvedUrls!.local[0]!;
const host = new URL(base).origin;
const fixture = base + "test/web/game-mocks.html?canvas";
const duel = "#/arena?hero=4294967303&item=1";
const browser = await chromium.launch({ channel: "chrome" });
try {
  for (const width of [390, 1280]) {
    const page = await browser.newPage({ viewport: { width, height: 844 }, reducedMotion: width === 390 ? "reduce" : "no-preference" });
    page.setDefaultTimeout(10000);
    const errors: string[] = [];
    page.on("pageerror", e => errors.push(e.message));
    page.on("response", r => { if (r.status() >= 400) errors.push(r.url()); });
    await page.route("**/*", route => {
      const request = route.request();
      if (request.method() === "GET" && new URL(request.url()).origin === host) return route.continue();
      errors.push("Unexpected request to " + request.url());
      return route.abort();
    });
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    const plan = page.locator(".duel-plan");
    const gear = plan.getByRole("group", { name: "Duel gear" });
    const auto = page.getByLabel("Auto-concede in this challenge");
    const accept = page.getByLabel("Auto-concede in duels I accept");
    const snapshot = () => page.evaluate(() => [
      document.querySelector(".mock-game-topbar .pill")?.textContent,
      JSON.stringify(localStorage), JSON.stringify(sessionStorage),
    ]);
    const fits = async () => {
      const spills = await page.evaluate(async () => {
        await document.fonts.ready;
        return [...document.querySelectorAll("html, .duel-plan, .duel-gear button, .challenge-post, .duel-scout, .scout-stage")]
          .filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.textContent);
      });
      assert.deepEqual(spills, [], "Overflow at " + width + "px");
      assert.equal(await page.locator("dialog.sheet").count(), 0);
    };

    await page.goto(fixture + "&duelGear" + duel);
    await plan.filter({ hasText: /\+12 mastery/i }).waitFor();
    const initial = await snapshot();
    await page.evaluate(() => {
      document.addEventListener("submit", e => { e.preventDefault(); throw new Error("Planner submitted a form"); }, true);
      const read = window.fetch;
      window.fetch = (input, init) => {
        const method = init?.method ?? (input instanceof Request ? input.method : "GET");
        if (method !== "GET") throw new Error("Planner attempted a write");
        return read(input, init);
      };
    });
    const blade = "Iron Blade (attack +4%)";
    for (const name of ["No item", blade, "Oak Ward (defence +8%)", "Swift Boots (initiative +2)", "Lucky Charm (fortune +2)"]) {
      assert.equal(await gear.getByRole("button", { name, exact: true }).getAttribute("aria-pressed"), String(name === blade));
    }
    assert.match(await plan.innerText(), /rated 483\+/);
    assert.match(await plan.innerText(), /19\s*\/\s*100/);
    assert.match(await plan.innerText(), /Scout/);
    await fits();
    await button("330 sat").click();
    await button("No item").click();
    assert.match(await plan.innerText(), /\+7 mastery/i);
    assert.match(await plan.innerText(), /rated 481\+/);
    assert.match(await plan.innerText(), /14\s*\/\s*100/);
    assert.equal(await button("330 sat").getAttribute("aria-pressed"), "true");
    assert.ok(await auto.isChecked() && await accept.isChecked());
    await button("Set up mastery duel").click();
    assert.ok(await button("Review duel setup").isVisible());
    assert.equal(await button("No stake").getAttribute("aria-pressed"), "true");
    assert.equal(await button("Within 10%").getAttribute("aria-pressed"), "true");
    assert.ok(!await auto.isChecked() && await accept.isChecked());
    assert.ok(await page.locator("#post-title").evaluate(el => el === document.activeElement));
    await page.locator(".arena-kit-change").click();
    assert.ok(await button("No item").evaluate(el => el === document.activeElement));
    await button(blade).click();
    assert.match(await page.locator(".post-form").innerText(), /Ratings 483–589/);
    assert.match(await page.locator(".arena-stage").innerText(), /Ratings 483–589/);
    await fits();

    await page.getByRole("group", { name: "Choose a fighter" }).getByRole("button", { name: /#12/ }).click();
    await plan.locator('a[href="#/hero/4294967308?panel=kit"]').waitFor();
    assert.equal(await gear.count(), 0);
    await fits();
    await page.getByRole("link", { name: "Death matches" }).click();
    await page.locator(".death-board").waitFor();
    assert.equal(await plan.count(), 0);
    assert.deepEqual(await snapshot(), initial);

    await page.goto(fixture + "&duelGear" + duel);
    await button("Lucky Charm (fortune +2)").click();
    await plan.getByRole("link", { name: /Open kit/ }).click();
    const bag = page.locator(".bag-kit");
    const use = bag.getByRole("link", { name: "Use in Arena" });
    assert.equal(await use.getAttribute("href"), "#/arena?hero=4294967303&item=4");
    await use.click();
    assert.equal(await button("Lucky Charm (fortune +2)").getAttribute("aria-pressed"), "true");
    assert.deepEqual(await snapshot(), initial);
    await fits();

    await page.goto(fixture + duel);
    await plan.locator('a[href="#/hero/4294967303?panel=kit"]').waitFor();
    assert.equal(await gear.count(), 0);

    const open = fixture + "&duelGear&joinDuel";
    await page.goto(open + "#/arena");
    await button("Scout 2 open duels").click();
    assert.ok(await page.locator("#open-title").evaluate(el => el === document.activeElement));
    const row = (n: number) => page.getByRole("listitem", { name: `Challenge from hero #${n}` });
    const scout = (n: number, hero = 7) => row(n).getByRole("button", { name: `Scout #${hero}`, exact: true }).click();
    const panel = row(24).locator(".duel-scout");
    const sheet = page.getByRole("dialog", { name: "Accept with hero #7" });
    const read = sheet.getByRole("combobox", { name: "Item" });
    await scout(24);
    await panel.getByText("+7 mastery on a full win").waitFor();
    assert.ok(await panel.getByRole("button", { name: /Oak Ward.*Out of range/ }).isDisabled());
    await panel.getByRole("button", { name: /Iron Blade.*58% practice wins/ }).click();
    await panel.getByText("+12 mastery on a full win").waitFor();
    assert.match(await panel.innerText(), /149 \/ 256/);
    assert.match(await panel.innerText(), /Rookie 7 → Scout 19/);
    await fits();
    await panel.getByRole("button", { name: "Accept with #7" }).click();
    await sheet.getByText("+12 mastery on a full win").waitFor();
    assert.equal(await read.inputValue(), "1");
    assert.match(await sheet.innerText(), /58% of 256 practice fights/);
    assert.match(await sheet.innerText(), /nothing is staked/);
    assert.match(await sheet.innerText(), /Auto-concede:/);
    const digest = sheet.locator(".digest");
    const armed = await digest.innerText();
    await read.selectOption("0");
    await sheet.getByText("+7 mastery on a full win").waitFor();
    assert.notEqual(await digest.innerText(), armed);
    await button("Cancel").click();
    assert.ok(await accept.isChecked());
    await scout(24, 12);
    assert.equal(await panel.locator(".duel-gear").count(), 0);
    await fits();

    await page.goto(open + "#/arena/accept?o=25");
    await accept.uncheck();
    await scout(25);
    const linked = page.locator(".arena-invite .duel-scout");
    await linked.getByText(/No mastery.*481/).waitFor();
    await linked.getByRole("button", { name: /Swift Boots/ }).click();
    await linked.getByText(/No mastery.*483/).waitFor();
    await fits();
    await linked.getByRole("button", { name: "Accept with #7" }).click();
    await sheet.getByText(/No mastery.*483/).waitFor();
    assert.equal(await read.inputValue(), "3");
    assert.equal(await sheet.getByTestId("facts").getByText("330 sat").count(), 1);
    assert.doesNotMatch(await sheet.innerText(), /Auto-concede:/);
    await button("Cancel").click();
    assert.ok(!await accept.isChecked());
    assert.deepEqual(await snapshot(), initial);

    await page.goto(open + "&emptyBagAtReview#/arena");
    await scout(24);
    await panel.getByRole("button", { name: /Iron Blade/ }).click();
    await panel.getByRole("button", { name: "Accept with #7" }).click();
    await row(24).getByRole("alert").filter({ hasText: /no longer available/ }).waitFor();
    await fits();

    await page.goto(open + "&rookie" + duel);
    await plan.getByText("No gear mark until level 10").waitFor();
    await plan.getByText("+7 mastery").waitFor();
    await scout(25);
    await row(25).getByRole("button", { name: /Iron Blade/ }).click();
    await row(25).getByText("No stat gain or gear mark").waitFor();
    await row(25).getByText("+7 mastery on a full win").waitFor();
    await fits();
    assert.deepEqual(errors, []);
    await page.close();
  }
  console.log("Duel planning, scouting, gear, mastery and unsigned review passed at 390 and 1280px");
} finally {
  await browser.close();
  await server.close();
}
