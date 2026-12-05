import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { cors } from "hono/cors";
import { hex } from "@scure/base";
import { Sheet, State, encode } from "@arkade/packet-state";
import { offerFunding, offerNearFloor } from "../world/actions.ts";
import { decodeDestination } from "../world/card.ts";
import { kindId } from "../world/forge.ts";
import { ITEM_FIELDS, NO_ASSET, decodeItemTerms, holds, itemLapsed, itemNearFloor, itemOffer } from "../world/items.ts";
import { CARRIER } from "../world/kernel.ts";
import type { Live } from "../world/audit.ts";
import { coinsAt, type Coin, type Hero } from "../world/ledger.ts";
import { serializeManifest } from "../world/manifest.ts";
import type { World } from "../world/world.ts";
import { MAX_BODY, boardRoutes, type Boards } from "./boards.ts";
import type { Graves } from "./graves.ts";
import type { Items } from "./items.ts";
import type { Offers } from "./offers.ts";

export interface View {
  blockers(): string[];
  heroes(): ReadonlyMap<bigint, Hero>;
  stale(): boolean;
  warnings?(): string[];
  /** The latest live check that passed. */
  live?(): Live;
}

const DECIMAL = /^(0|[1-9][0-9]*)$/;
const KEY = /^[0-9a-f]{64}$/;
/** A registration's coin read gives up here, so the page can wait out the server's slowest answer. */
export const OFFER_READ_MS = 10_000;

export const heroJson = (h: Hero) => ({
  serial: h.serial.toString(), txid: h.coin.txid, vout: String(h.coin.vout), value: String(h.coin.value),
  expiresAt: String(h.coin.expiresAt), slot: String(h.slot),
  sheet: hex.encode(encode(Sheet, h.sheet)), state: hex.encode(encode(State, h.state)),
});

const bad = (c: Context, error: string) => c.json({ error }, 400);
const ownerOf = (h: Hero) => (h.sheet.ownerKey instanceof Uint8Array ? hex.encode(h.sheet.ownerKey) : "");

