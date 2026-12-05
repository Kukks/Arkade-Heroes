import { finish, pending, type Finished, type Grace, type Pending } from "@arkade/keeper";
import { MAX_SCRIPTS } from "./ledger.ts";
import type { World } from "./world.ts";

// What each query last found, passed on to `grace` while that query fails so their grace and refusals are kept.
const lastFound = new WeakMap<Grace, Map<string, readonly string[]>>();

async function pendingAtScripts(url: string, scripts: readonly string[], includeScript: boolean): Promise<Pending[]> {
  const coins: Pending[] = [];
  for (let i = 0; i < scripts.length; i += MAX_SCRIPTS) {
    coins.push(...await pending(url, { scripts: scripts.slice(i, i + MAX_SCRIPTS) }, { includeScript }));
  }
  return coins;
}

/**
 * Completes the accepted, uncompleted transactions that spend a HERO_CTRL or HERO coin, or a coin at one of `scripts`, once `grace` yields them.
 * Each query runs on its own: what the answered queries found is completed, then a failed query throws.
 */
export async function finishPending(world: World, grace: Grace, scripts: readonly string[] = [], itemsRead?: (scripts: ReadonlySet<string>) => void): Promise<Finished[]> {
  const url = world.manifest.operator;
  const last = lastFound.get(grace) ?? new Map<string, readonly string[]>();
  lastFound.set(grace, last);
  const reads = [
    { key: world.assets.heroCtrl, coins: pending(url, { assetId: world.assets.heroCtrl }) },
    { key: world.assets.hero, coins: pending(url, { assetId: world.assets.hero }) },
    { key: "scripts", coins: pendingAtScripts(url, scripts, itemsRead !== undefined) },
  ];
  const found = new Set<string>();
  const failed: string[] = [];
  (await Promise.allSettled(reads.map((r) => r.coins))).forEach((r, i) => {
    if (r.status === "rejected") return void failed.push(r.reason instanceof Error ? r.reason.message : String(r.reason));
    const { key } = reads[i]!;
    last.set(key, r.value.map((p) => p.arkTxid));
    for (const p of r.value) found.add(p.arkTxid);
    if (key === "scripts" && itemsRead) {
      const present = r.value.map((p) => p.script);
      if (present.every((script) => script !== undefined)) itemsRead(new Set(present));
    }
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
