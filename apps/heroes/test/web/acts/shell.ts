// The shell: a roster card from egg to hunt, the give sheet opened and left, and every route at both widths with a hero hunting.
import assert from "node:assert/strict";
import { hex } from "@scure/base";
import type { Locator, Page } from "playwright-core";
import vectors from "../../../src/engine/fight-vectors.json" with { type: "json" };
import { heroBySerial } from "../../../src/world/heroes.ts";
import { spend } from "../../../src/world/tx.ts";
import { enterHunt } from "../../../src/world/wilds.ts";
import { MAX_ROUNDS, fightPath } from "../../../src/web/fight-link.ts";
import { LONG, NARROW, SHORT, WIDE, label, text, type Act } from "../kit.ts";

export const server = true;

const heading = (name: string) => (p: Page) => p.getByRole("heading", { name, exact: true });
const grave = (p: Page) => p.getByTestId("grave").getByText("The ledger shows no death or retirement for this hero, so it has no headstone.");
const noRecord = (p: Page) => p.getByText("This hero’s record is currently unavailable.");

const act: Act = async (kit) => {
  const a = await kit.player("A");
  const { page } = a;
  const go = (route: string) => page.goto(`${kit.base}#${route}`);
  await text(page, "No heroes yet");
  await kit.shot(page, "roster-empty");
  await kit.fund(a, 30_000);
  await go("/play");
  await kit.shot(page, "play-no-hero");

  const serial = await kit.summon(a);
  await go("/");
  const next = page.getByTestId("next");
  assert.match((await next.textContent()) ?? "", /^Hatching( in \d+ s)?$/, "an egg's card");
  const shown = await next.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
  });
  assert.ok(shown, "an egg's next action is drawn above its pod");
  await kit.shot(page, "roster-egg");
  await next.filter({ hasText: /^Ready$/ }).waitFor(LONG);
  await kit.hatched(serial);
  await kit.shot(page, "roster-ready");

  await go("/wallet");
  const code = (await page.getByTestId("hero-code").textContent())!;
  await go(`/hero/${serial}?panel=manage`);
  await page.getByLabel("Receiver's hero code").fill(code);
  const sheet = page.getByRole("dialog", { name: `Give hero ${label(serial)}` });
  await page.getByRole("button", { name: "Check code" }).click();
  await sheet.waitFor(LONG);
  await page.keyboard.press("Escape");
  await sheet.waitFor({ state: "detached", ...SHORT });
  await page.getByRole("button", { name: "Check code" }).click();
  await sheet.getByText("Once sent, you cannot undo it.").waitFor(LONG);
  await kit.shot(page, "give-sheet", false);
  await page.setViewportSize({ width: NARROW, height: WIDE.height });
  const fit = await sheet.evaluate((d) => ({ left: d.getBoundingClientRect().left, right: d.getBoundingClientRect().right, inner: d.scrollWidth - d.clientWidth, width: innerWidth }));
  assert.ok(fit.left >= 0 && fit.right <= fit.width && fit.inner <= 0, `the give sheet fits at ${NARROW} px: ${JSON.stringify(fit)}`);
  await page.setViewportSize(WIDE);
  await sheet.getByRole("button", { name: "Cancel" }).click();
  await sheet.waitFor({ state: "detached", ...SHORT });

  const hero = await heroBySerial(kit.world, serial);
  assert.ok(hero, "the hatched hero, read by serial");
  const t = BigInt(Math.floor(Date.now() / 1000));
  const entry = await enterHunt(kit.world, hero, { element: 0, depth: 0, length: 600n, t, notAfter: t + 300n, sign: a.sign });
  await spend(kit.world, entry.legs, entry.spec);
  const strip = page.getByTestId("session-strip");
  await strip.getByText(new RegExp(`^Hero ${label(serial)} is hunting, drand round \\d+ (in \\d+ s|drawn)\\.$`)).waitFor(LONG);
  await go("/");
  assert.match((await next.textContent()) ?? "", /^Hunting round \d+ (in \d+ s|drawn)$/, "a hunting hero's card");

  const v = vectors[32]!;
  const fight = fightPath({
    seed: hex.decode(v.seed), a: { genome: hex.decode(v.a.genome), level: v.a.level }, b: { genome: hex.decode(v.b.genome), level: v.b.level }, rounds: MAX_ROUNDS,
  });
  const none = serial + 1n;
  const routes: readonly [string, string, string, (p: Page) => Locator][] = [
    ["/", "roster", "Roster", heading("Your heroes")],
    ["/play", "play", "Play", heading("Play")],
    ["/wallet", "wallet", "Wallet", heading("Wallet")],
    ["/summon", "summon", "Play", heading("Summon")],
    ["/hunt", "hunt", "Play", heading("Hunt")],
    [`/hunt?hero=${serial}`, "hunt-hero", "Play", heading("Hunt")],
    ["/arena", "arena", "Play", heading("Arena")],
    ["/arena?mode=death", "arena-death", "Play", heading("Death match")],
    ["/breed", "breed", "Play", heading("Breed")],
    ["/graveyard", "graveyard", "Play", heading("Graveyard")],
    ["/forge", "forge", "Play", heading("Forge")],
    [`/grave/${none}`, "grave", "Play", grave],
    [`/hero/${serial}`, "hero-hunting", "Roster", heading(`Hero ${label(serial)}`)],
    [`/hero/${none}`, "hero-no-coin", "Roster", noRecord],
    [fight, `fight-${MAX_ROUNDS}-rounds`, "Play", heading("Fight replay")],
    ["/gallery", "gallery", "Roster", heading("Hero gallery")],
  ];
  for (const [route, name, tab, ready] of routes) {
    await go(route);
    await ready(page).first().waitFor(LONG);
    await strip.waitFor(SHORT);
    assert.equal(await page.locator('nav[aria-label="Main"] a.active').textContent(), tab, `${route}: the tab`);
    if (route === `/hero/${serial}`) {
      await page.getByRole("link", { name: "Manage", exact: true }).click();
      await text(page, "A hero can be given once its session ends.");
      const heroPlay = page.getByRole("navigation", { name: "Hero sections" }).getByRole("link", { name: "Play", exact: true });
      await heroPlay.click();
      await page.getByRole("navigation", { name: "Hero sections" }).locator('a[aria-current="page"]').filter({ hasText: /^Play$/ }).waitFor(SHORT);
    }
    await kit.shot(page, name);
  }
};
export default act;