export function api(world: World, offers: Offers, view: View, boards?: Boards, graves?: Graves, items?: Items): Hono {
  const app = new Hono();
  app.use("*", cors({ origin: "*", exposeHeaders: ["X-Heroes-Stale"] }));

  app.get("/api/health", (c) => c.json({ ok: true }));

  app.get("/api/ready", (c) => {
    const blockers = view.blockers();
    const warnings = view.warnings?.() ?? [];
    const w = warnings.length ? { warnings } : {};
    return blockers.length ? c.json({ ready: false, blockers, ...w }, 503) : c.json({ ready: true, ...w });
  });

  app.get("/world.json", (c) => c.body(serializeManifest(world.manifest), 200, { "content-type": "application/json" }));

  app.get("/api/control", (c) => c.json({ coins: view.live?.().seen ?? [] }));

  app.get("/api/heroes", (c) => {
    const q = c.req.queries();
    if (Object.keys(q).some((k) => k !== "owner")) return bad(c, "an unknown query parameter; owner is the only one");
    const owner = q.owner;
    if (!owner) return bad(c, "owner is required");
    if (owner.length !== 1 || !KEY.test(owner[0]!)) return bad(c, "owner: not 32 bytes of lowercase hex");
    if (view.stale()) c.header("X-Heroes-Stale", "1");
    return c.json({ heroes: [...view.heroes().values()].filter((h) => ownerOf(h) === owner[0]).map(heroJson) });
  });

  app.get("/api/heroes/:serial", (c) => {
    const s = c.req.param("serial");
    if (!DECIMAL.test(s)) return bad(c, "serial: not a decimal integer");
    if (view.stale()) c.header("X-Heroes-Stale", "1");
    const h = view.heroes().get(BigInt(s));
    return h ? c.json(heroJson(h)) : c.json({ error: "no live hero has this serial" }, 404);
  });

  app.post("/api/offers", bodyLimit({ maxSize: MAX_BODY, onError: (c) => bad(c, `body: over ${MAX_BODY} bytes`) }), async (c) => {
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return bad(c, "body: not JSON");
    }
    if (typeof body !== "object" || body === null || Array.isArray(body)) return bad(c, "body: not an object");
    const o: Record<string, unknown> = Object.fromEntries(Object.entries(body));
    if (Object.keys(o).some((k) => k !== "destination" && k !== "lane")) return bad(c, "body: an unknown field; a registration has destination and lane only");
    if (typeof o.destination !== "string") return bad(c, "destination: not a string");
    if (typeof o.lane !== "string" || !DECIMAL.test(o.lane)) return bad(c, "lane: not a decimal integer string");
    const lane = BigInt(o.lane);
    if (!world.manifest.lanes.some((l) => l.id === lane)) return bad(c, "lane: no such lane in this world");
    // Not 409, which the page takes as the paid coin being too near expiry.
    if (view.live?.().closed.has(lane)) return c.json({ error: "lane: closed, it summons no more heroes" }, 410);
    let dest;
    try {
      dest = decodeDestination(world, o.destination);
    } catch {
      return bad(c, "destination: not a hero destination with a payout card its key signed");
    }
    const f = offerFunding(world, dest, lane);
    const script = hex.encode(world.offer(dest.key, dest.program).pkScript);
    const prices = new Set(world.manifest.lanes.map((l) => Number(l.price + CARRIER)));
    let paid: Coin[];
    try {
      const late = AbortSignal.timeout(OFFER_READ_MS);
      const coins = await Promise.race([coinsAt(world.manifest.operator, [script], true), new Promise<never>((_, reject) => late.addEventListener("abort", reject))]);
      paid = coins.filter((x) => x.script === script && !x.isSpent && prices.has(x.value));
    } catch {
      return c.json({ error: "the operator's coin listing did not answer; try again" }, 503);
    }
    if (!paid.length) return c.json({ error: "no unspent coin of a lane's price plus the carrier at this destination's offer address; pay it, then register" }, 402);
    if (paid.every((x) => offerNearFloor(x, Math.floor(Date.now() / 1000)))) {
      return c.json({ error: "the coin at this destination's offer address is too near expiry to summon with; take it back, then pay again" }, 409);
    }
    const refused = offers.add({
      script, key: hex.encode(dest.key), program: hex.encode(dest.program), card: hex.encode(dest.card), lane,
    });
    if (refused) return c.json({ error: refused }, 503);
    return c.json({ address: f.address, amount: f.amount.toString() });
  });

  if (items) {
    const { gear, wilds } = world.manifest;
    const listable = new Set([NO_ASSET, wilds.trophy, ...(gear ? gear.kinds.map((_, i) => kindId(gear, i + 1)) : [])]);
    app.post("/api/items", bodyLimit({ maxSize: MAX_BODY, onError: (c) => bad(c, `body: over ${MAX_BODY} bytes`) }), async (c) => {
      let body: unknown;
      try {
        body = await c.req.json();
      } catch {
        return bad(c, "body: not JSON");
      }
      if (typeof body !== "object" || body === null || Array.isArray(body)) return bad(c, "body: not an object");
      const o: Record<string, unknown> = Object.fromEntries(Object.entries(body));
      if (Object.keys(o).some((k) => k !== "address" && !(ITEM_FIELDS as readonly string[]).includes(k))) {
        return bad(c, "body: an unknown field; a registration has the eight terms and address only");
      }
      const terms = decodeItemTerms(o);
      if (typeof terms === "string") return bad(c, terms);
      if (![terms.giveAsset, terms.wantAsset].every((id) => listable.has(id))) return bad(c, "giveAsset and wantAsset: this world's items or TROPHY, or none");
      const offer = itemOffer(world, terms);
      if (o.address !== offer.address) return bad(c, "address: not the item offer these terms make");
      const now = Math.floor(Date.now() / 1000);
      if (itemLapsed(terms, now)) return c.json({ error: "this item offer is a minute or less from its notAfter; take it back, then make another" }, 409);
      const script = hex.encode(offer.pkScript);
      let paid: Coin[];
      try {
        const late = AbortSignal.timeout(OFFER_READ_MS);
        const coins = await Promise.race([coinsAt(world.manifest.operator, [script], true), new Promise<never>((_, reject) => late.addEventListener("abort", reject))]);
        paid = coins.filter((x) => x.script === script && !x.isSpent && holds(x, terms));
      } catch {
        return c.json({ error: "the operator's coin listing did not answer; try again" }, 503);
      }
      if (!paid.length) return c.json({ error: "no unspent coin holding exactly the units these terms give at this item offer's address; pay it, then register" }, 402);
      if (paid.every((x) => itemNearFloor(x, terms, now))) {
        return c.json({ error: "the coin at this item offer's address is too near expiry to fill; take it back, then pay again" }, 409);
      }
      const refused = items.add(script, terms, paid);
      if (refused) return c.json({ error: refused }, 503);
      return c.json({ address: offer.address });
    });
    app.get("/api/items", (c) => c.json({ items: items.open(Math.floor(Date.now() / 1000)) }));
  }

  if (boards) boardRoutes(app, boards, (serial) => view.heroes().get(serial));
  if (graves) app.get("/api/graves", (c) => c.json({ graves: graves.list().map(String) }));

  return app;
}
