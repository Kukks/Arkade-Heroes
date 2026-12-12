/// <reference types="vite/client" />
import { RestArkProvider, RestIndexerProvider } from "@arkade-os/sdk";
import { Grace } from "@arkade/keeper";
import { UNCHECKED, auditFixed, liveCheck, type Live } from "../world/audit.ts";
import { parseManifest } from "../world/manifest.ts";
import { finishPending } from "../world/pending.ts";
import { openWorld, type World } from "../world/world.ts";
import { controlHints, worldServer } from "./coordination.ts";
import { Game } from "./game.ts";
import { startupReason } from "./plain.ts";
import { destinationOf, openPlayer, pinnedExecutor } from "./wallet.ts";

export { Game, parseManifest };
export { Arena } from "./pages/Arena.tsx";
export { ArenaDeath } from "./pages/ArenaDeath.tsx";
export { Breed } from "./pages/Breed.tsx";
export { CompareHeroes } from "./pages/CompareHeroes.tsx";
export { FamilyTree, PublicFamilyTree } from "./pages/FamilyTree.tsx";
export { Forge } from "./pages/Forge.tsx";
export { FormBook } from "./pages/FormBook.tsx";
export { Grave } from "./pages/Grave.tsx";
export { Graveyard } from "./pages/Graveyard.tsx";
export { HeroPage } from "./pages/HeroPage.tsx";
export { Hunt } from "./pages/Hunt.tsx";
export { Market } from "./pages/Market.tsx";
export { Play } from "./pages/Play.tsx";
export { PublicHero } from "./pages/PublicHero.tsx";
export { Roster } from "./pages/Roster.tsx";
export { Offers, Summon } from "./pages/Summon.tsx";
export { WalletPage } from "./pages/WalletPage.tsx";
export { SessionStrip } from "./ui/SessionStrip.tsx";

const MAINNET = "bitcoin";
const EXECUTOR = pinnedExecutor(import.meta.env);

/** `why` is set when the audit failed: the world opens for the player's own sats alone. */
export type Opened = { readonly world: World; readonly live: Live; readonly why?: string };

export function connect(manifest: ReturnType<typeof parseManifest>) {
  return openWorld(manifest, { operator: new RestArkProvider(manifest.operator), indexer: new RestIndexerProvider(manifest.operator) });
}

export async function auditWorld(world: World): Promise<Opened> {
  try {
    const hints = controlHints();
    const finished = await finishPending(world, new Grace(0));
    // ponytail: the indexer lists a completed spend's outputs within about 100 ms; a slower one fails this audit once and "Try again" passes
    if (finished.length) await new Promise((r) => setTimeout(r, 500));
    await auditFixed(world);
    const live = await liveCheck(world, await hints, true);
    void worldServer();
    return { world, live };
  } catch (e) {
    void worldServer();
    return { world, live: UNCHECKED, why: startupReason(e) };
  }
}

const sessions = new Map<string, Promise<Game>>();
export function session({ world, live, why }: Opened, phrase: string, explorer: string): Promise<Game> {
  let s = sessions.get(phrase);
  if (!s) {
    s = (async () => {
      const { operator, network, renewWindow } = world.manifest;
      const player = await openPlayer(phrase, { operator, explorer, mainnet: network === MAINNET, renewWindow, executor: EXECUTOR });
      const game = new Game(world, player, await destinationOf(world.worldId, player), worldServer(), live, why !== undefined, EXECUTOR);
      game.start();
      return game;
    })();
    s.catch(() => sessions.delete(phrase));
    sessions.set(phrase, s);
  }
  return s;
}
