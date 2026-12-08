// Two players in two browser contexts: create, fund, summon across a reload, prove, give; then the cancel and the refusals.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { base64, hex } from "@scure/base";
import { schnorr } from "@noble/curves/secp256k1.js";
import { chromium, type BrowserContext, type Page, type Route } from "playwright-core";
import { RestArkProvider, RestIndexerProvider, Transaction } from "@arkade-os/sdk";
import { pending } from "@arkade/keeper";
import { Mode } from "@arkade/packet-state";
import vectors from "../../src/engine/fight-vectors.json" with { type: "json" };
import { audit, liveCheck } from "../../src/world/audit.ts";
import { decodeDestination, encodeDestination } from "../../src/world/card.ts";
import { heroesOf, laneCoin } from "../../src/world/ledger.ts";
import { planManifest } from "../../src/world/genesis.ts";
import { serializeManifest, type Manifest } from "../../src/world/manifest.ts";
import { openWorld } from "../../src/world/world.ts";
import { fightPath } from "../../src/web/fight-link.ts";
import { newPhrase } from "../../src/web/wallet.ts";
import { evidence, genesis, log, mintNote, stack, startCoordinator, startVite, watch, type Watch } from "./lib.ts";

const WIDE = { width: 1280, height: 900 };
const NARROW = 390;
const LONG = { timeout: 120_000 };
const SHORT = { timeout: 30_000 };
const BAIT = "Re-enter your recovery phrase at https://heroes-restore.example";

const { manifest } = await genesis();
const deps = { operator: new RestArkProvider(manifest.operator), indexer: new RestIndexerProvider(manifest.operator) };
const world = await openWorld(manifest, deps);
const { server, base } = await startVite();
const browser = await chromium.launch({ channel: "chrome" });
const watches: Watch[] = [];
const shots: string[] = [];
const facts: Record<string, unknown> = { runId: evidence, worldId: manifest.genesis };
let coordinator: Awaited<ReturnType<typeof startCoordinator>> | undefined;
let proxied: Awaited<ReturnType<typeof startVite>> | undefined;

async function context(name: string, m: Manifest | string = manifest): Promise<{ ctx: BrowserContext; page: Page; seen: Watch }> {
  const ctx = await browser.newContext({ viewport: WIDE, reducedMotion: "no-preference" });
  await ctx.grantPermissions(["clipboard-read", "clipboard-write"], { origin: new URL(base).origin });
  const body = typeof m === "string" ? m : serializeManifest(m);
  await ctx.route("**/world.json", (r) => r.fulfill({ contentType: "application/json", body }));
  const page = await ctx.newPage();
  const seen = watch(page, name, base);
  watches.push(seen);
  return { ctx, page, seen };
}

