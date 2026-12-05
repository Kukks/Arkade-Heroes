import { DatabaseSync } from "node:sqlite";
import { watchRows, type WatchSnapshot } from "./watches.ts";

export interface RegisteredBid {
  readonly script: string;
  readonly serial: bigint;
  readonly maxPrice: bigint;
  readonly notAfter: bigint;
  readonly key: string;
  readonly program: string;
  readonly card: string;
}

export interface Registered {
  readonly key: string;
  readonly program: string;
  readonly card: string;
  readonly lane: bigint;
  readonly script: string;
}

// ponytail: 10 000 watches, a new destination refused beyond them; limit registrations per client if they are used to fill it.
const MAX_ROWS = 10_000;
const SQLITE_BUSY = 5;
export const LOCK_WAIT_MS = 5_000;

export function openOffers(path: string) {
  const db = new DatabaseSync(path, { timeout: LOCK_WAIT_MS });
  db.exec(`CREATE TABLE IF NOT EXISTS offers (
    script TEXT PRIMARY KEY, key TEXT NOT NULL, program TEXT NOT NULL, card TEXT NOT NULL,
    lane TEXT NOT NULL, registered_at INTEGER NOT NULL)`);
  const insert = db.prepare(`INSERT INTO offers (script, key, program, card, lane, registered_at)
    SELECT ?1, ?2, ?3, ?4, ?5, ?6 WHERE (SELECT count(*) FROM offers) < ${MAX_ROWS} OR EXISTS (SELECT 1 FROM offers WHERE script = ?1)
    ON CONFLICT(script) DO UPDATE SET registered_at = max(offers.registered_at + 1, excluded.registered_at)`);
  const all = db.prepare("SELECT script, key, program, card FROM offers");
  const watch = watchRows(db, "offers");
  return {
    /** Watches `o.script`, or names why not. One statement, so the capacity check and the insert are one transaction. */
    add(o: Registered): string | undefined {
      try {
        return insert.run(o.script, o.key, o.program, o.card, o.lane.toString(), Date.now()).changes ? undefined : "every offer watch is taken";
      } catch (e) {
        if ((Number((e as { errcode?: unknown }).errcode) & 0xff) === SQLITE_BUSY) return "the offer database is busy";
        throw e;
      }
    },
    snapshot: watch.snapshot,
    sweep(scripts: readonly string[] | undefined, read?: WatchSnapshot): void {
      if (scripts) watch.sweep(new Set(scripts), read ?? watch.snapshot());
    },
    all: (): Omit<Registered, "lane">[] =>
      all.all().map((r) => ({ script: String(r.script), key: String(r.key), program: String(r.program), card: String(r.card) })),
    close: () => db.close(),
  };
}

export type Offers = ReturnType<typeof openOffers>;

/** Watched bid scripts, kept as the offer watches are, and listed in the order they were first registered. */
export function openBids(db: DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS bids (
    script TEXT PRIMARY KEY, serial TEXT NOT NULL, max_price TEXT NOT NULL, not_after TEXT NOT NULL,
    key TEXT NOT NULL, program TEXT NOT NULL, card TEXT NOT NULL, registered_at INTEGER NOT NULL)`);
  const insert = db.prepare(`INSERT INTO bids (script, serial, max_price, not_after, key, program, card, registered_at)
    SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8 WHERE (SELECT count(*) FROM bids) < ${MAX_ROWS} OR EXISTS (SELECT 1 FROM bids WHERE script = ?1)
    ON CONFLICT(script) DO UPDATE SET registered_at = max(bids.registered_at + 1, excluded.registered_at)`);
  const all = db.prepare("SELECT script, serial, max_price, not_after, key, program, card FROM bids ORDER BY rowid");
  const watch = watchRows(db, "bids");
  return {
    add(b: RegisteredBid): string | undefined {
      try {
        const row = [b.script, b.serial, b.maxPrice, b.notAfter].map(String);
        return insert.run(...row, b.key, b.program, b.card, Date.now()).changes ? undefined : "every bid watch is taken";
      } catch (e) {
        if ((Number((e as { errcode?: unknown }).errcode) & 0xff) === SQLITE_BUSY) return "the bid database is busy";
        throw e;
      }
    },
    snapshot: watch.snapshot,
    sweep(scripts: readonly string[] | undefined, read?: WatchSnapshot): ReadonlySet<string> {
      return scripts ? watch.sweep(new Set(scripts), read ?? watch.snapshot()) : new Set();
    },
    all: (): RegisteredBid[] => all.all().map((r) => ({
      script: String(r.script), serial: BigInt(String(r.serial)), maxPrice: BigInt(String(r.max_price)), notAfter: BigInt(String(r.not_after)),
      key: String(r.key), program: String(r.program), card: String(r.card),
    })),
  };
}

export type Bids = ReturnType<typeof openBids>;
