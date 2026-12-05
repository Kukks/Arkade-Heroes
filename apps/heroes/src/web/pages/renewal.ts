import { RenewFirst, dueForRenewal } from "../../world/actions.ts";
import type { Hero } from "../../world/ledger.ts";
import { RENEW_FIRST, when } from "../duels.ts";

/** The world layer's `RenewFirst` about `hero` as a sentence, with when its renewal opens if not yet; undefined for any other error. */
export function renewalRefusal(world: { manifest: { renewWindow: number } }, e: unknown, hero: Pick<Hero, "serial" | "coin">, now: number): string | undefined {
  if (!(e instanceof RenewFirst) || e.serial !== hero.serial) return undefined;
  const expiry = hero.coin.expiresAt;
  if (expiry === undefined || dueForRenewal(world, hero.coin, now)) return RENEW_FIRST;
  return `${RENEW_FIRST} Its renewal opens at ${when(expiry - world.manifest.renewWindow)}.`;
}
