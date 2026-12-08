import { hex } from "@scure/base";
import { coinsAt, held, readHero, type Hero } from "./ledger.ts";
import type { World } from "./world.ts";

/** The hero of `serial` with a spendable coin, for gameplay. */
export function heroBySerial(world: World, serial: bigint): Promise<Hero | undefined> {
  return readHeroAt(world, serial, true);
}

/** The public record includes swept coins that are awaiting renewal. */
export function publicHeroBySerial(world: World, serial: bigint): Promise<Hero | undefined> {
  return readHeroAt(world, serial, "renewable");
}

async function readHeroAt(world: World, serial: bigint, only: true | "renewable"): Promise<Hero | undefined> {
  const script = hex.encode(world.heroScript(serial));
  // The listing is the indexer's word: its script, spent flag and units are checked here, and readHero checks them against the transaction.
  const live = (await coinsAt(world.manifest.operator, [script], only))
    .filter((c) => c.script === script && !c.isSpent && held(c, world.assets.hero) === serial);
  if (live.length > 1) throw new Error(`hero ${serial}: the indexer lists ${live.length} live coins for it`);
  return live[0] && readHero(world, live[0]);
}
