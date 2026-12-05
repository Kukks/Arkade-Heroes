import type { DatabaseSync } from "node:sqlite";
import { decodeItemTerms, itemNearFloor, itemTermsJson, type ItemTerms } from "../world/items.ts";
import type { Coin } from "../world/ledger.ts";

// ponytail: 10 000 watches, a new item offer refused beyond them; limit registrations per client if they are used to fill it.
const MAX_ROWS = 10_000;
const IDLE_MS = 24 * 3_600_000;
const SQLITE_BUSY = 5;

type Held = Pick<Coin, "txid" | "vout" | "value" | "expiresAt">;
type Stored = { txid: string; vout: number; value: number; expiresAt: number | null };

const stored = (coins: readonly Held[]): Stored[] => coins.map(({ txid, vout, value, expiresAt }) => ({ txid, vout, value, expiresAt: expiresAt ?? null }));

/** Watched item offer scripts with the unspent coins holding their units that the last read listed; `registered_at` is the last registration or read that listed one. */
export function openItems(db: DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS items (
    script TEXT PRIMARY KEY, terms TEXT NOT NULL, coins TEXT NOT NULL, registered_at INTEGER NOT NULL)`);
  const insert = db.prepare(`INSERT INTO items (script, terms, coins, registered_at)
    SELECT ?1, ?2, ?3, ?4 WHERE (SELECT count(*) FROM items) < ${MAX_ROWS} OR EXISTS (SELECT 1 FROM items WHERE script = ?1)
    ON CONFLICT(script) DO UPDATE SET coins = excluded.coins, registered_at = excluded.registered_at`);
  const seen = db.prepare(`UPDATE items SET coins = coalesce((SELECT value FROM json_each(?1) WHERE key = items.script), '[]'),
    registered_at = CASE WHEN EXISTS (SELECT 1 FROM json_each(?1) WHERE key = items.script) THEN ?2 ELSE registered_at END`);
  const expire = db.prepare("DELETE FROM items WHERE registered_at <= ?");
  const rows = db.prepare("SELECT script, terms, coins FROM items ORDER BY rowid");
  const scripts = db.prepare("SELECT script FROM items");
  const read = () => rows.all().flatMap((r) => {
    const terms = decodeItemTerms(JSON.parse(String(r.terms)));
    return typeof terms === "string" ? [] : [{ script: String(r.script), terms, coins: JSON.parse(String(r.coins)) as Stored[] }];
  });
  return {
    /** Watches `script` with the coins just read there, or names why not. */
    add(script: string, terms: ItemTerms, coins: readonly Held[]): string | undefined {
      try {
        return insert.run(script, JSON.stringify(itemTermsJson(terms)), JSON.stringify(stored(coins)), Date.now()).changes ? undefined : "every item offer watch is taken";
      } catch (e) {
        if ((Number((e as { errcode?: unknown }).errcode) & 0xff) === SQLITE_BUSY) return "the item offer database is busy";
        throw e;
      }
    },
    /** Replaces every row's coins with `listed`'s, then stops watching every script neither registered nor listed holding a coin for 24 hours. */
    sweep(listed: ReadonlyMap<string, readonly Held[]>): void {
      const now = Date.now();
      seen.run(JSON.stringify(Object.fromEntries([...listed].filter(([, c]) => c.length).map(([s, c]) => [s, stored(c)]))), now);
      expire.run(now - IDLE_MS);
    },
    all: (): { script: string; terms: ItemTerms }[] => read().map(({ script, terms }) => ({ script, terms })),
    scripts: (): string[] => scripts.all().map((r) => String(r.script)),
    /** One entry per coin a page may fill now. */
    open: (nowSeconds: number) => read().flatMap(({ script, terms, coins }) => coins
      .filter((c) => !itemNearFloor({ expiresAt: c.expiresAt ?? undefined }, terms, nowSeconds))
      .map((c) => ({ terms: itemTermsJson(terms), script, txid: c.txid, vout: String(c.vout), value: String(c.value), expiresAt: String(c.expiresAt) }))),
  };
}

export type Items = ReturnType<typeof openItems>;
