import { DatabaseSync } from "node:sqlite";

export interface Registered {
  readonly key: string;
  readonly program: string;
  readonly card: string;
  readonly lane: bigint;
  readonly script: string;
}

// ponytail: 10 000 watches, a new destination refused beyond them; limit registrations per client if they are used to fill it.
const MAX_ROWS = 10_000;
const IDLE_MS = 24 * 3_600_000;
const SQLITE_BUSY = 5;
export const LOCK_WAIT_MS = 5_000;

/** Watched offer scripts, one row each; `registered_at` is the last registration or the last offer scan that saw an unspent coin there. */
export function openOffers(path: string) {
  const db = new DatabaseSync(path, { timeout: LOCK_WAIT_MS });
  db.exec(`CREATE TABLE IF NOT EXISTS offers (
    script TEXT PRIMARY KEY, key TEXT NOT NULL, program TEXT NOT NULL, card TEXT NOT NULL,
    lane TEXT NOT NULL, registered_at INTEGER NOT NULL)`);
  const insert = db.prepare(`INSERT INTO offers (script, key, program, card, lane, registered_at)
    SELECT ?1, ?2, ?3, ?4, ?5, ?6 WHERE (SELECT count(*) FROM offers) < ${MAX_ROWS} OR EXISTS (SELECT 1 FROM offers WHERE script = ?1)
    ON CONFLICT(script) DO UPDATE SET registered_at = excluded.registered_at`);
  const seen = db.prepare("UPDATE offers SET registered_at = ? WHERE script IN (SELECT value FROM json_each(?))");
  const expire = db.prepare("DELETE FROM offers WHERE registered_at <= ?");
  const all = db.prepare("SELECT script, key, program, card FROM offers");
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
    /** Marks `scripts`, each holding an unspent coin now, as seen, then stops watching every script neither registered nor seen for 24 hours. */
    sweep(scripts: readonly string[]): void {
      const now = Date.now();
      seen.run(now, JSON.stringify(scripts));
      expire.run(now - IDLE_MS);
    },
    all: (): Omit<Registered, "lane">[] =>
      all.all().map((r) => ({ script: String(r.script), key: String(r.key), program: String(r.program), card: String(r.card) })),
    close: () => db.close(),
  };
}

export type Offers = ReturnType<typeof openOffers>;
