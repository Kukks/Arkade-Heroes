import { readFileSync, realpathSync, statSync } from "node:fs";
import { isIP, type AddressInfo } from "node:net";
import { isAbsolute, join, relative } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";
import { hex } from "@scure/base";
import { RestArkProvider, RestIndexerProvider } from "@arkade-os/sdk";
import { EVMNET, fetchRound, timeOfRound } from "@arkade/beacon";
import { Grace, every } from "@arkade/keeper";
import { Mode } from "@arkade/packet-state";
import type { OperatorAction } from "../operator.ts";
import { buy, dueForRenewal, hatch, laneNearFloor, nextRound, offerNearFloor, summon } from "../world/actions.ts";
import { UNCHECKED, auditFixed, isStray, liveCheck, runningCheck, type Live } from "../world/audit.ts";
import { holds } from "../world/items.ts";
import { CARRIER } from "../world/kernel.ts";
import { coinsAt, heroCoins, laneCoin, readHero, type Coin, type Hero } from "../world/ledger.ts";
import { decodeListing, listingRefusal } from "../world/listings.ts";
import { parseManifest, type Manifest } from "../world/manifest.ts";
import { finishPending } from "../world/pending.ts";
import { coinLists, look, needs, nextStep, withBeacon, withPartner, type Need, type Seen, type Step } from "../world/sessions.ts";
import { build, renewInBatch, spend, submit } from "../world/tx.ts";
import { derivedModules, openWorld } from "../world/world.ts";
import { api } from "./api.ts";
import { openBoards } from "./boards.ts";
import { openForgeFinishes } from "./forge-finishes.ts";
import { openGraves } from "./graves.ts";
import { openItems } from "./items.ts";
import { contentRoutes, operatorRoutes } from "./operator-api.ts";
import { operatorLanes } from "./operator-lanes.ts";
import { openOperatorStore } from "./operator-store.ts";
import { openBids, openOffers } from "./offers.ts";
import { RENEWED_SKIP, dueRenewals, openOwn, publisherSigner, renewal, type Due } from "./renewals.ts";

export interface Config {
  readonly manifest: string;
  readonly db: string;
  readonly port: number;
  readonly tickMs: number;
  readonly web?: string | undefined;
  /** The publisher's secret key in hex; without it the world's coins are not renewed. */
  readonly publisherKey?: string | undefined;
  readonly adminHost?: string | undefined;
  readonly adminPort?: number | undefined;
  readonly adminWeb?: string | undefined;
  readonly adminToken?: string | undefined;
}

const NOT_RENEWED = "no publisher key: the world's lane, stock and pool coins are not being renewed";
const NO_SUMMONS = "summoning unavailable: all lanes are swept or closed";
const RENEW_RETRY_MS = 60_000;
const AUDIT_RETRY_MS = 3_000;
const RELAY_LOG_MS = 10 * 60_000;
// ponytail: five seconds gives the page a poll, and a slower page can still submit against the same inputs.
const PAGE_GRACE_MS = 5_000;
const SUMMON_RETRY_MS = 30_000;
// ponytail: a minute covers the operator's clock running behind this server's; read the creating transaction's packets if it can run further.
const VIEW_SKEW = 60;
const enc = (_k: string, v: unknown) => (typeof v === "bigint" ? v.toString() : v instanceof Uint8Array ? hex.encode(v) : v);
const log = (o: Record<string, unknown>) => console.log(JSON.stringify({ t: new Date().toISOString(), ...o }, enc));
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));
const outpoint = (c: Pick<Coin, "txid" | "vout">) => `${c.txid}:${c.vout}`;

const listening = (server: ReturnType<typeof serve>) =>
  new Promise<void>((resolve, reject) => server.once("listening", resolve).once("error", reject));
const closing = (server: ReturnType<typeof serve>) =>
  new Promise<void>((resolve) => server.close(() => resolve()));

