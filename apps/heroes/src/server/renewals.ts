import { schnorr } from "@noble/curves/secp256k1.js";
import { hex } from "@scure/base";
import { dueForRenewal, renewLane, type Renewal } from "../world/actions.ts";
import { renewPool } from "../world/duel.ts";
import type { Coin } from "../world/ledger.ts";
import type { Signer } from "../world/tx.ts";
import { renewStock } from "../world/wilds.ts";
import type { World } from "../world/world.ts";

/** MintLane.renew's `requireRenewal()` opens at the language's default window. */
export const LANE_WINDOW = 86_400;

const BUILDERS = { lane: renewLane, stock: renewStock, pool: renewPool } as const;
export type Kind = keyof typeof BUILDERS;

export interface Due {
  readonly kind: Kind;
  readonly coin: Coin;
}

/** The world's lane, stock and pool coins among `coins` whose renewal window is open at `now`, in their order, less those from a batch in `renewed`. */
export function dueRenewals(world: World, coins: readonly Coin[], now: number, renewed: ReadonlySet<string> = new Set()): Due[] {
  const { lanes, wilds, duel, renewWindow } = world.manifest;
  // A lane's contract window spans a coin's whole life on a one-day operator, so it waits for the world's window, as heroes do.
  const lane = Math.min(LANE_WINDOW, renewWindow);
  const windows = new Map<string, readonly [Kind, number]>([
    ...lanes.map((l): [string, readonly [Kind, number]] => [l.script, ["lane", lane]]),
    [hex.encode(world.wilds.pkScript), ["stock", wilds.stockWindow]],
    [hex.encode(world.duel.pkScript), ["pool", duel.poolWindow]],
  ]);
  return coins.flatMap((coin) => {
    const w = windows.get(coin.script);
    const fresh = coin.commitmentTxids.some((id) => renewed.has(id));
    return w && !coin.isSpent && !fresh && dueForRenewal({ manifest: { renewWindow: w[1] } }, coin, now) ? [{ kind: w[0], coin }] : [];
  });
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
