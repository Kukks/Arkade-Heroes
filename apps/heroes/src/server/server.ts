import { readFileSync, realpathSync, statSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { isAbsolute, join, relative } from "node:path";
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { hex } from "@scure/base";
import { RestArkProvider, RestIndexerProvider } from "@arkade-os/sdk";
import { EVMNET, fetchRound, timeOfRound } from "@arkade/beacon";
import { Grace, every, pending } from "@arkade/keeper";
import { Mode } from "@arkade/packet-state";
import { hatch, nextRound, summon } from "../world/actions.ts";
import { audit } from "../world/audit.ts";
import { CARRIER } from "../world/kernel.ts";
import { coinsAt, heroCoins, laneCoin, readHero, type Coin, type Hero } from "../world/ledger.ts";
import { parseManifest } from "../world/manifest.ts";
import { finishPending } from "../world/pending.ts";
import { spend } from "../world/tx.ts";
import { openWorld } from "../world/world.ts";
import { api } from "./api.ts";
import { openOffers } from "./offers.ts";

export interface Config {
  readonly manifest: string;
  readonly db: string;
  readonly port: number;
  readonly tickMs: number;
  readonly web?: string | undefined;
}

const AUDIT_RETRY_MS = 3_000;
const RELAY_LOG_MS = 10 * 60_000;
// ponytail: five seconds gives the page a poll, and a slower page can still submit against the same inputs.
const PAGE_GRACE_MS = 5_000;
const enc = (_k: string, v: unknown) => (typeof v === "bigint" ? v.toString() : v instanceof Uint8Array ? hex.encode(v) : v);
const log = (o: Record<string, unknown>) => console.log(JSON.stringify({ t: new Date().toISOString(), ...o }, enc));
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));
const outpoint = (c: Pick<Coin, "txid" | "vout">) => `${c.txid}:${c.vout}`;

