import { schnorr } from "@noble/curves/secp256k1.js";
import { hex } from "@scure/base";
import { dueForRenewal, renewLane, type Renewal } from "../world/actions.ts";
import { renewPool } from "../world/duel.ts";
import { renewForge } from "../world/forge.ts";
import { LANE_FLOOR } from "../world/kernel.ts";
import { held, type Coin } from "../world/ledger.ts";
import type { Signer } from "../world/tx.ts";
import { renewStock } from "../world/wilds.ts";
import type { World } from "../world/world.ts";

/** MintLane.renew's `requireRenewal()` opens at the language's default window. */
export const LANE_WINDOW = 86_400;
/** How long the server skips a coin of a batch it made: its RENEWED_MS, which this must follow. */
export const RENEWED_SKIP = 3_600;
/** When the skip lapses a skipped coin still has an hour to renew in before a lane would reach its summon floor. */
export const SKIP_MARGIN = LANE_FLOOR + 3_600;
/** A round's stock coins without TROPHY and pool coins: the world's own two pool coins and two stock coins once their TROPHY is won; anyone can pay more. */
export const OTHERS_PER_ROUND = 4;

const BUILDERS = {
  lane: renewLane,
  forge: renewForge,
  stock: renewStock,
  pool: (world: World, coin: Coin, sign: Signer) => renewPool(world.duel, coin, sign),
  deathMatch: (world: World, coin: Coin, sign: Signer) => renewPool(world.deathMatch, coin, sign),
} as const;
export type Kind = keyof typeof BUILDERS;

export interface Due {
  readonly kind: Kind;
  readonly coin: Coin;
}

/** Due at `now`, in renewal order: lanes and Forge coins with their control unit, stock with TROPHY, then OTHERS_PER_ROUND others, each soonest to expire first; a long-lived coin of a batch in `renewed` waits. */
export function dueRenewals(world: World, coins: readonly Coin[], now: number, renewed: ReadonlySet<string> = new Set()): Due[] {
  const { lanes, wilds, duel, gear, renewWindow } = world.manifest;
  // A lane's contract window spans a coin's whole life on a one-day operator, so it waits for the world's window, as heroes do; Forge.renew has the same window.
  const lane = Math.min(LANE_WINDOW, renewWindow);
  const windows = new Map<string, readonly [Kind, number]>([
    ...lanes.map((l): [string, readonly [Kind, number]] => [l.script, ["lane", lane]]),
    ...(gear ? [[gear.script, ["forge", lane]] as const] : []),
    [hex.encode(world.wilds.pkScript), ["stock", wilds.stockWindow]],
    [hex.encode(world.duel.pkScript), ["pool", duel.poolWindow]],
    [hex.encode(world.deathMatch.pkScript), ["deathMatch", world.manifest.deathMatch.poolWindow]],
  ]);
  const rank = (d: Due) => (d.kind === "lane" || d.kind === "forge" ? 0 : d.kind === "stock" && held(d.coin, wilds.trophy) > 0n ? 1 : 2);
  const due = coins.flatMap((coin): Due[] => {
    const w = windows.get(coin.script);
    if (!w || coin.isSpent || !dueForRenewal({ manifest: { renewWindow: w[1] } }, coin, now)) return [];
    if (w[0] === "lane" && held(coin, world.assets.heroCtrl) !== 1n) return [];
    if (w[0] === "forge" && held(coin, gear!.ctrl) !== 1n) return [];
    const lasts = coin.expiresAt !== undefined && coin.expiresAt - now > RENEWED_SKIP + SKIP_MARGIN;
    return lasts && coin.commitmentTxids.some((id) => renewed.has(id)) ? [] : [{ kind: w[0], coin }];
  }).toSorted((a, b) => rank(a) - rank(b) || (a.coin.expiresAt ?? 0) - (b.coin.expiresAt ?? 0));
  const others = due.findIndex((d) => rank(d) === 2);
  return others < 0 ? due : due.slice(0, others + OTHERS_PER_ROUND);
}

export const renewal = (world: World, d: Due, sign: Signer): Renewal => BUILDERS[d.kind](world, d.coin, sign);

/** Signs with the publisher's secret key, given as hex; no error repeats the text it was given. */
export function publisherSigner(text: string, publisher: string): Signer {
  const s = text.trim();
  if (!/^[0-9a-fA-F]{64}$/.test(s)) throw new Error("publisher key: not 32 bytes of hex");
  const key = hex.decode(s.toLowerCase());
  let pub: string;
  try {
    pub = hex.encode(schnorr.getPublicKey(key));
  } catch {
    throw new Error("publisher key: not a secret key");
  }
  if (pub !== publisher) throw new Error(`publisher key: not the key of the manifest's publisher ${publisher}`);
  return async (m) => schnorr.sign(m, key);
}
