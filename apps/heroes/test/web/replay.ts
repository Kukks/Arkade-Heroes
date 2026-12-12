// The fight replay page against the engine at 1280 and 390 px, with no wallet, no world and no operator.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { hex } from "@scure/base";
import { chromium, type BrowserContext, type Page } from "playwright-core";
import { block, fight, monster } from "../../src/engine/fight.ts";
import { ELEMENTS } from "../../src/engine/genome.ts";
import vectors from "../../src/engine/fight-vectors.json" with { type: "json" };
import { fightPath } from "../../src/web/fight-link.ts";
import { evidence, log, startVite, watch, type Watch } from "./lib.ts";

const WIDTHS = [1280, 390] as const;
// Every recorded fight is a knockout within six rounds, so the bell fight is one cut off at four.
const PICKS = [{ name: "knockout", vector: 32, rounds: 6 }, { name: "bell", vector: 16, rounds: 4 }, { name: "wild", vector: 3, rounds: 6 }] as const;

const fights = PICKS.map(({ name, vector, rounds }) => {
  const v = vectors[vector]!;
  const seed = hex.decode(v.seed);
  const wild = "element" in v.b ? { element: v.b.element!, depth: v.b.depth! } : null;
  const hero = { genome: hex.decode(v.a.genome), level: v.a.level };
  const foe = wild ?? { genome: hex.decode(v.b.genome), level: v.b.level };
  const a = block(hero.genome, hero.level);
  const b = wild ? monster(seed, wild.element, wild.depth) : block(hex.decode(v.b.genome), v.b.level);
  const names = ["Hero A", wild ? `Wild ${ELEMENTS[wild.element]} creature` : "Hero B"] as const;
  return { name, path: fightPath({ seed, a: hero, b: foe, rounds }), result: fight(seed, a, b, rounds), max: [a.hp, b.hp] as const, names, wild };
});
type Fight = (typeof fights)[number];

function expectedVerdict({ result: r, names, max }: Fight): string {
  const [ha, hb] = [r.state[0].hp, r.state[1].hp];
  if (r.over) return `${names[r.winner === 0 ? 1 : 0]} is knocked out in round ${r.rounds}. ${names[r.winner]} wins.`;
  const pct = (hp: number, of: number) => ((100 * hp) / of).toFixed(1);
  const tail = ha * max[1] === hb * max[0] ? `The shares are equal, and a tie goes to side A: ${names[0]} wins.` : `${names[r.winner]} has the larger share and wins.`;
  return `At the bell after ${r.rounds} rounds, ${names[0]} keeps ${ha} of ${max[0]} hit points (${pct(ha, max[0])}%) `
    + `and ${names[1]} keeps ${hb} of ${max[1]} hit points (${pct(hb, max[1])}%). ${tail}`;
}

const { server, base } = await startVite();
const browser = await chromium.launch({ channel: "chrome" });
const watches: Watch[] = [];
const facts: Record<string, unknown> = { fights: fights.map((f) => ({ name: f.name, path: f.path, verdict: expectedVerdict(f) })) };
let shots = 0;

async function context(width: number, reducedMotion: "reduce" | "no-preference"): Promise<BrowserContext> {
  const ctx = await browser.newContext({ viewport: { width, height: 900 }, reducedMotion });
  await ctx.grantPermissions(["clipboard-read", "clipboard-write"], { origin: new URL(base).origin });
  // The shell still boots in the background; a world file that does not parse keeps it from reaching an operator.
  await ctx.route("**/world.json", (r) => r.fulfill({ contentType: "application/json", body: "{}" }));
  return ctx;
}

async function open(ctx: BrowserContext, name: string, path: string): Promise<Page> {
  const page = await ctx.newPage();
  watches.push(watch(page, name, base));
  await page.goto(`${base}#${path}`);
  return page;
}

async function shot(page: Page, name: string) {
  const file = join(evidence, `${String(++shots).padStart(2, "0")}-${name}.png`);
  await page.screenshot({ path: file, fullPage: true, animations: "disabled" });
  const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  assert.ok(over <= 0, `${name} scrolls sideways by ${over}px`);
}

const text = async (page: Page, id: string) => (await page.getByTestId(id).textContent()) ?? "";
const loggedRounds = (page: Page) => page.getByTestId("log-round").count();

async function tabTo(page: Page, name: string) {
  for (let i = 0; i < 40; i++) {
    await page.keyboard.press("Tab");
    if (await page.evaluate((n) => document.activeElement?.textContent === n, name)) {
      assert.ok(await page.evaluate(() => document.activeElement!.matches(":focus-visible")), `${name} shows its focus`);
      return;
    }
  }
  throw new Error(`Tab never reached ${name}`);
}

async function assertEnd(page: Page, f: Fight, where: string) {
  assert.equal(await text(page, "fight-verdict"), expectedVerdict(f), `${where}: verdict`);
  assert.equal(Number(await text(page, "hp-a")), f.result.state[0].hp, `${where}: side A hit points`);
  assert.equal(Number(await text(page, "hp-b")), f.result.state[1].hp, `${where}: side B hit points`);
  assert.equal(await loggedRounds(page), f.result.log.length, `${where}: log rounds`);
}