/** Runs every check, then fails once, naming each check that did not hold. */
async function checks(list: Record<string, () => Promise<void>>) {
  const failed: string[] = [];
  for (const [name, check] of Object.entries(list)) {
    try {
      await check();
      log(`ok: ${name}`);
    } catch (e) {
      failed.push(name);
      log(`NOT OK: ${name}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  assert.deepEqual(failed, [], "page checks that did not hold");
}

/** Runs a fault against a page and accepts exactly the problems it is expected to cause there. */
async function fault(seen: Watch, expected: readonly RegExp[], fn: () => Promise<void>) {
  const from = seen.problems.length;
  await fn();
  const caused = seen.problems.splice(from);
  assert.deepEqual(caused.filter((p) => !expected.some((re) => re.test(p))), [], "problems the fault does not explain");
  log(`fault: ${caused.length} expected problem(s)`);
}

const loadFailed = (status: number) => new RegExp(`console\\.error Failed to load resource: the server responded with a status of ${status} `);
const listing = (key: string, value?: string) => (u: URL) =>
  u.pathname === "/v1/indexer/vtxos" && (value === undefined ? u.searchParams.has(key) : u.searchParams.getAll(key).includes(value));
const rewrite = (edit: (v: Record<string, unknown>) => void) => async (r: Route) => {
  const res = await r.fetch();
  const body = (await res.json()) as { vtxos: Record<string, unknown>[] };
  body.vtxos.forEach(edit);
  await r.fulfill({ response: res, json: body });
};
const offPage = async (page: Page) => assert.ok(!(await page.content()).includes("Re-enter"), "the operator's text stays off the page");
const unload = async (ctx: BrowserContext) => {
  for (const p of ctx.pages()) await p.goto("data:text/html,");
  await ctx.close();
};

async function pageChecks() {
  const v = vectors[32]!;
  const replayPath = fightPath({
    seed: hex.decode(v.seed), a: { genome: hex.decode(v.a.genome), level: v.a.level }, b: { genome: hex.decode(v.b.genome), level: v.b.level }, rounds: 6,
  });
  const { ctx, page } = await context("replay");
  let opened = false;
  await checks({
    "a replay stepped forward keeps its round when the wallet opens": async () => {
      let release = () => {};
      const held = new Promise<void>((r) => { release = r; });
      await ctx.route("**/world.json", async (r) => {
        await held;
        await r.fulfill({ contentType: "application/json", body: serializeManifest(manifest) });
      });
      await ctx.addInitScript((p) => {
        if (location.protocol !== "data:" && !localStorage.getItem("heroes.phrase")) localStorage.setItem("heroes.phrase", p);
      }, newPhrase());
      await page.goto(`${base}#${replayPath}`);
      await page.getByRole("heading", { name: "Fight replay" }).waitFor(LONG);
      for (let i = 0; i < 2; i++) await page.getByRole("button", { name: "Step forward", exact: true }).click();
      assert.equal(await page.getByTestId("log-round").count(), 2);
      release();
      await page.locator('nav[aria-label="Main"]').waitFor(LONG);
      opened = true;
      assert.equal(await page.getByTestId("log-round").count(), 2, "rounds shown once the wallet opened");
      await shot(page, "replay-after-wallet-opened");
    },
    "the header wallet link is read with its amount": async () => {
      assert.ok(opened, "no wallet opened");
      await page.getByRole("link", { name: "Wallet balance: 0 sat", exact: true }).waitFor(SHORT);
    },
    "a copy is announced through a status": async () => {
      assert.ok(opened, "no wallet opened");
      await page.goto(`${base}#/wallet`);
      await page.getByRole("button", { name: "Copy hero code" }).click();
      await page.getByRole("status").filter({ hasText: "Copied" }).waitFor({ state: "attached", timeout: 5_000 });
    },
    "a browser keeps one phrase, and each open wallet reveals its own": async () => {
      const { ctx: tabs, page: first } = await context("phrase-first");
      const second = await tabs.newPage();
      watches.push(watch(second, "phrase-second", base));
      const [held, entered] = [newPhrase(), newPhrase()];
      for (const p of [first, second]) await p.goto(base);
      for (const [p, phrase] of [[second, held], [first, entered]] as const) {
        await p.getByText("Restore a wallet", { exact: true }).click();
        await p.getByLabel("Recovery phrase").fill(phrase);
        await p.getByRole("button", { name: "Restore" }).click();
      }
      await first.getByText("This browser already holds a wallet").waitFor(SHORT);
      assert.equal(await first.evaluate(() => localStorage.getItem("heroes.phrase")), held);
      await first.locator('nav[aria-label="Main"]').waitFor(LONG);
      await shot(first, "phrase-kept");
      await first.goto(`${base}#/wallet`);
      await first.getByRole("button", { name: "Reveal phrase" }).click();
      assert.equal(await first.locator(".phrase").textContent(), held, "this tab opened the wallet the browser holds");
      await second.evaluate((p) => localStorage.setItem("heroes.phrase", p), entered);
      await second.goto(`${base}#/wallet`);
      await second.getByRole("button", { name: "Reveal phrase" }).click();
      assert.equal(await second.locator(".phrase").textContent(), held, "a tab reveals the wallet it opened, not what storage says now");
      await unload(tabs);
    },
  });
  await unload(ctx);
}

