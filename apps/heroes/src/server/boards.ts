import type { DatabaseSync } from "node:sqlite";
import type { Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { Hero } from "../world/ledger.ts";
import { checkListing, decodeListing, listingRefusal } from "../world/listings.ts";
import { checkOrder, decodeOrder, orderRefusal } from "../world/orders.ts";
import { checkStud, decodeStud, studRefusal } from "../world/stud.ts";
import type { World } from "../world/world.ts";

// ponytail: 10 000 rows a board, like the offer watches; each row is one live hero's, so only a world that large fills it.
const MAX_ROWS = 10_000;
export const MAX_BODY = 1_024;
const SQLITE_BUSY = 5;

/** A refused post: its status and a fixed text that never quotes the post. */
export interface Refusal {
  readonly status: 400 | 503;
  readonly error: string;
}

export type HeroOf = (serial: bigint) => Hero | undefined;

interface Kind<T extends { readonly serial: bigint }> {
  readonly table: string;
  decode(text: string): T;
  check(item: T, hero: Hero, now: bigint): void;
  refusal(item: T, hero: Hero, now: bigint): string | undefined;
}

/** One item per hero, a new post replacing the old: every check that refuses junk at post time runs again at prune time, its signature aside. */
function board<T extends { readonly serial: bigint }>(db: DatabaseSync, k: Kind<T>) {
  db.exec(`CREATE TABLE IF NOT EXISTS ${k.table} (serial TEXT PRIMARY KEY, text TEXT NOT NULL)`);
  const put = db.prepare(`INSERT INTO ${k.table} (serial, text)
    SELECT ?1, ?2 WHERE (SELECT count(*) FROM ${k.table}) < ${MAX_ROWS} OR EXISTS (SELECT 1 FROM ${k.table} WHERE serial = ?1)
    ON CONFLICT(serial) DO UPDATE SET text = excluded.text`);
  const all = db.prepare(`SELECT serial, text FROM ${k.table} ORDER BY rowid`);
  const drop = db.prepare(`DELETE FROM ${k.table} WHERE serial IN (SELECT value FROM json_each(?))`);
  // The indexer can list neither a spent hero coin nor the coin it moved to for a moment: an item whose hero one prune lacks stays for that prune.
  let lacked = new Set<string>();
  return {
    post(text: string, heroOf: HeroOf, now: bigint): Refusal | undefined {
      let serial: bigint;
      try {
        const item = k.decode(text);
        const hero = heroOf(item.serial);
        if (!hero) return { status: 400, error: "no live hero has this serial" };
        k.check(item, hero, now);
        serial = item.serial;
      } catch (e) {
        // Every message here is a literal of the decode or the checks; none quotes the post.
        return { status: 400, error: e instanceof Error ? e.message : "refused" };
      }
      try {
        return put.run(String(serial), text).changes ? undefined : { status: 503, error: `the ${k.table} board is full` };
      } catch (e) {
        if ((Number((e as { errcode?: unknown }).errcode) & 0xff) === SQLITE_BUSY) return { status: 503, error: "the board database is busy" };
        throw e;
      }
    },
    list: (): string[] => all.all().map((r) => String(r.text)),
    prune(heroes: ReadonlyMap<bigint, Hero>, now: bigint): void {
      const lacks = new Set<string>();
      const keep = (serial: string, text: string) => {
        try {
          const item = k.decode(text);
          const hero = heroes.get(item.serial);
          if (hero) return k.refusal(item, hero, now) === undefined;
          lacks.add(serial);
          return !lacked.has(serial);
        } catch {
          return false;
        }
      };
      const gone = all.all().filter((r) => !keep(String(r.serial), String(r.text))).map((r) => String(r.serial));
      lacked = lacks;
      if (gone.length) drop.run(JSON.stringify(gone));
    },
  };
}

export function openBoards(db: DatabaseSync, world: World) {
  const orders = board(db, {
    table: "orders", decode: decodeOrder,
    check: (o, h, now) => void checkOrder(world, o, h, now, "post"), refusal: (o, h, now) => orderRefusal(world, o, h, now),
  });
  const studs = board(db, { table: "studs", decode: decodeStud, check: (s, h, now) => checkStud(world, s, h, now), refusal: studRefusal });
  const listings = board(db, { table: "listings", decode: decodeListing, check: (l, h, now) => checkListing(world, l, h, now), refusal: listingRefusal });
  return {
    postOrder: orders.post, orders: orders.list, postStud: studs.post, studs: studs.list, postListing: listings.post, listings: listings.list,
    /** Drops every item its hero in `heroes` no longer honours, or whose hero both `heroes` and the last prune's lack. */
    prune(heroes: ReadonlyMap<bigint, Hero>, now: bigint): void {
      orders.prune(heroes, now);
      studs.prune(heroes, now);
      listings.prune(heroes, now);
    },
  };
}

export type Boards = ReturnType<typeof openBoards>;

export function boardRoutes(app: Hono, boards: Boards, heroOf: HeroOf): void {
  const limit = bodyLimit({ maxSize: MAX_BODY, onError: (c) => c.json({ error: `body: over ${MAX_BODY} bytes` }, 400) });
  const post = (field: string, add: Boards["postOrder"]) => async (c: Context) => {
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: "body: not JSON" }, 400);
    }
    const text = typeof body === "object" && body !== null && !Array.isArray(body) && Object.keys(body).length === 1 && Object.hasOwn(body, field)
      ? (body as Record<string, unknown>)[field] : undefined;
    if (typeof text !== "string") return c.json({ error: `body: an object whose one field, ${field}, is a string` }, 400);
    const refused = add(text, heroOf, BigInt(Math.floor(Date.now() / 1000)));
    return refused ? c.json({ error: refused.error }, refused.status) : c.json({ ok: true });
  };
  app.post("/api/orders", limit, post("order", boards.postOrder));
  app.get("/api/orders", (c) => c.json({ orders: boards.orders() }));
  app.post("/api/studs", limit, post("stud", boards.postStud));
  app.get("/api/studs", (c) => c.json({ studs: boards.studs() }));
  app.post("/api/listings", limit, post("listing", boards.postListing));
  app.get("/api/listings", (c) => c.json({ listings: boards.listings() }));
}
