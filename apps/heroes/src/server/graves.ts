import type { DatabaseSync } from "node:sqlite";

/** Serials one complete scan found live and a later one did not, newest first; a page reads from the ledger what became of each. */
export function openGraves(db: DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS live (serial TEXT PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS graves (serial TEXT PRIMARY KEY, noted_at INTEGER NOT NULL)`);
  const known = db.prepare("SELECT serial FROM live");
  const bury = db.prepare("INSERT OR REPLACE INTO graves (serial, noted_at) SELECT value, ?1 FROM json_each(?2)");
  const forget = db.prepare("DELETE FROM live WHERE serial IN (SELECT value FROM json_each(?))");
  const greet = db.prepare("INSERT OR IGNORE INTO live (serial) SELECT value FROM json_each(?)");
  const revive = db.prepare("DELETE FROM graves WHERE serial IN (SELECT value FROM json_each(?))");
  const listed = db.prepare("SELECT serial FROM graves ORDER BY noted_at DESC, rowid DESC");
  return {
    /** `live` is every serial one complete scan found. A grave whose serial is found again is dropped: the scan that missed it was wrong. */
    note(live: ReadonlySet<bigint>): void {
      const before = new Set(known.all().map((r) => String(r.serial)));
      const now = new Set([...live].map(String));
      const gone = [...before].filter((s) => !now.has(s));
      const born = [...now].filter((s) => !before.has(s));
      if (!gone.length && !born.length) return;
      db.exec("BEGIN IMMEDIATE");
      try {
        bury.run(Date.now(), JSON.stringify(gone));
        forget.run(JSON.stringify(gone));
        greet.run(JSON.stringify(born));
        revive.run(JSON.stringify(born));
        db.exec("COMMIT");
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
    },
    list: (): bigint[] => listed.all().map((r) => BigInt(String(r.serial))),
  };
}

export type Graves = ReturnType<typeof openGraves>;
