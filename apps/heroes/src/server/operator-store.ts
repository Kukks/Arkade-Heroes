import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { EMPTY_CONTENT, MAX_SUMMON_CONCURRENCY, OPERATOR_ACTIONS, summonConcurrencyLimit, type DungeonPreset, type OperatorAction, type OperatorActivity, type OperatorSettings, type WorldContent } from "../operator.ts";
import { ELEMENTS, MAX_DEPTH } from "../world/wilds.ts";

const DAY_MS = 24 * 60 * 60 * 1_000;
const RETENTION_MS = 30 * DAY_MS;
const MAX_DUNGEONS = 8;
const MAX_WORLD_LORE = 2_400;
const MAX_DUNGEON_LORE = 400;
const MAX_NAME = 60;
const CONTROLS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

type SettingsResult = { settings: OperatorSettings } | { error: string; status: 400 | 409 };
type SettingsDraft = Omit<OperatorSettings, "summonConcurrency"> & { summonConcurrency: number | undefined };

function fields(value: unknown, keys: readonly string[]): Record<string, unknown> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const actual = Object.keys(value);
  return actual.length === keys.length && keys.every((key) => Object.hasOwn(value, key)) ? value as Record<string, unknown> : undefined;
}

function isInteger(value: unknown, min: number, max: number): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= min && value <= max;
}

function plainText(value: unknown, max: number): string | undefined {
  return typeof value === "string" && value.length <= max && !CONTROLS.test(value) ? value.trim() : undefined;
}

function parseSettings(value: unknown, allowedLanes: ReadonlySet<string>, maxConcurrency: number): SettingsDraft | string {
  const withConcurrency = fields(value, ["revision", "preferredLane", "summonConcurrency", "content"]);
  const draft = withConcurrency ?? fields(value, ["revision", "preferredLane", "content"]);
  if (!draft || !isInteger(draft.revision, 0, Number.MAX_SAFE_INTEGER - 1)) return "Settings must include a valid revision.";
  const { preferredLane } = draft;
  if (preferredLane !== null && (typeof preferredLane !== "string" || !allowedLanes.has(preferredLane))) return "Choose a lane in this world.";
  let summonConcurrency: number | undefined;
  if (withConcurrency) {
    if (!isInteger(withConcurrency.summonConcurrency, 1, maxConcurrency)) return `Choose between 1 and ${maxConcurrency} simultaneous summon lanes.`;
    summonConcurrency = withConcurrency.summonConcurrency;
  }
  const content = fields(draft.content, ["lore", "dungeons"]);
  const lore = plainText(content?.lore, MAX_WORLD_LORE);
  if (lore === undefined) return `World lore must be plain text up to ${MAX_WORLD_LORE} characters.`;
  if (!content || !Array.isArray(content.dungeons) || content.dungeons.length > MAX_DUNGEONS) return `Choose up to ${MAX_DUNGEONS} dungeon presets.`;

  const dungeons: DungeonPreset[] = [];
  const names = new Set<string>();
  for (const value of content.dungeons) {
    const preset = fields(value, ["name", "lore", "element", "depth"]);
    const name = plainText(preset?.name, MAX_NAME);
    if (!name || /[\r\n\t]/.test(name)) return `Dungeon names must be a single line of up to ${MAX_NAME} characters.`;
    const key = name.normalize("NFC").toLowerCase();
    if (names.has(key)) return "Dungeon names must be unique.";
    const description = plainText(preset?.lore, MAX_DUNGEON_LORE);
    if (description === undefined) return `Dungeon lore must be plain text up to ${MAX_DUNGEON_LORE} characters.`;
    if (!preset || !isInteger(preset.element, 0, ELEMENTS - 1) || !isInteger(preset.depth, 0, MAX_DEPTH)) return "Choose a valid dungeon element and depth.";
    names.add(key);
    dungeons.push({ name, lore: description, element: preset.element, depth: preset.depth });
  }
  return { revision: draft.revision, preferredLane, summonConcurrency, content: { lore, dungeons } };
}

