import { hex } from "@scure/base";
import { coinsAt, held, readHero, type Hero } from "./ledger.ts";
import type { World } from "./world.ts";

/** The hero of `serial`, read from the one unspent coin at its own script that holds its units; undefined when there is none. */
export async function heroBySerial(world: World, serial: bigint): Promise<Hero | undefined> {
  const script = hex.encode(world.heroScript(serial));
  // The listing is the indexer's word: its script, spent flag and units are checked here, and readHero checks them against the transaction.
  const live = (await coinsAt(world.manifest.operator, [script], true))
    .filter((c) => c.script === script && !c.isSpent && held(c, world.assets.hero) === serial);
  if (live.length > 1) throw new Error(`hero ${serial}: the indexer lists ${live.length} live coins for it`);
  return live[0] && readHero(world, live[0]);
}
