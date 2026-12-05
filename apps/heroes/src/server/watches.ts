import type { DatabaseSync } from "node:sqlite";

export type WatchSnapshot = ReadonlyMap<string, number>;

export function watchRows(db: DatabaseSync, table: "offers" | "bids" | "items" | "item_finishes") {
  // The registration timestamp distinguishes a row registered again while a read was in flight.
  const all = db.prepare(`SELECT script, registered_at FROM ${table}`);
  const drop = db.prepare(`DELETE FROM ${table} WHERE (script, registered_at) IN (SELECT key, value FROM json_each(?)) RETURNING script`);
  let missed = new Map<string, number>();

  function snapshot(scripts?: Iterable<string>): WatchSnapshot {
    const requested = scripts === undefined ? undefined : new Set(scripts);
    return new Map(all.all().filter((r) => !requested || requested.has(String(r.script)))
      .map((r) => [String(r.script), Number(r.registered_at)]));
  }

  function sweep(present: ReadonlySet<string>, read: WatchSnapshot): ReadonlySet<string> {
    const next = new Map<string, number>();
    const gone = new Map<string, number>();
    for (const [script, registeredAt] of read) {
      if (present.has(script)) continue;
      const target = missed.get(script) === registeredAt ? gone : next;
      target.set(script, registeredAt);
    }
    const removed = gone.size ? drop.all(JSON.stringify(Object.fromEntries(gone))) : [];
    missed = next;
    return new Set(removed.map((r) => String(r.script)));
  }

  return { snapshot, sweep };
}