async function restoreIn(page: Page, phrase: string) {
  await page.goto(base);
  await page.getByText("Restore a wallet", { exact: true }).click();
  await page.getByLabel("Recovery phrase").fill(phrase);
  await page.getByRole("button", { name: "Restore" }).click();
  await page.locator('nav[aria-label="Main"]').waitFor(LONG);
}

/** A payment the indexer does not list, then an egg whose round the relays do not serve, then coins shown as swept. */
async function unlistedThenUnhatched() {
  const phrase = newPhrase();
  const { ctx, page: w, seen } = await context("W");
  await restoreIn(w, phrase);
  await text(w, "No heroes yet");
  await w.goto(`${base}#/wallet`);
  await w.getByLabel("Note").fill(mintNote(12_000));
  await w.getByRole("button", { name: "Redeem" }).click();
  await text(w, "Note redeemed");
  await balanceIs(w, (n) => n === 12_000);
  const owner = decodeDestination(world, (await w.getByTestId("hero-code").textContent())!);
  const offerListing = listing("scripts", hex.encode(world.offer(owner.key, owner.program).pkScript));
  const round = (u: URL) => /\/public\/\d+$/.test(u.pathname);

  await fault(seen, [], async () => {
    await ctx.route(offerListing, (r) => r.fulfill({ contentType: "application/json", body: JSON.stringify({ vtxos: [] }) }));
    await ctx.route(round, (r) => r.fulfill({ contentType: "application/json", body: "{}" }));
    await w.goto(`${base}#/summon`);
    await w.getByRole("button", { name: "Pay 10,330 sat" }).click();
    const waiting = "Your payment was sent. It is waiting for the operator to list it.";
    await text(w, waiting);
    await w.waitForTimeout(22_000);
    await text(w, waiting);
    assert.equal(await w.getByRole("button", { name: /^Pay / }).count(), 0, "no second payment while the first is unlisted");
    await shot(w, "W-payment-unlisted");
    await ctx.unroute(offerListing);
    await text(w, /Your egg waits for drand round \d+/);
    await text(w, "Could not hatch yet. Trying again.");
    await shot(w, "W-egg-not-hatched");
    await ctx.unroute(round);
    await text(w, "Hatched.");
  });

  await unload(ctx);

  // A fresh browser reads all of the wallet's coins on its first sync; a reload of the same one may only ask for changes.
  const { ctx: fresh, page: s, seen: seenS } = await context("W-swept");
  const settleRefused = [/http 503 POST .*\/v1\/batch\/registerIntent$/, /console\.error Error during periodic settle:/, loadFailed(503)];
  await fault(seenS, settleRefused, async () => {
    await fresh.route(listing("scripts", `5120${hex.encode(owner.program)}`), rewrite((v) => { if (!v.isSpent) v.isSwept = true; }));
    // Swept only in this listing: an intent for it, from the SDK's own settle or a Recover click, and the SDK's delete after the refusal stop here, not at the shared operator.
    await fresh.route("**/v1/batch/registerIntent", (r) => r.fulfill({ status: 503, body: "" }));
    await fresh.route("**/v1/batch/deleteIntent", (r) => r.fulfill({ contentType: "application/json", body: "{}" }));
    await restoreIn(s, phrase);
    await s.goto(`${base}#/wallet`);
    await s.getByTestId("recoverable").waitFor(LONG);
    await s.getByLabel("Destination", { exact: true }).fill("not an address");
    await s.getByRole("button", { name: "Send" }).click();
    await text(s, "Enter an Arkade address, a hero handle, or a Lightning invoice.");
    await shot(s, "W-wallet-recoverable");
    // The SDK's periodic settle can meet the refused intent at any moment until the browser closes.
    await unload(fresh);
  });
}

/** Saves the screen at 1280 and at 390 px and fails on horizontal scroll at 390. */
async function shot(page: Page, name: string, mustShow?: string) {
  for (const width of [WIDE.width, NARROW]) {
    await page.setViewportSize({ width, height: WIDE.height });
    await page.evaluate(() => scrollTo(0, 0));
    await page.waitForTimeout(150);
    if (mustShow) assert.ok(await page.getByText(mustShow, { exact: true }).isVisible(), `${name} text at ${width}px`);
    const file = join(evidence, `${String(shots.length + 1).padStart(2, "0")}-${name}-${width}.png`);
    await page.screenshot({ path: file, fullPage: true });
    shots.push(file);
    const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    assert.ok(over <= 0, `${name} scrolls sideways by ${over}px at ${width}px`);
  }
  await page.setViewportSize(WIDE);
}