export async function start(config: Config): Promise<{ url: string; adminUrl?: string; stop: () => Promise<void> }> {
  const adminHost = config.adminHost ?? "0.0.0.0";
  if (config.adminPort !== undefined && !isIP(adminHost)) throw new Error("HEROES_ADMIN_HOST must be an IP address.");
  if (config.adminToken !== undefined && config.adminToken.length < 32) throw new Error("HEROES_ADMIN_TOKEN must be at least 32 characters.");
  const web = config.web ? realpathSync.native(config.web) : undefined;
  const adminWeb = config.adminWeb ? realpathSync.native(config.adminWeb) : undefined;
  if (web && adminWeb) {
    const fromPublic = relative(web, adminWeb).split(/[\\/]/)[0];
    if (!isAbsolute(relative(web, adminWeb)) && fromPublic !== "..") {
      throw new Error("The operator build must be outside the public web root.");
    }
  }
  let manifestText: string;
  try {
    manifestText = readFileSync(config.manifest, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") {
      throw new Error("World manifest is missing. For Mutinynet, create the world and include deploy/mutinynet/manifest.json. Set HEROES_MANIFEST to the manifest for other worlds.");
    }
    throw e;
  }
  const manifest = parseManifest(JSON.parse(manifestText));
  let app: ReturnType<typeof api> | undefined;
  const server = serve({
    fetch: (request, env) => app?.fetch(request, env) ?? Response.json({ ready: false, blockers: ["world opening"] }, { status: 503 }),
    port: config.port,
  });
  await listening(server);
  const close = () => closing(server);
  const opened = await open(config, web, manifest, manifestText).catch(async (error: unknown) => {
    await close();
    throw error;
  });
  let admin: ReturnType<typeof serve> | undefined;
  let adminBind: string | undefined;
  let adminUrl: string | undefined;
  if (config.adminPort !== undefined) {
    const privateApp = new Hono();
    let port = config.adminPort;
    operatorRoutes(privateApp, opened.operator, opened.overview, () => port, config.adminToken);
    if (adminWeb) webRoutes(privateApp, adminWeb, "operator.html");
    try {
      admin = serve({ fetch: privateApp.fetch, hostname: adminHost, port });
      await listening(admin);
      const { address, family, port: boundPort } = admin.address() as AddressInfo;
      port = boundPort;
      adminBind = family === "IPv6" ? `[${address}]:${port}` : `${address}:${port}`;
      const localAddress = address === "0.0.0.0" ? "127.0.0.1" : address;
      const localHost = family === "IPv6" ? `[${address === "::" ? "::1" : address}]` : localAddress;
      adminUrl = `http://${localHost}:${port}`;
    } catch (error) {
      await opened.stop(close);
      throw error;
    }
  }
  app = opened.app;
  const base = `http://localhost:${(server.address() as AddressInfo).port}`;
  log({ step: "listening", url: base, adminBind, adminUrl, world: manifest.genesis });
  return {
    url: base,
    ...(adminUrl === undefined ? {} : { adminUrl }),
    stop: () => opened.stop(async () => { await Promise.all([close(), admin && closing(admin)]); }),
  };
}

function webRoutes(app: Hono, web: string, entry = "index.html") {
  const pathOf = (path: string) => path === "/" ? `/${entry}` : path;
  const files = serveStatic({ root: web, rewriteRequestPath: pathOf });
  const dotSegment = /(?:^|[/\\])\./;
  app.get("*", async (c, next) => {
    const path = pathOf(c.req.path);
    if (dotSegment.test(path) || /[%\\:]/.test(path)) return c.notFound();
    // Keep the built directory fixed while serving, since Hono opens the file after this check.
    try {
      const target = join(web, path);
      const file = statSync(target).isDirectory() ? join(target, "index.html") : target;
      const rel = relative(web, realpathSync.native(file));
      if (isAbsolute(rel) || dotSegment.test(rel) || !statSync(file).isFile()) return c.notFound();
    } catch {
      return c.notFound();
    }
    return await files(c, next) ?? c.res;
  });
}