export function openOperatorStore(db: DatabaseSync, worldId: string, allowedLanes: ReadonlySet<string>, now = Date.now) {
  // The previous server's positional INSERT relies on the original settings table shape.
  db.exec(`
    CREATE TABLE IF NOT EXISTS operator_settings (
      world TEXT PRIMARY KEY, revision INTEGER NOT NULL, preferred_lane TEXT,
      content TEXT NOT NULL, observing_since INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS operator_summon_concurrency (
      world TEXT PRIMARY KEY, concurrency INTEGER NOT NULL CHECK (concurrency BETWEEN 1 AND ${MAX_SUMMON_CONCURRENCY})
    );
    CREATE TABLE IF NOT EXISTS operator_activity (
      world TEXT NOT NULL, action TEXT NOT NULL, receipt_hash TEXT NOT NULL, observed_at INTEGER NOT NULL,
      PRIMARY KEY (world, action, receipt_hash)
    );
    CREATE INDEX IF NOT EXISTS operator_activity_time ON operator_activity (world, observed_at);
  `);
  const maxConcurrency = summonConcurrencyLimit(allowedLanes.size);
  const at = now();
  db.prepare("INSERT OR IGNORE INTO operator_settings VALUES (?, 0, NULL, ?, ?)").run(worldId, JSON.stringify(EMPTY_CONTENT), at);
  const select = db.prepare(`SELECT revision, preferred_lane, content, observing_since, COALESCE(concurrency, 1) AS summon_concurrency
    FROM operator_settings LEFT JOIN operator_summon_concurrency USING (world) WHERE world = ?`);
  const update = db.prepare(`UPDATE operator_settings SET revision = revision + 1, preferred_lane = ?, content = ?
    WHERE world = ? AND revision = ?`);
  const setConcurrency = db.prepare(`INSERT INTO operator_summon_concurrency (world, concurrency) VALUES (?, ?)
    ON CONFLICT (world) DO UPDATE SET concurrency = excluded.concurrency`);
  const insert = db.prepare("INSERT OR IGNORE INTO operator_activity VALUES (?, ?, ?, ?)");
  const prune = db.prepare("DELETE FROM operator_activity WHERE world = ? AND observed_at < ?");
  const recent = db.prepare(`SELECT action, count(*) AS total FROM operator_activity
    WHERE world = ? AND observed_at BETWEEN ? AND ? GROUP BY action`);
  const settingsRow = () => select.get(worldId)!;
  function getSettings(): OperatorSettings {
    const { revision, preferred_lane, content, summon_concurrency } = settingsRow();
    return {
      revision: Number(revision),
      preferredLane: preferred_lane === null ? null : String(preferred_lane),
      summonConcurrency: Math.min(maxConcurrency, Number(summon_concurrency)),
      content: JSON.parse(String(content)) as WorldContent,
    };
  }
  const coverageStart = Number(settingsRow().observing_since);
  prune.run(worldId, at - RETENTION_MS);
  let nextPrune = at + DAY_MS;

  return {
    getSettings,
    saveSettings(value: unknown): SettingsResult {
      const settings = parseSettings(value, allowedLanes, maxConcurrency);
      if (typeof settings === "string") return { error: settings, status: 400 };
      db.exec("BEGIN IMMEDIATE");
      try {
        const { changes } = update.run(settings.preferredLane, JSON.stringify(settings.content), worldId, settings.revision);
        if (changes && settings.summonConcurrency !== undefined) setConcurrency.run(worldId, settings.summonConcurrency);
        const saved = changes ? getSettings() : undefined;
        db.exec("COMMIT");
        return saved ? { settings: saved } : { error: "Settings changed. Refresh before saving again.", status: 409 };
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
    record(action: OperatorAction, receipt: string): void {
      const time = now();
      if (time >= nextPrune) {
        prune.run(worldId, time - RETENTION_MS);
        nextPrune = time + DAY_MS;
      }
      if (!receipt) return;
      const hash = createHash("sha256").update(receipt).digest("hex");
      insert.run(worldId, action, hash, time);
    },
    activity(): OperatorActivity {
      const time = now();
      const since = Math.max(coverageStart, time - DAY_MS);
      const totals = new Map(recent.all(worldId, since, time).map((row) => [row.action, Number(row.total)]));
      return { since, counts: OPERATOR_ACTIONS.map((action) => ({ action, count: totals.get(action) ?? 0 })) };
    },
  };
}
