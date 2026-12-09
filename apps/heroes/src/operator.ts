export interface DungeonPreset {
  readonly name: string;
  readonly lore: string;
  readonly element: number;
  readonly depth: number;
}

export interface WorldContent {
  readonly lore: string;
  readonly dungeons: readonly DungeonPreset[];
}

export interface OperatorSettings {
  readonly revision: number;
  readonly preferredLane: string | null;
  readonly summonConcurrency: number;
  readonly content: WorldContent;
}

export const MAX_SUMMON_CONCURRENCY = 8;
export const summonConcurrencyLimit = (laneCount: number): number =>
  Math.min(MAX_SUMMON_CONCURRENCY, Math.max(1, laneCount));

export const EMPTY_CONTENT: WorldContent = { lore: "", dungeons: [] };

export interface OperatorLane {
  readonly id: string;
  readonly version: 1 | 2;
  readonly status: "unverified" | "open" | "pending" | "swept" | "closed";
  readonly outpoint: string | null;
  readonly expiresAt: number | null;
  readonly remainingSeq: string | null;
  readonly remainingGen0: string | null;
  readonly summonPrice: string;
  readonly breedPrice: string;
  readonly summonBlocker: string | null;
  readonly breedBlocker: string | null;
  readonly receipts: { readonly summons: string; readonly breeds: string; readonly sats: string } | null;
}

export const OPERATOR_ACTIONS = ["Summons", "Hatches", "Market settlements", "Hunts", "Arena steps", "Renewals", "Forge finishes"] as const;
export type OperatorAction = (typeof OPERATOR_ACTIONS)[number];
export interface OperatorActivity {
  readonly since: number;
  readonly counts: readonly { readonly action: OperatorAction; readonly count: number }[];
}

export interface OperatorOverview {
  readonly lastLedgerAt: number | null;
  readonly stale: boolean;
  readonly blockers: readonly string[];
  readonly warnings: readonly string[];
  readonly census: {
    readonly heroes: number;
    readonly players: number;
    readonly eggs: number;
    readonly activeSessions: number;
    readonly watchedOffers: number;
  };
  readonly lanes: readonly OperatorLane[];
  readonly laneCheckedAt: number | null;
  readonly emptyModules: readonly string[];
  readonly activity: OperatorActivity;
  readonly settings: OperatorSettings;
}