async function open(config: Config, web: string | undefined, manifest: Manifest, manifestText: string) {
  const sign = config.publisherKey === undefined ? undefined : publisherSigner(config.publisherKey, manifest.publisher);
  const renewRetry = new Grace(0, RENEW_RETRY_MS);
  const renewedAt = new Map<string, number>();
  // Outpoints a session step or a renewal is spending: the keep and renew phases each pass over the other's.
  const held = new Set<string>();
  // Pool coins the sessions the keep phase last read still need, kept from renewal by expiry so a step's continuation stays kept;
  // a pool coin created since the hero view that phase read waits a tick, as its session's need is not known yet.
  // ponytail: a tick that could not read every session keeps every pool coin instead; carry each session's need by its heroes' serials if that holds too many back.
  let needed: Need[] = [], viewAt = 0, neededAt = 0, unreadSession = true, keptPools = false;
  let renewals: Promise<void> | undefined, stopping = false;
  const url = manifest.operator;
  const offerValues = new Set(manifest.lanes.map((lane) => Number(lane.price + CARRIER)));
  const world = await openWorld(manifest, { operator: new RestArkProvider(url), indexer: new RestIndexerProvider(url) });
  const modules = derivedModules(world).filter((entry) => entry.status !== "closed");
  const controlScripts = [...manifest.lanes.map((l) => l.script), ...(manifest.gear ? [manifest.gear.script] : [])];
  const stockScripts = modules.filter((m) => m.kind === "wilds").map((m) => m.script);
  const poolScripts = modules.filter((m) => m.kind !== "wilds").map((m) => m.script);
  const pools = new Set(poolScripts);
  const offers = openOffers(config.db);
  const db = new DatabaseSync(config.db, { timeout: 5_000 });
  const operator = openOperatorStore(db, hex.encode(world.worldId), new Set(manifest.lanes.map((lane) => String(lane.id))));
  const forgeFinishes = openForgeFinishes(db, world);
  let finishingForges: Promise<void> | undefined;
  const boards = openBoards(db, world);
  const graves = openGraves(db);
  const items = openItems(db);
  const own = openOwn(db, world);
  const bids = openBids(db);
  const grace = new Grace();
  const offerGrace = new Grace(PAGE_GRACE_MS, SUMMON_RETRY_MS);
  const deferredSummonLanes = new Map<string, number>();
  const bidGrace = new Grace(PAGE_GRACE_MS);

  let audited = false, auditError = "not run yet", nextAudit = 0, complete = false, completeAt = 0, ready = false;
  let live: Live = UNCHECKED, strays = 0, laneCheckedAt: number | null = null;
  let initialGen0: ReadonlyMap<bigint, bigint> | undefined;
  function record(action: OperatorAction, receipt: string) {
    try { operator.record(action, receipt); }
    catch { log({ step: "operator metrics", action, warning: "could not record" }); }
  }
  const warnings = () => [
    ...(sign ? [] : [NOT_RENEWED]),
    ...(manifest.lanes.every((lane) => live.closed.has(lane.id) || live.swept.has(lane.id)) ? [NO_SUMMONS] : []),
  ];
  const nextCheck = runningCheck(world);
  let byOutpoint = new Map<string, Hero>();
  let bySerial = new Map<bigint, Hero>();
  const relayLogged = new Map<bigint, number>();

  const stale = () => !complete || Date.now() - completeAt >= 3 * config.tickMs;
  const blockers = () => [
    ...(audited ? [] : [`audit: ${auditError}`]),
    ...(stale() ? [complete ? "hero view stale" : "hero view incomplete"] : []),
  ];

  // ponytail: rebuilt from the ledger at every start, one read per hero; persist it when a world is large.
  async function scan() {
    const started = Date.now() / 1000;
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
    if (complete) [completeAt, viewAt] = [Date.now(), started];
  }

  // ponytail: never pruned, one entry per offer or lane coin ever skipped; prune to live coins if it grows.
  const skipped = new Set<string>();
  const skip = (c: Coin, line: Record<string, unknown>) => {
    if (!skipped.has(outpoint(c))) log({ step: "summon", ...line, expiresAt: c.expiresAt ?? null });
    skipped.add(outpoint(c));
  };

  async function summonOffers() {
    const startedAt = Date.now();
    const now = Math.floor(startedAt / 1000);
    for (const [at, until] of deferredSummonLanes) if (until <= startedAt) deferredSummonLanes.delete(at);
    const registered = offers.all();
    if (!registered.length) return;
    const byScript = new Map(registered.map((r) => [r.script, r]));
    const watched = offers.snapshot(byScript.keys());
    const coins = (await coinsAt(url, [...watched.keys()], true))
      .filter((c) => watched.has(c.script) && !c.isSpent && offerValues.has(c.value));
    offers.sweep(coins.map((c) => c.script), watched);
    const due = new Set(offerGrace.due(coins.map(outpoint)));
    const payments = coins.filter((offer) => {
      if (!due.has(outpoint(offer))) return false;
      if (!offerNearFloor(offer, now)) return true;
      skip(offer, { offer: outpoint(offer), skipped: "offer too near expiry" });
      return false;
    });
    if (!payments.length) return;
    let preferred: string | null = null, concurrency = 1;
    try {
      const settings = operator.getSettings();
      preferred = settings.preferredLane;
      concurrency = settings.summonConcurrency;
    }
    catch { log({ step: "operator settings", warning: "using manifest lane order" }); }
    const first = manifest.lanes.find((lane) => String(lane.id) === preferred);
    const lanes = new Set(first ? [first, ...manifest.lanes.filter((lane) => lane !== first)] : manifest.lanes);
    const claimed = new Set<string>();

    async function summonOn(l: Manifest["lanes"][number], offer: Coin): Promise<boolean> {
      const lane = await laneCoin(world, l.id).catch(() => undefined);
      if (!lane) return false;
      const laneAt = outpoint(lane), offerAt = outpoint(offer);
      if (held.has(laneAt) || deferredSummonLanes.has(laneAt)) return false;
      if (laneNearFloor(lane, Math.floor(Date.now() / 1000))) {
        skip(lane, { lane: l.id, laneCoin: laneAt, skipped: "lane too near expiry" });
        return false;
      }
      held.add(laneAt);
      let submitted = false;
      try {
        const r = byScript.get(offer.script)!;
        const owner = { key: hex.decode(r.key), program: hex.decode(r.program), card: hex.decode(r.card) };
        const s = summon(world, { lane, offer, owner, round: nextRound(Math.floor(Date.now() / 1000)) });
        const request = await build(world, s.legs, s.spec);
        submitted = true;
        const sent = await submit(world, request);
        record("Summons", sent.arkTxid);
        log({ step: "summon", lane: l.id, offer: offerAt, arkTxid: sent.arkTxid });
      } catch (e) {
        log({ step: "summon", lane: l.id, offer: offerAt, refused: msg(e) });
      } finally {
        // A submit or finalize error can leave accepted inputs pending on the operator.
        if (submitted) {
          deferredSummonLanes.set(laneAt, Date.now() + SUMMON_RETRY_MS);
          renewRetry.refused(laneAt);
        }
        offerGrace.refused(offerAt);
        held.delete(laneAt);
      }
      return submitted;
    }

    while (lanes.size) {
      const wave: Promise<void>[] = [];
      for (const lane of lanes) {
        const offer = payments.find((coin) => BigInt(coin.value) === lane.price + CARRIER && !claimed.has(outpoint(coin)));
        if (!offer) continue;
        const at = outpoint(offer);
        claimed.add(at);
        lanes.delete(lane);
        wave.push(summonOn(lane, offer).then((submitted) => { if (!submitted) claimed.delete(at); }));
        if (wave.length === concurrency) break;
      }
      if (!wave.length) break;
      for (const result of await Promise.allSettled(wave)) {
        if (result.status === "rejected") log({ step: "summon", error: msg(result.reason) });
      }
    }
  }

  async function itemOffers() {
    const rows = items.all();
    if (!rows.length) return;
    const termsByScript = new Map(rows.map((r) => [r.script, r.terms]));
    const watched = items.snapshot(termsByScript.keys());
    const coins = await coinsAt(url, [...watched.keys()], true);
    const listed = new Map<string, Coin[]>();
    for (const c of coins) {
      const terms = termsByScript.get(c.script);
      if (!terms || c.isSpent || !holds(c, terms)) continue;
      const at = listed.get(c.script);
      if (at) at.push(c);
      else listed.set(c.script, [c]);
    }
    items.sweep(listed, watched);
  }

  /** Sells each listed hero to the first registered bid that covers its price, one sale a hero a tick. */
  async function matchBids() {
    const registered = bids.all();
    if (!registered.length) return;
    const maxByScript = new Map(registered.map((r) => [r.script, r.maxPrice]));
    const watched = bids.snapshot(maxByScript.keys());
    const coins = (await coinsAt(url, [...watched.keys()], true)).filter((c) => watched.has(c.script) && !c.isSpent);
    const paid = coins.filter((c) => BigInt(c.value) >= maxByScript.get(c.script)! + CARRIER);
    const dropped = bids.sweep(paid.map((c) => c.script), watched);
    const due = new Set(bidGrace.due(coins.map(outpoint)));
    const now = Math.floor(Date.now() / 1000);
    const listed = new Map(boards.listings().map((text) => decodeListing(text)).map((l) => [l.serial, l]));
    const sold = new Set<bigint>();
    for (const r of registered) {
      if (dropped.has(r.script)) continue;
      const listing = listed.get(r.serial), hero = bySerial.get(r.serial);
      if (!listing || !hero || sold.has(r.serial) || listing.price > r.maxPrice || listingRefusal(listing, hero, BigInt(now))) continue;
      for (const coin of coins.filter((c) => c.script === r.script && BigInt(c.value) >= listing.price + CARRIER && due.has(outpoint(c)))) {
        const line = { step: "buy", serial: r.serial, bid: outpoint(coin) };
        if (BigInt(now) >= r.notAfter) {
          skip(coin, { ...line, skipped: "bid expired" });
          continue;
        }
        if (dueForRenewal(world, coin, now)) {
          skip(coin, { ...line, skipped: "bid within the hero's renewal window" });
          continue;
        }
        if (r.key === hex.encode(hero.sheet.ownerKey as Uint8Array)) {
          skip(coin, { ...line, skipped: "the bid is the owner's own" });
          continue;
        }
        if (dueForRenewal(world, hero.coin, now)) {
          skip(hero.coin, { ...line, skipped: "the hero is due for renewal" });
          break;
        }
        try {
          const buyer = { key: hex.decode(r.key), program: hex.decode(r.program), card: hex.decode(r.card) };
          const s = buy(world, hero, listing, { coin, terms: { serial: r.serial, maxPrice: r.maxPrice, notAfter: r.notAfter, buyer } }, now);
          const { arkTxid } = await spend(world, s.legs, s.spec);
          record("Market settlements", arkTxid);
          log({ ...line, arkTxid });
          sold.add(r.serial);
          break;
        } catch (e) {
          bidGrace.refused(outpoint(coin));
          log({ ...line, refused: msg(e) });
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
        record("Hatches", sent.arkTxid);
        log({ step: "hatch", serial: h.serial, round, arkTxid: sent.arkTxid });
      } catch (e) {
        log({ step: "hatch", serial: h.serial, round, refused: msg(e) });
      }
    }
  }

  // Keyed by the step and its heroes' coins, so the grace runs from when this server first finds the step possible.
  const keepGrace = new Grace(PAGE_GRACE_MS);

  async function keepSessions() {
    const now = Date.now() / 1000;
    const coins = coinLists(world, held);
    const found: { key: string; seen: Seen; step: Step }[] = [];
    const done = new Set<bigint>();
    const need: Need[] = [];
    // A hero coin this tick's scan could not read is absent from the view, so a session of its own is never evaluated here.
    let missed = !complete;
    for (const h of bySerial.values()) {
      if (h.state.mode !== Mode.SESSION || done.has(h.serial)) continue;
      try {
        const heroes = await withPartner(world, h, (s) => bySerial.get(s));
        for (const x of heroes) done.add(x.serial);
        const seen = await look(world, heroes, now, coins);
        const n = needs(world, seen);
        if (n) need.push(n);
        const step = nextStep(world, seen, now);
        if (step) found.push({ key: [step.fn, ...heroes.map((x) => outpoint(x.coin))].join(" "), seen, step });
      } catch (e) {
        missed = true;
        log({ step: "keep", serial: h.serial, error: msg(e) });
      }
    }
    [needed, neededAt, unreadSession] = [need, viewAt, missed];
    const due = new Set(keepGrace.due(found.map((f) => f.key)));
    for (const { key, seen, step } of found.filter((f) => due.has(f.key))) {
      const serials = seen.heroes.map((x) => x.serial);
      let claimed: string | undefined;
      try {
        const r = await withBeacon(world, seen, step, now);
        const at = r.coin && outpoint(r.coin);
        if (at && held.has(at)) {
          log({ step: "keep", fn: r.fn, serials, skipped: "its coin is being renewed" });
          continue;
        }
        if (at) held.add((claimed = at));
        for (const s of r.spends()) {
          const { arkTxid } = await spend(world, s.legs, s.spec);
          if (r.fn === "hunt") record("Hunts", arkTxid);
          else if (r.fn !== "abort") record("Arena steps", arkTxid);
          log({ step: "keep", fn: r.fn, serials, arkTxid });
        }
      } catch (e) {
        keepGrace.refused(key);
        log({ step: "keep", fn: step.fn, serials, refused: msg(e) });
      } finally {
        if (claimed) held.delete(claimed);
      }
    }
  }

  async function readiness() {
    if (!audited && Date.now() >= nextAudit) {
      try {
        const supply = await auditFixed(world);
        const next = await liveCheck(world, live.seen, true);
        noteEmptyPools(next);
        live = next;
        initialGen0 = supply;
        laneCheckedAt = Date.now();
        audited = true;
        strays = 0;
        log({ step: "audit", passed: true, ...(live.closed.size > 0 && { closed: [...live.closed] }) });
      } catch (e) {
        auditError = msg(e);
        nextAudit = Date.now() + AUDIT_RETRY_MS;
        log({ step: "audit", refused: auditError });
      }
    } else if (audited) await checkLive();
  }

  function noteEmptyPools(next: Live) {
    if (next.emptyModules.size !== live.emptyModules.size || [...next.emptyModules].some((id) => !live.emptyModules.has(id))) {
      log({ step: "module pools", empty: [...next.emptyModules] });
    }
  }

  // A unit the check cannot locate, mid-spend or unread, changes nothing until three checks running cannot; one out of place on two checks since the last passing one fails the audit as at start.
  async function checkLive() {
    const shut = (l: Live) => JSON.stringify([[...l.closed].map(String), [...l.closedForge].sort()]);
    try {
      const next = await nextCheck(live.seen);
      if (shut(next) !== shut(live)) log({ step: "live", closed: [...next.closed], closedForge: [...next.closedForge] });
      noteEmptyPools(next);
      live = next;
      laneCheckedAt = Date.now();
      strays = 0;
    } catch (e) {
      if (!isStray(e)) return;
      log({ step: "live", refused: msg(e) });
      if (++strays < 2) return;
      audited = false;
      auditError = msg(e);
      nextAudit = Date.now() + AUDIT_RETRY_MS;
    }
  }

  async function renewOne(d: Due) {
    const at = outpoint(d.coin);
    const done = (o: Record<string, unknown>) => log({ step: "renew", kind: d.kind, coin: at, ...o });
    const settlingSummon = (deferredSummonLanes.get(at) ?? 0) > Date.now();
    if (held.has(at) || settlingSummon) {
      renewRetry.refused(at);
      done({ skipped: settlingSummon ? "waiting for a summon to settle" : "another action is spending it" });
      return;
    }
    held.add(at);
    await renewInBatch(world, renewal(world, d, sign!).legs).then((b) => {
      if (b.commitmentTxid) {
        renewedAt.set(b.commitmentTxid, Date.now());
        own.renewed(d.coin, b.commitmentTxid, Math.floor(Date.now() / 1000));
        record("Renewals", b.commitmentTxid);
      } else held.delete(at);
      done(b.commitmentTxid ? { commitment: b.commitmentTxid } : { refused: b.error });
    }, (e: unknown) => {
      held.delete(at);
      done({ refused: msg(e) });
    });
    // A renewed coin can stay listed a moment, so it waits out the retry like a refused one.
    renewRetry.refused(at);
  }

  /** Starts a round renewing each due coin in a batch of its own, one after another, and does not wait for it; each settles in a log line by outpoint. */
  async function renewCoins() {
    if (!sign || renewals) return;
    const t = Date.now(), began = performance.now();
    for (const [id, at] of renewedAt) if (t - at >= RENEWED_SKIP * 1000) renewedAt.delete(id);
    const groups = [["controls", controlScripts], ["stock", stockScripts], ["pools", poolScripts]] as const;
    const lists = await Promise.allSettled(groups.map(([, scripts]) => coinsAt(url, scripts, "renewable")));
    const coins = lists.flatMap((list, i) => {
      if (list.status === "fulfilled") return list.value;
      log({ step: "renew", read: groups[i]![0], error: msg(list.reason) });
      return [];
    });
    const full = lists.every((list) => list.status === "fulfilled");
    // Missing reads cannot tell us a renewed input has left the index or invalidate cached pool provenance.
    if (full) for (const at of held) if (!coins.some((c) => outpoint(c) === at)) held.delete(at);
    const read = performance.now();
    const { reads, unread } = full ? await own.learn(coins, Math.floor(t / 1000)) : { reads: 0, unread: 0 };
    const readsMs = Math.round(performance.now() - read);
    // A coin waiting out a refusal is dropped before the cap, so it holds no place in the round.
    const open = new Set(renewRetry.due(coins.map(outpoint)));
    // ponytail: a coin from a batch this keeper made within the hour is skipped, so a world whose windows outlast a coin's life renews hourly, not every batch; the record is lost on restart.
    const unseen = (c: Coin) => pools.has(c.script) && c.createdAt !== undefined && c.createdAt >= neededAt - VIEW_SKEW;
    const kept = (c: Coin) => pools.has(c.script)
      && (unreadSession || needed.some((n) => n.script === c.script && c.expiresAt !== undefined && n.from <= c.expiresAt && c.expiresAt <= n.to));
    if (unreadSession !== keptPools) log({ step: "round", pools: (keptPools = unreadSession) ? "passed over: a session the keep phase could not read" : "renewed as they fall due" });
    const round = dueRenewals(world, coins.filter((c) => open.has(outpoint(c)) && !kept(c) && !unseen(c)), Math.floor(t / 1000), new Set(renewedAt.keys()), own.has);
    if (reads || round.length) log({ step: "round", listed: coins.length, own: coins.filter(own.has).length, unread, reads, readsMs, ms: Math.round(performance.now() - began) });
    // One at a time: five intents from one keeper in one batch timed out its tree signing on the regtest operator.
    if (!round.length) return;
    renewals = (async () => { for (const d of round) if (!stopping) await renewOne(d); })()
      .catch((e: unknown) => log({ step: "renew", error: msg(e) })).finally(() => { renewals = undefined; });
  }

  const phase = (step: string, run: () => Promise<void>) => run().catch((e: unknown) => log({ step, error: msg(e) }));

  async function tick() {
    const lastComplete = completeAt;
    if (manifest.gear && !finishingForges && !stopping) {
      finishingForges = phase("forge finish", async () => {
        for (const f of await forgeFinishes.finish()) {
          if (f.ok) record("Forge finishes", f.arkTxid);
          log({ step: "forge finish", ...f });
        }
      }).finally(() => { finishingForges = undefined; });
    }
    await phase("finish", async () => {
      const { scripts, checked } = items.pendingRead();
      for (const f of await finishPending(world, grace, scripts, checked)) log({ step: "finish", ...f });
    });
    await phase("readiness", readiness);
    await phase("scan", scan);
    if (complete) await phase("boards", async () => { boards.prune(bySerial, BigInt(Math.floor(Date.now() / 1000))); graves.note(new Set(bySerial.keys())); });
    await phase("items", itemOffers);
    const isReady = blockers().length === 0;
    if (isReady !== ready) log({ step: isReady ? "ready" : "not ready", blockers: blockers() });
    ready = isReady;
    if (!audited) return;
    await phase("summon", summonOffers);
    await phase("buy", matchBids);
    await phase("hatch", hatchEggs);
    await phase("keep", keepSessions);
    await phase("renew", renewCoins);
    // A view this tick's scan completed ages from the tick's end, so its own summons and hatches do not make it stale.
    if (completeAt !== lastComplete) completeAt = Date.now();
  }

  const app = api(world, offers, { blockers, heroes: () => bySerial, stale, warnings, live: () => live, manifestText }, boards, graves, items, bids, forgeFinishes);
  contentRoutes(app, operator);
  if (web) webRoutes(app, web);
  const overview = () => {
    const owners = new Set<string>();
    let eggs = 0, activeSessions = 0;
    for (const hero of bySerial.values()) {
      if (hero.sheet.ownerKey instanceof Uint8Array) owners.add(hex.encode(hero.sheet.ownerKey));
      if (hero.state.mode === Mode.EGG) eggs++;
      else if (hero.state.mode === Mode.SESSION) activeSessions++;
    }
    return {
      lastLedgerAt: completeAt || null, stale: stale(), blockers: blockers(), warnings: warnings(),
      census: { heroes: bySerial.size - eggs, players: owners.size, eggs, activeSessions, watchedOffers: offers.all().length },
      lanes: operatorLanes(world, live, initialGen0, Math.floor(Date.now() / 1000)),
      laneCheckedAt, emptyModules: [...live.emptyModules], activity: operator.activity(), settings: operator.getSettings(),
    };
  };
  if (!sign) log({ step: "renew", warning: NOT_RENEWED });
  const stopLoop = every(config.tickMs, tick, (e) => log({ step: "tick", error: msg(e) }));

  return {
    app, operator, overview,
    async stop(close: () => Promise<void>) {
      stopping = true;
      await stopLoop();
      await Promise.all([renewals, finishingForges]);
      await close();
      offers.close();
      db.close();
    },
  };
}