export async function start(config: Config): Promise<{ url: string; stop: () => Promise<void> }> {
  const web = config.web ? realpathSync.native(config.web) : undefined;
  const manifest = parseManifest(JSON.parse(readFileSync(config.manifest, "utf8")));
  const url = manifest.operator;
  const world = await openWorld(manifest, { operator: new RestArkProvider(url), indexer: new RestIndexerProvider(url) });
  const offers = openOffers(config.db);
  const grace = new Grace();
  const offerGrace = new Grace(PAGE_GRACE_MS);

  let laneSpendsPending = true, audited = false, auditError = "not run yet", nextAudit = 0, complete = false, completeAt = 0, ready = false;
  let byOutpoint = new Map<string, Hero>();
  let bySerial = new Map<bigint, Hero>();
  const relayLogged = new Map<bigint, number>();

  const stale = () => !complete || Date.now() - completeAt >= 3 * config.tickMs;
  const blockers = () => [
    ...(laneSpendsPending ? ["lane spends pending completion"] : []),
    ...(audited ? [] : [`audit: ${auditError}`]),
    ...(stale() ? [complete ? "hero view stale" : "hero view incomplete"] : []),
  ];

  // ponytail: rebuilt from the ledger at every start, one read per hero; persist it when a world is large.
  async function scan() {
    const next = new Map<string, Hero>();
    let unread = 0;
    for (const c of await heroCoins(world)) {
      const known = byOutpoint.get(outpoint(c));
      if (known) next.set(outpoint(c), known);
      else await readHero(world, c).then((h) => next.set(outpoint(c), h), (e) => { unread++; log({ step: "scan", coin: outpoint(c), error: msg(e) }); });
    }
    byOutpoint = next;
    bySerial = new Map([...next.values()].map((h) => [h.serial, h]));
    for (const serial of relayLogged.keys()) if (bySerial.get(serial)?.state.mode !== Mode.EGG) relayLogged.delete(serial);
    complete = unread === 0;
    if (complete) completeAt = Date.now();
  }

  async function summonOffers() {
    const registered = offers.all();
    if (!registered.length) return;
    const byScript = new Map(registered.map((r) => [r.script, r]));
    const coins = (await coinsAt(url, [...byScript.keys()], true)).filter((c) => byScript.has(c.script));
    offers.sweep(coins.map((c) => c.script));
    const due = new Set(offerGrace.due(coins.map(outpoint)));
    // ponytail: a coin's value alone picks its lane, so lanes of one price take coins in manifest order; give each lane its own address if they must not.
    for (const l of manifest.lanes) {
      for (const offer of coins.filter((c) => BigInt(c.value) === l.price + CARRIER && due.has(outpoint(c)))) {
        const r = byScript.get(offer.script)!;
        const lane = await laneCoin(world, l.id).catch(() => undefined);
        if (!lane) break;
        try {
          const owner = { key: hex.decode(r.key), program: hex.decode(r.program), card: hex.decode(r.card) };
          const s = summon(world, { lane, offer, owner, round: nextRound(Math.floor(Date.now() / 1000)) });
          const sent = await spend(world, s.legs, s.spec);
          log({ step: "summon", lane: l.id, offer: outpoint(offer), arkTxid: sent.arkTxid });
          coins.splice(coins.indexOf(offer), 1);
          break;
        } catch (e) {
          log({ step: "summon", lane: l.id, offer: outpoint(offer), refused: msg(e) });
        }
      }
    }
  }

  function unserved(serial: bigint, round: number, e: unknown) {
    if (Date.now() - (relayLogged.get(serial) ?? -Infinity) < RELAY_LOG_MS) return;
    relayLogged.set(serial, Date.now());
    log({ step: "hatch", serial, round, error: msg(e) });
  }

  async function hatchEggs() {
    const now = Date.now() / 1000;
    for (const h of bySerial.values()) {
      if (h.state.mode !== Mode.EGG) continue;
      const round = Number(h.state.modeRound);
      if (now < timeOfRound(round, EVMNET) + 2 + PAGE_GRACE_MS / 1000) continue;
      const sig = await fetchRound(round).then((b) => hex.decode(b.signature), (e: unknown) => void unserved(h.serial, round, e));
      if (!sig) continue;
      try {
        const s = hatch(world, h, sig);
        const sent = await spend(world, s.legs, s.spec);
        log({ step: "hatch", serial: h.serial, round, arkTxid: sent.arkTxid });
      } catch (e) {
        log({ step: "hatch", serial: h.serial, round, refused: msg(e) });
      }
    }
  }

  async function readiness() {
    if (laneSpendsPending) laneSpendsPending = (await pending(url, { assetId: world.assets.heroCtrl })).length > 0;
    if (!laneSpendsPending && !audited && Date.now() >= nextAudit) {
      try {
        await audit(world);
        audited = true;
        log({ step: "audit", passed: true });
      } catch (e) {
        auditError = msg(e);
        nextAudit = Date.now() + AUDIT_RETRY_MS;
        log({ step: "audit", refused: auditError });
      }
    }
  }

  const phase = (step: string, run: () => Promise<void>) => run().catch((e: unknown) => log({ step, error: msg(e) }));

  async function tick() {
    const lastComplete = completeAt;
    await phase("finish", async () => { for (const f of await finishPending(world, grace)) log({ step: "finish", ...f }); });
    await phase("readiness", readiness);
    await phase("scan", scan);
    const isReady = blockers().length === 0;
    if (isReady !== ready) log({ step: isReady ? "ready" : "not ready", blockers: blockers() });
    ready = isReady;
    if (!audited) return;
    await phase("summon", summonOffers);
    await phase("hatch", hatchEggs);
    // A view this tick's scan completed ages from the tick's end, so its own summons and hatches do not make it stale.
    if (completeAt !== lastComplete) completeAt = Date.now();
  }

  const app = api(world, offers, { blockers, heroes: () => bySerial, stale });
  if (web) {
    const files = serveStatic({ root: web });
    const dotSegment = /(?:^|[/\\])\./;
    app.get("*", async (c, next) => {
      const path = c.req.path;
      if (dotSegment.test(path) || /[%\\:]/.test(path)) return c.notFound();
      // ponytail: keep the built directory fixed while serving, since Hono opens the file after this check.
      try {
        const entry = join(web, path);
        const file = statSync(entry).isDirectory() ? join(entry, "index.html") : entry;
        const rel = relative(web, realpathSync.native(file));
        if (isAbsolute(rel) || dotSegment.test(rel) || !statSync(file).isFile()) return c.notFound();
      } catch {
        return c.notFound();
      }
      return await files(c, next) ?? c.res;
    });
  }
  const server = serve({ fetch: app.fetch, port: config.port });
  await new Promise<void>((resolve, reject) => server.once("listening", resolve).once("error", reject));
  const base = `http://localhost:${(server.address() as AddressInfo).port}`;
  log({ step: "listening", url: base, world: manifest.genesis });
  const stopLoop = every(config.tickMs, tick, (e) => log({ step: "tick", error: msg(e) }));

  return {
    url: base,
    async stop() {
      await stopLoop();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      offers.close();
    },
  };
}
