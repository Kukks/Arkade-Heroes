// Shared helpers for the acts in acts/: one world per act, the page on Vite, and players each in a browser of their own.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright-core";
import { MnemonicIdentity, RestArkProvider, RestIndexerProvider } from "@arkade-os/sdk";
import { Mode } from "@arkade/packet-state";
import { heroBySerial } from "../../src/world/heroes.ts";
import { heroesOf } from "../../src/world/ledger.ts";
import { parseManifest, serializeManifest, type Manifest } from "../../src/world/manifest.ts";
import type { Signer } from "../../src/world/tx.ts";
import { openWorld, type World } from "../../src/world/world.ts";
import { newPhrase } from "../../src/web/wallet.ts";
import { evidence, genesis, log, mintNote, startCoordinator, startVite, watch, type Watch } from "./lib.ts";

export const WIDE = { width: 1280, height: 900 };
export const NARROW = 390;
export const LONG = { timeout: 120_000 };
export const SHORT = { timeout: 30_000 };

/** One slice's story in the browser; a file in acts/ exports it as default, and `export const server = true` when it needs the world's server. */
export type Act = (kit: Kit) => Promise<void>;
export type PrepareWorld = (dir: string, manifest: Manifest) => Promise<void>;

export interface Player {
  readonly name: string;
  readonly base: string;
  readonly phrase: string;
  readonly ctx: BrowserContext;
  readonly page: Page;
  readonly seen: Watch;
  readonly key: Uint8Array;
  /** Signs with this player's wallet key from Node, for state the page has no screen for yet. */
  readonly sign: Signer;
}

export const text = (page: Page, s: string | RegExp) => page.getByText(s).first().waitFor(LONG);
export const label = (serial: bigint) => `#${serial & 0xffffffffn}`;
export const balance = async (page: Page) => Number((await page.locator(".pill .bal").textContent())!.replace(/\D/g, ""));

export async function waitFor<T>(what: string, check: () => Promise<T | undefined>, timeout = LONG.timeout): Promise<T> {
  for (const end = Date.now() + timeout; Date.now() < end; await sleep(500)) {
    const result = await check();
    if (result !== undefined) return result;
  }
  throw new Error(`timed out waiting for ${what}`);
}

export class Kit {
  readonly shots: string[] = [];
  private readonly watches: Watch[] = [];

  private constructor(
    readonly name: string,
    readonly world: World,
    readonly base: string,
    private readonly browser: Browser,
    private readonly stops: readonly (() => Promise<void>)[],
    private readonly served: boolean,
  ) {}

  /** A new world and the page on Vite; with `server`, the world's server runs and the page reaches it through Vite. */
  static async open(name: string, o: { server: boolean; prepare?: PrepareWorld }): Promise<Kit> {
    const { dir, manifest: initial } = await genesis(name);
    await o.prepare?.(dir, initial);
    const bytes = o.prepare && readFileSync(join(dir, "manifest.json"));
    const manifest = bytes ? parseManifest(JSON.parse(bytes.toString("utf8"))) : initial;
    const pin = bytes && createHash("sha256").update(bytes).digest("hex");
    const world = await openWorld(manifest, { operator: new RestArkProvider(manifest.operator), indexer: new RestIndexerProvider(manifest.operator) });
    const stops: (() => Promise<void>)[] = [];
    try {
      const server = o.server ? await startCoordinator(dir) : undefined;
      if (server) stops.push(server.stop);
      const vite = await startVite(server?.url, pin);
      stops.unshift(() => vite.server.close());
      if (pin) assert.equal(vite.server.config.env.VITE_WORLD, pin);
      if (server) {
        await waitFor("the world's server", async () => {
          const res = await fetch(new URL("/api/ready", vite.base));
          return res.ok && ((await res.json()) as { ready?: boolean }).ready === true ? true : undefined;
        });
      }
      const browser = await chromium.launch({ channel: "chrome" });
      stops.unshift(() => browser.close());
      return new Kit(name, world, vite.base, browser, stops, o.server);
    } catch (e) {
      for (const stop of stops) await stop().catch(() => undefined);
      throw e;
    }
  }

