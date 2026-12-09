import assert from "node:assert/strict";
import { test } from "node:test";
import { UNCHECKED, type Live } from "../world/audit.ts";
import { LANE_FLOOR } from "../world/kernel.ts";
import type { Coin } from "../world/ledger.ts";
import { MINT_LANE_V2, type Lane } from "../world/manifest.ts";
import { operatorLanes } from "./operator-lanes.ts";

const now = 1_800_000_000;
const lane: Lane = {
  id: 2n, seqSupply: 40n, treasury: "44".repeat(32), price: 500n, breedPrice: 70n, script: "51",
  artifact: MINT_LANE_V2,
};
const world = { manifest: { lanes: [lane] }, assets: { seq: "seq", gen0: "gen0" } };
const initial = new Map([[lane.id, 12n]]);

const coin = (seq: bigint, gen0: bigint, expiresAt: number | undefined = now + 86_400): Coin => ({
  txid: "ab".repeat(32), vout: 1, value: 330, script: lane.script, isSpent: false, isUnrolled: false,
  arkTxId: "", expiresAt, commitmentTxids: [],
  assets: [
    { assetId: world.assets.seq, amount: String(seq) },
    { assetId: world.assets.gen0, amount: String(gen0) },
  ].filter((entry) => entry.amount !== "0"),
});
const checked = (control: Coin, extra: Partial<Live> = {}): Live => ({
  ...UNCHECKED, laneCoins: new Map([[lane.id, control]]), ...extra,
});
const describe = (live: Live, genesis: ReadonlyMap<bigint, bigint> | undefined = initial) =>
  operatorLanes(world, live, genesis, now)[0]!;

test("the lane overview only reports counters and receipts from a verified control coin", () => {
  const unseen = describe(UNCHECKED);
  assert.equal(unseen.version, 2);
  assert.equal(unseen.status, "unverified");
  assert.equal(unseen.outpoint, null);
  assert.equal(unseen.remainingSeq, null);
  assert.equal(unseen.remainingGen0, null);
  assert.equal(unseen.receipts, null);
  assert.ok(unseen.breedBlocker);
  assert.ok(unseen.summonBlocker);
  const control = describe(checked(coin(31n, 8n)));
  assert.equal(control.outpoint, "ab".repeat(32) + ":1");
  assert.equal(control.status, "open");
  assert.equal(control.remainingSeq, "31");
  assert.equal(control.remainingGen0, "8");
  assert.deepEqual(control.receipts, { summons: "4", breeds: "5", sats: "2350" });
  assert.equal(control.breedBlocker, null);
  assert.equal(control.summonBlocker, null);
});

test("swept, closed and pending control states block both operations while retaining verified counters", () => {
  const ids = new Set([lane.id]);
  const control = coin(31n, 8n);
  for (const [status, flags] of [
    ["swept", { swept: ids, busy: ids }],
    ["pending", { busy: ids }],
    ["closed", { closed: ids }],
  ] as const) {
    const row = describe(checked(control, flags));
    assert.equal(row.status, status);
    assert.ok(row.breedBlocker);
    assert.ok(row.summonBlocker);
    assert.equal(row.remainingSeq, "31");
    assert.deepEqual(row.receipts, { summons: "4", breeds: "5", sats: "2350" });
  }
});

test("starter inventory and the production expiry floor give distinct summoning and breeding blockers", () => {
  const outOfStarters = describe(checked(coin(22n, 0n)));
  assert.match(outOfStarters.summonBlocker ?? "", /starter summons/);
  assert.equal(outOfStarters.breedBlocker, null);
  const closeToExpiry = describe(checked(coin(22n, 8n, now + LANE_FLOOR + 60)));
  assert.match(closeToExpiry.summonBlocker ?? "", /expiry/);
  assert.match(closeToExpiry.breedBlocker ?? "", /expiry/);
  const exhausted = describe(checked(coin(0n, 0n)));
  assert.match(exhausted.breedBlocker ?? "", /allocations/);
});

test("lane gross receipts stay unknown with missing or inconsistent counters", () => {
  const control = checked(coin(31n, 8n));
  assert.equal(describe(control, new Map()).receipts, null);
  assert.equal(describe(control, new Map([[lane.id, 7n]])).receipts, null);
  assert.equal(describe(control, new Map([[lane.id, 18n]])).receipts, null);
  assert.equal(describe(checked(coin(41n, 12n))).receipts, null);
  assert.equal(describe(checked(coin(-1n, 8n))).receipts, null);
});