let failed = false;
try {
  assert.ok(fights[0]!.result.over && !fights[1]!.result.over && fights[2]!.wild, "the picks are a knockout, a bell and a wild creature");
  assert.ok(fights.every((f) => f.result.log.length >= 3), "every pick has a distinct start, middle and end");

  for (const width of WIDTHS) {
    const ctx = await context(width, "no-preference");
    for (const f of fights) {
      const where = `${f.name} at ${width}`;
      const page = await open(ctx, where, f.path);
      await page.getByRole("heading", { name: "Fight replay" }).waitFor();
      assert.equal(await loggedRounds(page), 0, `${where}: opens on the start`);
      assert.deepEqual([Number(await text(page, "hp-a")), Number(await text(page, "hp-b"))], f.max, `${where}: full hit points at the start`);
      assert.equal(await page.getByRole("log").getAttribute("aria-live"), "polite");
      await shot(page, `${f.name}-start-${width}`);

      await tabTo(page, "Step forward");
      const n = f.result.log.length;
      for (let i = 1; i <= n; i++) {
        await page.keyboard.press("Enter");
        assert.equal(await loggedRounds(page), i, `${where}: round ${i} after ${i} presses`);
        if (i === Math.ceil(n / 2)) await shot(page, `${f.name}-middle-${width}`);
      }
      await assertEnd(page, f, where);
      await shot(page, `${f.name}-end-${width}`);
      log(`ok ${where}: ${await text(page, "fight-verdict")}`);

      const review = page.getByRole("button", { name: "Review moves" });
      await review.click();
      const cursor = page.getByRole("slider", { name: "Fight move" });
      assert.equal(await cursor.evaluate(el => el === document.activeElement), true);
      if (f.name === "bell") {
        assert.equal(await cursor.inputValue(), "4");
        assert.match(await page.locator(".move-story").innerText(), /critical hit/);
      }
      await page.keyboard.press("Home");
      assert.deepEqual([Number(await text(page, "hp-a")), Number(await text(page, "hp-b"))], f.max);
      if (f.name === "knockout") {
        for (let i = 0; i < 7; i++) await page.keyboard.press("ArrowRight");
        assert.match(await page.locator(".move-badges").innerText(), /Stun/);
        await page.getByRole("button", { name: "Next move" }).click();
        assert.match(await page.locator(".move-badges").innerText(), /Turn lost/);
        assert.deepEqual([await text(page, "hp-a"), await text(page, "hp-b")], ["132", "33"]);
        await shot(page, `stunned-${width}`);
      }
      await cursor.press("End");
      await page.keyboard.press("Escape");
      assert.equal(await review.evaluate(el => el === document.activeElement), true);
      await assertEnd(page, f, where + " after review");

      if (width === WIDTHS[0] && f === fights[0]) {
        const press = (name: string) => page.getByRole("button", { name, exact: true }).click();
        await press("Step back");
        assert.equal(await loggedRounds(page), n - 1, "step back removes a round");
        await press("Restart");
        assert.equal(await loggedRounds(page), 0, "restart returns to the start");
        await press("Jump to the end");
        await assertEnd(page, f, `${where} after jumping`);
        await press("Restart");
        await press("Fast");
        await press("Play");
        await page.getByTestId("fight-verdict").waitFor({ timeout: 15_000 });
        await assertEnd(page, f, `${where} after playing`);
        await press("Copy link");
        await page.getByText("Link copied.").waitFor();
        assert.equal(await page.evaluate(() => navigator.clipboard.readText()), `${base}#${f.path}`);
      }
      await page.close();
    }

    const bad = await open(ctx, `malformed at ${width}`, "/fight?seed=xyz&a=1&b=2&rounds=4");
    await bad.getByRole("alert").getByText('The field "seed"').waitFor();
    await shot(bad, `malformed-${width}`);
    await bad.goto(`${base}#${fights[0]!.path.replace("rounds=6", "rounds=21")}`);
    await bad.getByRole("alert").getByText('The field "rounds"').waitFor();
    await bad.close();
    await ctx.close();
  }

  const still = await context(WIDTHS[0], "reduce");
  for (const f of fights) {
    const page = await open(still, `${f.name} with reduced motion`, f.path);
    await page.getByRole("heading", { name: "Fight replay" }).waitFor();
    assert.equal(await page.getByTestId("fight-verdict").count(), 1, `${f.name}: the end is shown at once with reduced motion`);
    await assertEnd(page, f, `${f.name} with reduced motion`);
    await page.close();
  }
  await still.close();

  const problems = watches.flatMap((w) => w.problems);
  facts.problems = problems;
  facts.origins = watches.map((w) => [...w.origins]);
  assert.deepEqual(problems, [], "console errors, failed requests or unexpected origins");
  log(`PASS: fight replay, ${shots} screenshots in ${evidence}`);
} catch (e) {
  failed = true;
  log(`FAIL: ${e instanceof Error ? e.stack : String(e)}`);
  for (const ctx of browser.contexts()) for (const p of ctx.pages()) await p.screenshot({ path: join(evidence, `failure-${Math.random().toString(36).slice(2, 6)}.png`), fullPage: true }).catch(() => undefined);
} finally {
  writeFileSync(join(evidence, "replay.json"), JSON.stringify(facts, null, 2));
  await browser.close();
  await server.close();
}
process.exit(failed ? 1 : 0);
