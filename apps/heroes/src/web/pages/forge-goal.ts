import type { GearKind, GearSection } from "../../world/manifest.ts";
import { MAX_DEPTH } from "../../world/wilds.ts";
import { lootOf } from "../panels/hunt.ts";

export type ForgeGoal = GearKind & { readonly kind: number };

export function forgeGoal(gear: GearSection | undefined, query: URLSearchParams): ForgeGoal | undefined {
  const values = query.getAll("forge");
  if (!gear || values.length !== 1 || !/^[1-4]$/.test(values[0]!)) return;
  const kind = Number(values[0]);
  const recipe = gear.kinds[kind - 1];
  return recipe && { ...recipe, kind };
}

export const forgeHref = (goal: ForgeGoal, hero: bigint) => `#/forge?item=${goal.kind}&hero=${hero}`;

const depths = Array.from({ length: MAX_DEPTH + 1 }, (_, depth) => depth);

export function trophyPlan(price: bigint, held: bigint, depth: number) {
  const loot = lootOf(depth);
  const missing = held < price ? price - held : 0n;
  const wins = (missing + loot - 1n) / loot;
  const after = held + loot;
  const left = after < price ? price - after : 0n;
  const targetDepth = missing > 0n ? depths.find(d => lootOf(d) >= missing) : undefined;
  return { missing, wins, after, left, targetDepth };
}
