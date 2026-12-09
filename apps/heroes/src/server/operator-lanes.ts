import type { OperatorLane } from "../operator.ts";
import { laneNearFloor } from "../world/actions.ts";
import type { Live } from "../world/audit.ts";
import { held } from "../world/ledger.ts";
import { MINT_LANE_V2, type Lane } from "../world/manifest.ts";
import type { World } from "../world/world.ts";

function receipts(lane: Lane, initial: bigint | undefined, seq: bigint, gen0: bigint): OperatorLane["receipts"] {
  if (initial === undefined || seq < 0n || gen0 < 0n) return null;
  // Summons consume GEN0 and SEQ. Each breed consumes SEQ alone.
  const summons = initial - gen0;
  const breeds = lane.seqSupply - seq - summons;
  if (summons < 0n || breeds < 0n) return null;
  return {
    summons: String(summons),
    breeds: String(breeds),
    sats: String(summons * lane.price + breeds * lane.breedPrice),
  };
}

function laneStatus(live: Live, id: bigint): OperatorLane["status"] {
  if (!live.laneCoins?.has(id)) return "unverified";
  if (live.swept.has(id)) return "swept";
  if (live.busy.has(id)) return "pending";
  if (live.closed.has(id)) return "closed";
  return "open";
}

const blocked = {
  unverified: "Awaiting a verified control coin",
  pending: "A pending transaction is holding the control coin",
  swept: "Swept control coin needs renewal",
  closed: "Control coin unrolled",
  open: null,
} satisfies Record<OperatorLane["status"], string | null>;

export function operatorLanes(
  world: { readonly manifest: Pick<World["manifest"], "lanes">; readonly assets: Pick<World["assets"], "seq" | "gen0"> },
  live: Live,
  initialGen0: ReadonlyMap<bigint, bigint> | undefined, now: number,
): OperatorLane[] {
  return world.manifest.lanes.map((lane) => {
    const coin = live.laneCoins?.get(lane.id);
    const status = laneStatus(live, lane.id);
    const seq = coin && held(coin, world.assets.seq);
    const gen0 = coin && held(coin, world.assets.gen0);
    const sharedBlocker = blocked[status]
      ?? (seq !== undefined && seq < 1n ? "No hero allocations remaining" : null)
      ?? (coin && laneNearFloor(coin, now) ? "Control coin too near expiry" : null);
    return {
      id: String(lane.id),
      version: lane.artifact === MINT_LANE_V2 ? 2 : 1,
      status,
      outpoint: coin ? `${coin.txid}:${coin.vout}` : null,
      expiresAt: coin?.expiresAt ?? null,
      remainingSeq: seq?.toString() ?? null,
      remainingGen0: gen0?.toString() ?? null,
      summonPrice: String(lane.price),
      breedPrice: String(lane.breedPrice),
      summonBlocker: sharedBlocker ?? (gen0 !== undefined && gen0 < 1n ? "No starter summons remaining" : null),
      breedBlocker: sharedBlocker,
      receipts: seq !== undefined && gen0 !== undefined ? receipts(lane, initialGen0?.get(lane.id), seq, gen0) : null,
    };
  });
}
