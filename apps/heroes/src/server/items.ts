import type { DatabaseSync } from "node:sqlite";
import { decodeItemTerms, itemNearFloor, itemTermsJson, type ItemTerms } from "../world/items.ts";
import type { Coin } from "../world/ledger.ts";
import { watchRows, type WatchSnapshot } from "./watches.ts";

// ponytail: 10 000 watches, a new item offer refused beyond them; limit registrations per client if they are used to fill it.
const MAX_ROWS = 10_000;
const SQLITE_BUSY = 5;

type Held = Pick<Coin, "txid" | "vout" | "value" | "expiresAt">;
type Stored = { txid: string; vout: number; value: number; expiresAt: number | null };

const stored = (coins: readonly Held[]): Stored[] => coins.map(({ txid, vout, value, expiresAt }) => ({ txid, vout, value, expiresAt: expiresAt ?? null }));

export function openItems(db: DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS items (
    script TEXT PRIMARY KEY, terms TEXT NOT NULL, coins TEXT NOT NULL, registered_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS item_finishes (script TEXT PRIMARY KEY, registered_at INTEGER NOT NULL);
    CREATE TRIGGER IF NOT EXISTS keep_item_finish AFTER DELETE ON items
    BEGIN
      INSERT INTO item_finishes (script, registered_at) VALUES (old.script, old.registered_at)
      ON CONFLICT(script) DO UPDATE SET registered_at = max(item_finishes.registered_at + 1, excluded.registered_at);
    END;`);
  const insert = db.prepare(`INSERT INTO items (script, terms, coins, registered_at)
    SELECT ?1, ?2, ?3, ?4 WHERE (SELECT count(*) FROM items) < ${MAX_ROWS} OR EXISTS (SELECT 1 FROM items WHERE script = ?1)
    ON CONFLICT(script) DO UPDATE SET coins = excluded.coins, registered_at = max(items.registered_at + 1, excluded.registered_at)`);
  const seen = db.prepare(`UPDATE items SET coins = value -> '$[1]' FROM json_each(?)
    WHERE script = key AND registered_at = value ->> '$[0]' AND coins <> value -> '$[1]'`);
  const rows = db.prepare("SELECT script, terms, coins FROM items ORDER BY rowid");
  const scripts = db.prepare("SELECT script FROM items");
  const watch = watchRows(db, "items");
  const finishes = watchRows(db, "item_finishes");
  const registeredScripts = () => scripts.all().map((r) => String(r.script));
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
    snapshot: watch.snapshot,
    sweep(listed: ReadonlyMap<string, readonly Held[]> | undefined, read?: WatchSnapshot): void {
      if (!listed) return;
      const watched = read ?? watch.snapshot();
      const updates = Object.fromEntries([...watched].map(([script, registeredAt]) => [script, [registeredAt, stored(listed.get(script) ?? [])]]));
      seen.run(JSON.stringify(updates));
      const present = new Set([...listed].filter(([, coins]) => coins.length).map(([script]) => script));
      watch.sweep(present, watched);
    },
    all: (): { script: string; terms: ItemTerms }[] => read().map(({ script, terms }) => ({ script, terms })),
    scripts: registeredScripts,
    pendingRead() {
      const finishing = finishes.snapshot();
      return {
        scripts: [...new Set([...registeredScripts(), ...finishing.keys()])],
        checked: (present: ReadonlySet<string>) => { finishes.sweep(present, finishing); },
      };
    },
    /** One entry per coin a page may fill now. */
    open: (nowSeconds: number) => read().flatMap(({ script, terms, coins }) => coins
      .filter((c) => !itemNearFloor({ expiresAt: c.expiresAt ?? undefined }, terms, nowSeconds))
      .map((c) => ({ terms: itemTermsJson(terms), script, txid: c.txid, vout: String(c.vout), value: String(c.value), expiresAt: String(c.expiresAt) }))),
  };
}

export type Items = ReturnType<typeof openItems>;