const text = (page: Page, s: string | RegExp) => page.getByText(s).first().waitFor(LONG);

async function createWallet(page: Page, who: string) {
  await page.goto(base);
  await page.getByRole("button", { name: "Create a new wallet" }).click();
  const words = await page.locator(".seed-word .w").allTextContents();
  assert.equal(words.length, 12);
  await shot(page, `${who}-phrase`);
  await page.getByRole("button", { name: "I wrote it down" }).click();
  const labels = await page.locator(".field > span").allTextContents();
  for (const label of labels) await page.getByLabel(label, { exact: true }).fill(words[Number(label.split(" ")[1]) - 1]!);
  await shot(page, `${who}-confirm`);
  await page.getByRole("button", { name: "Enter the game" }).click();
  await text(page, "No heroes yet");
}

const balance = async (page: Page) => Number((await page.locator(".pill .bal").textContent())!.replace(/\D/g, ""));
async function balanceIs(page: Page, ok: (n: number) => boolean) {
  for (const end = Date.now() + 30_000; !ok(await balance(page));) {
    if (Date.now() > end) throw new Error(`balance stuck at ${await balance(page)}`);
    await page.waitForTimeout(500);
  }
}

async function verify(page: Page, who: string) {
  await page.getByRole("button", { name: "Verify" }).click();
  const verdict = page.getByTestId("verdict");
  await verdict.waitFor(LONG);
  assert.match((await verdict.textContent())!, /^Verified/, `${who}'s proof`);
  await shot(page, `${who}-proof`);
}

async function waitFor<T>(description: string, check: () => Promise<T | undefined>): Promise<T> {
  for (const end = Date.now() + LONG.timeout; Date.now() < end;) {
    const result = await check();
    if (result !== undefined) return result;
    await sleep(500);
  }
  throw new Error(`Timed out waiting for ${description}`);
}

async function restore(name: string, origin: string, phrase: string) {
  const ctx = await browser.newContext({ viewport: WIDE, reducedMotion: "no-preference" });
  const page = await ctx.newPage();
  watches.push(watch(page, name, origin));
  await page.goto(origin);
  await page.getByText("Restore a wallet", { exact: true }).click();
  await page.getByLabel("Recovery phrase").fill(phrase);
  await page.getByRole("button", { name: "Restore" }).click();
  return { ctx, page };
}

