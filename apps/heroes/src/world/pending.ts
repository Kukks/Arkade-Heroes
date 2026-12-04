import { finish, pending, type Finished, type Grace } from "@arkade/keeper";
import type { World } from "./world.ts";

// What each asset's query last found, passed on to `grace` while that query fails so their grace and refusals are kept.
const lastFound = new WeakMap<Grace, Map<string, readonly string[]>>();

/**
 * Completes the accepted, uncompleted transactions that spend a HERO_CTRL or HERO coin, once `grace` yields them.
 * Each asset is queried on its own: what the answered queries found is completed, then a failed query throws.
 */
export async function finishPending(world: World, grace: Grace): Promise<Finished[]> {
  const url = world.manifest.operator;
  const last = lastFound.get(grace) ?? new Map<string, readonly string[]>();
  lastFound.set(grace, last);
  const assets = [world.assets.heroCtrl, world.assets.hero];
  const found = new Set<string>();
  const failed: string[] = [];
  (await Promise.allSettled(assets.map((assetId) => pending(url, { assetId })))).forEach((r, i) => {
    if (r.status === "rejected") return void failed.push(r.reason instanceof Error ? r.reason.message : String(r.reason));
    last.set(assets[i]!, r.value.map((p) => p.arkTxid));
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
