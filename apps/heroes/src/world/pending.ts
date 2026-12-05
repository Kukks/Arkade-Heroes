import { finish, pending, type Finished, type Grace, type Query } from "@arkade/keeper";
import type { World } from "./world.ts";

// What each query last found, passed on to `grace` while that query fails so their grace and refusals are kept.
const lastFound = new WeakMap<Grace, Map<string, readonly string[]>>();

/**
 * Completes the accepted, uncompleted transactions that spend a HERO_CTRL or HERO coin, or a coin at one of `scripts`, once `grace` yields them.
 * Each query runs on its own: what the answered queries found is completed, then a failed query throws.
 */
export async function finishPending(world: World, grace: Grace, scripts: readonly string[] = []): Promise<Finished[]> {
  const url = world.manifest.operator;
  const last = lastFound.get(grace) ?? new Map<string, readonly string[]>();
  lastFound.set(grace, last);
  // ponytail: one request names every script; split it as coinsAt does if a watch outgrows one URL.
  const queries: [string, Query][] = [[world.assets.heroCtrl, { assetId: world.assets.heroCtrl }], [world.assets.hero, { assetId: world.assets.hero }], ["scripts", { scripts }]];
  const found = new Set<string>();
  const failed: string[] = [];
  (await Promise.allSettled(queries.map(([, q]) => pending(url, q)))).forEach((r, i) => {
    if (r.status === "rejected") return void failed.push(r.reason instanceof Error ? r.reason.message : String(r.reason));
    last.set(queries[i]![0], r.value.map((p) => p.arkTxid));
    for (const p of r.value) found.add(p.arkTxid);
  });
  const out: Finished[] = [];
  for (const arkTxid of grace.due([...last.values()].flat())) {
    if (!found.has(arkTxid)) continue;
    const r = await finish(world.operator, url, arkTxid);
    if (!r.ok) grace.refused(arkTxid);
    out.push(r);
  }
  if (failed.length) throw new Error(failed.join("; "));
  return out;
}