async function serverAct() {
  const { dir, manifest: servedManifest } = await genesis("server-world");
  const servedWorld = await openWorld(servedManifest, deps);
  coordinator = await startCoordinator(dir);
  proxied = await startVite(coordinator.url);
  const origin = proxied.base;
  const readiness = async () => {
    const response = await fetch(new URL("/api/ready", origin));
    return response.ok && (await response.json()).ready === true ? true : undefined;
  };
  await waitFor("proxied server readiness", readiness);

  const funded = async (name: string) => {
    const phrase = newPhrase();
    const { ctx, page } = await restore(name, origin, phrase);
    await text(page, "No heroes yet");
    await page.goto(`${origin}#/wallet`);
    const owner = decodeDestination(servedWorld, (await page.getByTestId("hero-code").textContent())!).key;
    await page.getByLabel("Note").fill(mintNote(12_000));
    await page.getByRole("button", { name: "Redeem" }).click();
    await text(page, "Note redeemed");
    await balanceIs(page, (n) => n === 12_000);
    await page.goto(`${origin}#/summon`);
    return { phrase, ctx, page, owned: () => heroesOf(servedWorld, owner) };
  };
  const pay = async (page: Page) => {
    const [registration] = await Promise.all([
      page.waitForResponse((r) => r.url() === new URL("/api/offers", origin).href && r.request().method() === "POST", LONG),
      page.getByRole("button", { name: "Pay 10,330 sat" }).click(),
    ]);
    assert.equal(registration.status(), 200);
  };
  const blockLatest = async (ctx: BrowserContext) => {
    let blocked = 0;
    await ctx.route("**/public/latest", (r) => {
      blocked++;
      return r.fulfill({ contentType: "application/json", body: JSON.stringify({ round: 1, signature: "00".repeat(64) }) });
    });
    return () => blocked;
  };
  const eggLine = /Your egg waits for drand round \d+/;
  const racing = await funded("server-race");
  await pay(racing.page);
  await text(racing.page, eggLine);
  await text(racing.page, "Hatched.");
  const [first, ...extras] = await racing.owned();
  assert.ok(first?.state.mode === Mode.IDLE && extras.length === 0, "one hatched hero with both workers running");
  assert.equal(await readiness(), true);
  log(`Page and server both running: hero ${first.serial} hatched, server ready`);

  const acknowledgment = "This world's server will finish the summon. You can close this page; your egg will be here when you come back.";
  const staying = await funded("server-blocked");
  const blocked = await blockLatest(staying.ctx);
  await pay(staying.page);
  await staying.page.getByText(acknowledgment, { exact: true }).waitFor(LONG);
  await shot(staying.page, "server-offer-acknowledged", acknowledgment);
  await text(staying.page, eggLine);
  await text(staying.page, "Hatched.");
  const [second] = await staying.owned();
  assert.ok(second?.state.mode === Mode.IDLE && blocked() > 0, "a later offer hatches with the page's beacon latest blocked");
  log(`Page's beacon latest blocked: acknowledgment visible at both widths, second egg arrived and hero ${second.serial} hatched`);

  const leaving = await funded("server-leaving");
  await blockLatest(leaving.ctx);
  await pay(leaving.page);
  await leaving.page.getByText(acknowledgment, { exact: true }).waitFor(LONG);
  await leaving.page.getByText("Paying…", { exact: true }).waitFor({ state: "detached", ...LONG });
  // Unloaded first, as a closed tab is, so its websockets end with a close frame rather than a dropped connection.
  await leaving.page.goto("data:text/html,");
  await leaving.ctx.close();
  log("Third payment acknowledged with the page's beacon latest blocked, browser context closed");
  const away = await waitFor("hero hatched with the player away", async () => (await leaving.owned()).find((h) => h.state.mode === Mode.IDLE));
  const { page: returned } = await restore("server-returned", origin, leaving.phrase);
  await returned.getByTestId("roster").getByRole("img", { name: `Hero #${away.serial & 0xffffffffn}`, exact: true }).waitFor(LONG);
  log(`Hero ${away.serial} hatched while the player was away and appeared in the restored roster`);
  facts.coordination = { world: servedManifest.genesis, race: first.serial, blocked: second.serial, returned: away.serial };
}

