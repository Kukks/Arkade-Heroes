// One summon and one hatch submitted from a real Chrome page through the world layer.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium, type BrowserContext, type Page } from "playwright-core";
import { serializeManifest } from "../../src/world/manifest.ts";
import { evidence, genesis, log, mintNote, stack, startVite, watch, type Watch } from "./lib.ts";

type T = Record<string, (...a: never[]) => Promise<Record<string, unknown> & { key?: string; program?: string }>>;
declare const t: T;

const { manifest } = await genesis();
const { server, base } = await startVite();
const browser = await chromium.launch({ channel: "chrome" });
const watches: Watch[] = [];
const result: Record<string, unknown> = { manifest: JSON.parse(serializeManifest(manifest)) };
const url = `${base}test/web/spend.html?${new URLSearchParams({ operator: stack.arkdUrl, explorer: stack.esploraUrl, renewWindow: String(manifest.renewWindow) })}`;

async function open(ctx: BrowserContext, name: string): Promise<Page> {
  await ctx.route("**/world.json", (r) => r.fulfill({ contentType: "application/json", body: serializeManifest(manifest) }));
  const page = await ctx.newPage();
  watches.push(watch(page, name, base));
  await page.goto(url);
  await page.waitForFunction(() => document.getElementById("out")?.textContent === "ready");
  return page;
}

const step = async (page: Page, name: string, fn: (...a: never[]) => unknown, arg?: unknown) => {
  const t0 = Date.now();
  const r = await page.evaluate(fn as never, arg as never);
  result[name] = r;
  log(`${name} (${Date.now() - t0} ms): ${JSON.stringify(r)}`);
  writeFileSync(join(evidence, "spend.json"), JSON.stringify(result, null, 2));
  return r as Record<string, string> & Record<string, unknown>;
};

let failed = false;
try {
  const a = await open(await browser.newContext(), "A");
  const fresh = await step(a, "fresh", () => t.open!());
  const redeemed = await step(a, "redeemed", (n: string) => t.redeem!(n as never), mintNote(30_000));
  await step(a, "world", () => t.world!());
  const funded = await step(a, "funded", () => t.fund!());
  const summoned = await step(a, "summoned", (txid: string) => t.summon!(txid as never), funded.txid);
  const hatched = await step(a, "hatched", () => t.hatch!());
  await a.reload();
  await a.waitForFunction(() => document.getElementById("out")?.textContent === "ready");
  const reloaded = await step(a, "reloaded", () => t.open!());
  await step(a, "world2", () => t.world!());
  const mine = await step(a, "mine", () => t.mine!());

  const b = await browser.newContext();
  await b.addInitScript((p) => localStorage.setItem("heroes.phrase", p), fresh.phrase!);
  const clean = await step(await open(b, "A-clean"), "cleanContext", () => t.open!());

  const tuple = (r: Record<string, unknown>) => ({ key: r.key, program: r.program });
  for (const [k, r] of Object.entries({ redeemed, funded, reloaded, clean })) assert.deepEqual(tuple(r), tuple(fresh), `${k}: key or program moved`);
  const hero = hatched.hero as unknown as Record<string, unknown>;
  assert.equal(hero.ownerKey, fresh.key);
  assert.equal(hero.ownerProgram, fresh.program);
  assert.equal(hero.mode, 0);
  assert.equal(hero.modeRound, summoned.round);
  assert.equal(hero.genome, hatched.derived);
  assert.deepEqual(Object.values(mine).map((h) => (h as unknown as { serial: string }).serial), [hero.serial]);
  const problems = watches.flatMap((w) => w.problems);
  result.problems = problems;
  result.origins = watches.map((w) => [...w.origins]);
  assert.deepEqual(problems, []);
  log("PASS: summon and hatch from the page; key and program equal at all five points");
} catch (e) {
  failed = true;
  log(`FAIL: ${e instanceof Error ? e.stack : String(e)}`);
} finally {
  writeFileSync(join(evidence, "spend.json"), JSON.stringify(result, null, 2));
  await browser.close();
  await server.close();
}
process.exit(failed ? 1 : 0);
