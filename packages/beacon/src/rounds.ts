export interface ChainInfo {
  /** Unix seconds of round 1. */
  readonly genesis: number;
  /** Seconds between rounds. */
  readonly period: number;
}

/** Unix seconds at which a round is published. Round r is at genesis + (r-1)*period. */
export function timeOfRound(round: number, info: ChainInfo): number {
  if (round < 1) throw new RangeError(`round ${round} < 1`);
  return info.genesis + (round - 1) * info.period;
}

/** The latest round whose time is at or before the given Unix seconds. */
export function roundAt(time: number, info: ChainInfo): number {
  if (time < info.genesis) return 1;
  return Math.floor((time - info.genesis) / info.period) + 1;
}