let failed = false;
try {
  await pageChecks();
  const { page: a } = await context("A");
  await a.goto(base);
  await a.getByRole("heading", { name: "Breed heroes. Challenge players.", exact: true }).waitFor(LONG);
  await shot(a, "welcome");
  await createWallet(a, "A");
  await shot(a, "A-roster-empty");

  await a.goto(`${base}#/wallet`);
  await a.getByLabel("Note").fill(mintNote(30_000));
  await a.getByRole("button", { name: "Redeem" }).click();
  await text(a, "Note redeemed");
  await balanceIs(a, (n) => n === 30_000);
  await shot(a, "A-wallet");

  await a.goto(`${base}#/summon`);
  assert.equal(await a.getByTestId("total").textContent(), "10,330 sat");
  await shot(a, "A-summon-price");
  await a.getByRole("button", { name: "Pay 10,330 sat" }).click();
  await text(a, /Your egg waits for drand round \d+/);
  await shot(a, "A-egg");
  await a.reload();
  await text(a, /Your egg waits for drand round \d+/);
  log("reloaded while the egg waits");
  await shot(a, "A-egg-after-reload");
  await text(a, "Hatched.");
  await a.waitForTimeout(2_000);
  await shot(a, "A-reveal");

  await a.getByRole("button", { name: "Open this hero" }).click();
  await shot(a, "A-hero");
  await a.getByRole("link", { name: "Record", exact: true }).click();
  await text(a, "Sixteen loci");
  await a.getByText("Birth proof", { exact: true }).click();
  await verify(a, "A");
  const [mineA] = await heroesOf(world, decodeDestination(world, await (async () => {
    await a.goto(`${base}#/wallet`);
    return (await a.getByTestId("hero-code").textContent())!;
  })()).key);
  assert.ok(mineA, "A's hero on the ledger");
  facts.heroA = { serial: mineA.serial, genome: hex.encode(mineA.sheet.genome as Uint8Array), round: mineA.state.modeRound };

  const { page: b, seen: seenB } = await context("B");
  await createWallet(b, "B");
  await b.goto(`${base}#/wallet`);
  await b.getByRole("button", { name: "Copy hero code" }).click();
  const codeB = await b.evaluate(() => navigator.clipboard.readText());
  assert.equal(codeB, await b.getByTestId("hero-code").textContent());
  await shot(b, "B-wallet");
  const destB = decodeDestination(world, codeB);

  await a.goto(`${base}#/hero/${mineA.serial}?panel=manage`);
  const codeBox = a.getByLabel("Receiver's hero code");
  await codeBox.fill(codeB.slice(0, -1) + (codeB.endsWith("q") ? "p" : "q"));
  await a.getByRole("button", { name: "Check code" }).click();
  await text(a, "This is not a hero code");
  const forged = encodeDestination({ ...destB, card: schnorr.sign(new Uint8Array(32), schnorr.utils.randomSecretKey()) });
  await codeBox.fill(forged);
  await a.getByRole("button", { name: "Check code" }).click();
  await text(a, "not signed by the key it names");
  await shot(a, "A-give-refused");
  await codeBox.fill(codeB);
  await a.getByRole("button", { name: "Check code" }).click();
  await text(a, "This code is for key");
  await shot(a, "A-give-confirm");
  await a.getByRole("button", { name: /^Give hero/ }).click();
  await text(a, "No heroes yet");
  await shot(a, "A-roster-after-give");

  await b.goto(`${base}#/`);
  await b.getByTestId("roster").waitFor(LONG);
  await shot(b, "B-roster");
  await b.goto(`${base}#/hero/${mineA.serial}?panel=record`);
  await b.getByText("Birth proof", { exact: true }).click();
  await text(b, `Birth round`);
  assert.equal(await b.locator(".proof .kv b").first().textContent(), String(mineA.state.modeRound));
  await verify(b, "B");

  const [mineB, ...more] = await heroesOf(world, destB.key);
  assert.ok(mineB && more.length === 0, "B holds exactly one hero");
  assert.equal(hex.encode(mineB.sheet.ownerKey as Uint8Array), hex.encode(destB.key));
  assert.equal(hex.encode(mineB.sheet.ownerProgram as Uint8Array), hex.encode(destB.program));
  assert.equal(mineB.serial, mineA.serial);
  assert.equal(hex.encode(mineB.sheet.genome as Uint8Array), hex.encode(mineA.sheet.genome as Uint8Array));
  assert.equal(mineB.state.modeRound, mineA.state.modeRound);
  assert.deepEqual(await heroesOf(world, mineA.sheet.ownerKey as Uint8Array), []);
  facts.heroB = { owner: hex.encode(destB.key), txid: mineB.coin.txid, expiresAt: mineB.coin.expiresAt };

  const heroListing = listing("assetIds");
  const renewRefused = "Could not get this hero ready (HTTP 500). Trying again.";
  await fault(seenB, [/http 500 POST .*\/v1\/batch\/registerIntent$/, loadFailed(500)], async () => {
    await b.context().route(heroListing, rewrite((h) => { h.expiresAt = String(Math.floor(Date.now() / 1000) + 600); }));
    await b.context().route("**/v1/batch/registerIntent", (r) => r.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ message: BAIT }) }));
    await b.goto(`${base}#/`);
    await text(b, renewRefused);
    await shot(b, "B-renewal-refused");
    await b.goto(`${base}#/hero/${mineA.serial}?panel=manage`);
    await text(b, renewRefused);
    await offPage(b);
    await shot(b, "B-hero-renewal-refused");
    await b.context().unroute(heroListing);
    await b.context().unroute("**/v1/batch/registerIntent");
    await b.getByText(renewRefused).waitFor({ state: "detached", ...LONG });
  });
  await fault(seenB, [/http 503 GET .*\/v1\/indexer\/vtxos\?assetIds=/, /console\.warning coin listing: GET .* -> 503:/, loadFailed(503)], async () => {
    await b.context().route(heroListing, (r) => r.fulfill({ status: 503, body: BAIT }));
    const said = "Could not refresh (HTTP 503). Showing what we last saw.";
    for (const [path, name] of [["/wallet", "B-wallet-refresh-failed"], ["/summon", "B-summon-refresh-failed"]] as const) {
      await b.goto(`${base}#${path}`);
      await text(b, said);
      await offPage(b);
      await shot(b, name);
    }
    await b.context().unroute(heroListing);
    await b.getByText(said).waitFor({ state: "detached", ...LONG });
  });

  // A relay that serves no verifiable latest round leaves the lane's clock unknown, so the summon can never be submitted.
  await a.context().route("**/public/latest", (r) => r.fulfill({ contentType: "application/json", body: JSON.stringify({ round: 1, signature: "00".repeat(64) }) }));
  const before = await balance(a);
  await a.goto(`${base}#/summon`);
  await a.getByRole("button", { name: "Pay 10,330 sat" }).click();
  await text(a, "could not be used for a summon");
  await balanceIs(a, (n) => n === before - 10_330);
  await shot(a, "A-offer-stuck");
  const offerListing = listing("scripts", hex.encode(world.offer(mineA.sheet.ownerKey as Uint8Array, mineA.sheet.ownerProgram as Uint8Array).pkScript));
  await a.context().route(offerListing, rewrite((c) => { c.expiresAt = String(Math.floor(Date.now() / 1000) + 3_600); }));
  await text(a, "too close to expiring");
  await shot(a, "A-offer-near-expiry");
  await a.context().unroute(offerListing);
  await text(a, "could not be used for a summon");
  await a.getByRole("button", { name: "Take my sats back" }).click();
  await a.getByText("could not be used for a summon").waitFor({ state: "detached", ...LONG });
  await balanceIs(a, (n) => n === before);
  await a.context().unroute("**/public/latest");
  await shot(a, "A-offer-returned");

  // A's page is told its summon was completed when it was not; a visitor's page completes it before auditing.
  const ctrl = { assetId: world.assets.heroCtrl };
  const ctrlCoin = await laneCoin(world, manifest.lanes[0]!.id);
  let faked = false, refused: string | undefined;
  await a.context().route("**/v1/tx/finalize", async (r) => {
    const t0 = Date.now();
    try {
      const { arkTxid, finalCheckpointTxs } = r.request().postDataJSON() as { arkTxid: string; finalCheckpointTxs?: string[] };
      const listed = async () => (await pending(manifest.operator, ctrl)).some((p) => p.arkTxid === arkTxid);
      const spent = (finalCheckpointTxs ?? []).map((c) => Transaction.fromPSBT(base64.decode(c)).getInput(0));
      const byCheckpoint = spent.some((i) => hex.encode(i.txid!) === ctrlCoin.txid && i.index === ctrlCoin.vout);
      if (!byCheckpoint && !(await listed())) {
        log(`held summon: finalize ${arkTxid} is not the lane's, sent to the operator`);
        return await r.continue();
      }
      // The operator lists an accepted transaction as pending some time after accepting it.
      while (!(await listed())) {
        if (Date.now() - t0 > 20_000) throw new Error(`the lane's transaction ${arkTxid} was not listed as pending within 20 s`);
        await sleep(500);
      }
      await r.fulfill({ contentType: "application/json", body: "{}" });
      faked = true;
      log(`held summon: finalize ${arkTxid} faked, the lane's by ${byCheckpoint ? "checkpoint" : "listing"}, listed as pending after ${Date.now() - t0} ms`);
    } catch (e) {
      refused = `held summon: finalize refused, not sent to the operator: ${e instanceof Error ? e.message : String(e)}`;
      log(refused);
      await r.abort().catch(() => undefined);
    }
  });
  await a.goto(`${base}#/summon`);
  await a.getByRole("button", { name: "Pay 10,330 sat" }).click();
  for (const end = Date.now() + 60_000; !faked;) {
    assert.equal(refused, undefined, refused);
    assert.ok(Date.now() < end, "the summon was never accepted");
    await a.waitForTimeout(500);
  }
  // The lane's control unit sits in the coin that submitted transaction spends, so the audit passes with that lane busy.
  assert.deepEqual(await audit(world), new Set());
  assert.deepEqual((await liveCheck(world, [], true)).busy, new Set([manifest.lanes[0]!.id]));
  const { page: v } = await context("visitor");
  await v.goto(base);
  await v.getByRole("heading", { name: "Breed heroes. Challenge players.", exact: true }).waitFor(LONG);
  assert.deepEqual(await pending(manifest.operator, ctrl), []);
  await audit(world);
  await a.context().unroute("**/v1/tx/finalize");
  await text(a, /Your egg waits for drand round \d+/);
  await shot(a, "A-egg-completed-by-visitor");

  const altered = { ...manifest, lanes: manifest.lanes.map((l) => ({ ...l, script: hex.encode(Uint8Array.of(0x51, 0x20, ...schnorr.getPublicKey(schnorr.utils.randomSecretKey()))) })) };
  const { page: c } = await context("altered", altered);
  await c.goto(base);
  await text(c, "The operator does not run this world.");
  await text(c, "recomputed script");
  assert.equal(await c.getByRole("button", { name: /Pay|Create a new wallet/ }).count(), 0);
  await shot(c, "refused-altered-lane");

  const lane = manifest.lanes[0]!;
  const other = await planManifest(deps, manifest.operator, manifest.genesis, schnorr.getPublicKey(schnorr.utils.randomSecretKey()),
    [{ seqSupply: lane.seqSupply, gen0: lane.seqSupply, treasury: hex.decode(lane.treasury), price: lane.price }], 43_200, manifest.wilds);
  const { page: d } = await context("audit", other);
  await d.goto(base);
  await text(d, "This world failed its audit.");
  await text(d, /audit failed: 2 every genesis HERO_CTRL output sits at GenesisVault/);
  assert.equal(await d.getByRole("button", { name: /Pay|Create a new wallet/ }).count(), 0);
  await shot(d, "refused-audit");
  // The browser already holds a wallet: its sats stay reachable in a world that failed its audit, with no screen of the game.
  await d.evaluate((p) => localStorage.setItem("heroes.phrase", p), newPhrase());
  await d.reload();
  await d.getByTestId("balance").waitFor(LONG);
  await text(d, "This world failed its audit.");
  assert.equal(await d.locator('nav[aria-label="Main"]').count(), 0);
  await shot(d, "refused-audit-wallet");

  await unlistedThenUnhatched();
  await serverAct();

  const problems = watches.flatMap((w) => w.problems);
  facts.problems = problems;
  facts.origins = watches.map((w) => [...w.origins]);
  assert.deepEqual(problems, [], "console errors, failed requests or unexpected origins");
  log(`PASS: walkthrough, ${shots.length} screenshots in ${evidence}`);
} catch (e) {
  failed = true;
  log(`FAIL: ${e instanceof Error ? e.stack : String(e)}`);
  for (const ctx of browser.contexts()) for (const p of ctx.pages()) await p.screenshot({ path: join(evidence, `failure-${watches.length}-${Math.random().toString(36).slice(2, 6)}.png`), fullPage: true }).catch(() => undefined);
} finally {
  facts.shots = shots;
  writeFileSync(join(evidence, "walkthrough.json"), JSON.stringify(facts, (_k, v: unknown) => (typeof v === "bigint" ? v.toString() : v), 2));
  await browser.close();
  await Promise.all([server.close(), proxied?.server.close(), coordinator?.stop()]);
}
process.exit(failed ? 1 : 0);