  async player(name: string, base = this.base): Promise<Player> {
    const ctx = await this.browser.newContext({ viewport: WIDE, reducedMotion: "no-preference" });
    await ctx.grantPermissions(["clipboard-read", "clipboard-write"], { origin: new URL(base).origin });
    if (!this.served) {
      const body = serializeManifest(this.world.manifest);
      await ctx.route("**/world.json", (r) => r.fulfill({ contentType: "application/json", body }));
    }
    const page = await ctx.newPage();
    const seen = watch(page, `${this.name}/${name}`, base);
    this.watches.push(seen);
    const phrase = newPhrase();
    await page.goto(base);
    await page.getByText("Restore a wallet", { exact: true }).click();
    await page.getByLabel("Recovery phrase").fill(phrase);
    await page.getByRole("button", { name: "Restore", exact: true }).click();
    await page.locator('nav[aria-label="Main"]').waitFor(LONG);
    const id = MnemonicIdentity.fromMnemonic(phrase, { isMainnet: false });
    return { name, base, phrase, ctx, page, seen, key: await id.xOnlyPublicKey(), sign: (m) => id.signMessage(m, "schnorr") };
  }

  async fund(p: Player, sats: number) {
    await p.page.goto(`${p.base}#/wallet`);
    await p.page.locator(".pill .bal").filter({ hasText: /\d/ }).waitFor(LONG);
    const before = await balance(p.page);
    await p.page.getByLabel("Note").fill(mintNote(sats));
    await p.page.getByRole("button", { name: "Redeem" }).click();
    await text(p.page, "Note redeemed");
    await waitFor(`${p.name}'s balance of ${before + sats}`, async () => ((await balance(p.page)) === before + sats ? true : undefined), SHORT.timeout);
  }

  /** Pays for a summon on the summon page and returns the egg's serial once the ledger holds the egg. */
  async summon(p: Player): Promise<bigint> {
    const before = new Set((await heroesOf(this.world, p.key)).map((h) => h.serial));
    await p.page.goto(`${p.base}#/summon`);
    const pay = p.page.getByRole("button", { name: /^Pay / });
    const again = p.page.getByRole("button", { name: "Summon another hero" });
    await pay.or(again).waitFor(LONG);
    if (await again.isVisible()) await again.click();
    await pay.click();
    await text(p.page, /Your egg waits for drand round \d+/);
    const egg = (await heroesOf(this.world, p.key)).find((h) => !before.has(h.serial));
    assert.ok(egg, `${p.name}'s egg is on the ledger`);
    return egg.serial;
  }

  /** Waits until the ledger holds `serial` hatched, by the owner's page or the world's server. */
  async hatched(serial: bigint) {
    await waitFor(`hero ${serial} to hatch`, async () => ((await heroBySerial(this.world, serial))?.state.mode === Mode.IDLE ? true : undefined));
  }

  /** Saves the page at 1280 and 390 px (`full` for the whole page) and fails when it scrolls sideways at either. */
  async shot(page: Page, name: string, full = true) {
    for (const width of [WIDE.width, NARROW]) {
      await page.setViewportSize({ width, height: WIDE.height });
      await page.evaluate(() => scrollTo(0, 0));
      await page.waitForTimeout(150);
      const file = join(evidence, `${this.name}-${String(this.shots.length + 1).padStart(2, "0")}-${name}-${width}.png`);
      await page.screenshot({ path: file, fullPage: full });
      this.shots.push(file);
      const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      assert.ok(over <= 0, `${name} scrolls sideways by ${over}px at ${width}px`);
    }
    await page.setViewportSize(WIDE);
  }

  /** Runs `fn` and accepts exactly the page problems that `expected` explains. */
  async fault(seen: Watch, expected: readonly RegExp[], fn: () => Promise<void>) {
    const from = seen.problems.length;
    await fn();
    const caused = seen.problems.splice(from);
    assert.deepEqual(caused.filter((p) => !expected.some((re) => re.test(p))), [], "problems the fault does not explain");
    log(`fault: ${caused.length} expected problem(s)`);
  }

  get problems(): string[] {
    return this.watches.flatMap((w) => w.problems);
  }

  async failureShots() {
    let n = 0;
    for (const ctx of this.browser.contexts()) {
      for (const p of ctx.pages()) await p.screenshot({ path: join(evidence, `${this.name}-failure-${++n}.png`), fullPage: true }).catch(() => undefined);
    }
  }

  async close() {
    for (const stop of this.stops) await stop().catch((e: unknown) => log(`${this.name}: on close: ${e instanceof Error ? e.message : String(e)}`));
  }
}
