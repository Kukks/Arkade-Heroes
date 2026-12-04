import { Hono, type Context } from "hono";
import { cors } from "hono/cors";
import { hex } from "@scure/base";
import { Sheet, State, encode } from "@arkade/packet-state";
import { offerFunding } from "../world/actions.ts";
import { decodeDestination } from "../world/card.ts";
import { CARRIER } from "../world/kernel.ts";
import { coinsAt, type Hero } from "../world/ledger.ts";
import { serializeManifest } from "../world/manifest.ts";
import type { World } from "../world/world.ts";
import { boardRoutes, type Boards } from "./boards.ts";
import type { Graves } from "./graves.ts";
import type { Offers } from "./offers.ts";

export interface View {
  blockers(): string[];
  heroes(): ReadonlyMap<bigint, Hero>;
  stale(): boolean;
  warnings?(): string[];
}

const DECIMAL = /^(0|[1-9][0-9]*)$/;
const KEY = /^[0-9a-f]{64}$/;

export const heroJson = (h: Hero) => ({
  serial: h.serial.toString(), txid: h.coin.txid, vout: String(h.coin.vout), value: String(h.coin.value),
  expiresAt: String(h.coin.expiresAt), slot: String(h.slot),
  sheet: hex.encode(encode(Sheet, h.sheet)), state: hex.encode(encode(State, h.state)),
});

const bad = (c: Context, error: string) => c.json({ error }, 400);
const ownerOf = (h: Hero) => (h.sheet.ownerKey instanceof Uint8Array ? hex.encode(h.sheet.ownerKey) : "");

export function api(world: World, offers: Offers, view: View, boards?: Boards, graves?: Graves): Hono {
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

  app.get("/api/heroes", (c) => {
    const q = c.req.queries();
    const unknown = Object.keys(q).find((k) => k !== "owner");
    if (unknown) return bad(c, `unknown query parameter ${unknown}`);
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
    return h ? c.json(heroJson(h)) : c.json({ error: `no hero ${s}` }, 404);
  });

  app.post("/api/offers", async (c) => {
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return bad(c, "body: not JSON");
    }
    if (typeof body !== "object" || body === null || Array.isArray(body)) return bad(c, "body: not an object");
    const o: Record<string, unknown> = Object.fromEntries(Object.entries(body));
    const unknown = Object.keys(o).find((k) => k !== "destination" && k !== "lane");
    if (unknown) return bad(c, `unknown field ${unknown}`);
    if (typeof o.destination !== "string") return bad(c, "destination: not a string");
    if (typeof o.lane !== "string" || !DECIMAL.test(o.lane)) return bad(c, "lane: not a decimal integer string");
    const lane = BigInt(o.lane);
    if (!world.manifest.lanes.some((l) => l.id === lane)) return bad(c, `lane: no lane ${lane} in this world`);
    let dest;
    try {
      dest = decodeDestination(world, o.destination);
    } catch (e) {
      return bad(c, `destination: ${e instanceof Error ? e.message : String(e)}`);
    }
    const f = offerFunding(world, dest, lane);
    const script = hex.encode(world.offer(dest.key, dest.program).pkScript);
    const prices = new Set(world.manifest.lanes.map((l) => Number(l.price + CARRIER)));
    let paid: boolean;
    try {
      paid = (await coinsAt(world.manifest.operator, [script], true)).some((x) => x.script === script && !x.isSpent && prices.has(x.value));
    } catch {
      return c.json({ error: "the operator's coin listing did not answer; try again" }, 503);
    }
    if (!paid) return c.json({ error: "no unspent coin of a lane's price plus the carrier at this destination's offer address; pay it, then register" }, 402);
    const refused = offers.add({
      script, key: hex.encode(dest.key), program: hex.encode(dest.program), card: hex.encode(dest.card), lane,
    });
    if (refused) return c.json({ error: refused }, 503);
    return c.json({ address: f.address, amount: f.amount.toString() });
  });

  if (boards) boardRoutes(app, boards, (serial) => view.heroes().get(serial));
  if (graves) app.get("/api/graves", (c) => c.json({ graves: graves.list().map(String) }));

  return app;
}
