import { hex } from "@scure/base";
import { cancelFund, type Owner } from "../../world/actions.ts";
import { CARRIER, PURSE_CAP } from "../../world/kernel.ts";
import { coinAt, coinsAt, type Coin, type Hero } from "../../world/ledger.ts";
import { build } from "../../world/tx.ts";
import type { World } from "../../world/world.ts";
import { sats } from "../state.ts";

type Valued = Pick<Hero, "coin">;

export const purseOf = (hero: Valued): bigint => BigInt(hero.coin.value) - CARRIER;

export function amountOf(text: string): bigint | undefined {
  const digits = text.replace(/[,\s]/g, "");
  return /^\d+$/.test(digits) ? BigInt(digits) : undefined;
}

/** Why the purse cannot take `amount` more, as the hero script refuses it, or null. */
export function roomRefusal(hero: Valued, amount: bigint): string | null {
  const room = PURSE_CAP - purseOf(hero);
  return amount > room ? `A purse holds at most ${sats(PURSE_CAP)}. This one has room for ${sats(room)} more.` : null;
}

// The carrier floor is the page's own: a smaller payment would sit at the fund address below the dust limit.
export function depositRefusal(hero: Valued, amount: bigint, balance: number | null): string | null {
  if (amount < CARRIER) return `A deposit is at least ${sats(CARRIER)}.`;
  return roomRefusal(hero, amount) ?? (balance !== null && amount > BigInt(balance) ? "Your balance does not cover it." : null);
}

/** Why a withdrawal of `amount` is refused before signing, as the hero script refuses it, or null. */
export function withdrawRefusal(hero: Valued, amount: bigint): string | null {
  if (amount < CARRIER) return `A withdrawal is at least ${sats(CARRIER)}.`;
  const purse = purseOf(hero);
  return amount > purse ? `This purse holds ${sats(purse)}.` : null;
}

// As Game.inputsClaimed reads a coin: spent, or taken by an ark transaction the operator holds.
const claimed = (c: Pick<Coin, "isSpent" | "arkTxId">) => c.isSpent || c.arkTxId !== "";

/** Payments waiting at the player's fund address, which all their heroes share; a failed read throws. */
export async function fundCoins(world: World, ownerKey: Uint8Array): Promise<Coin[]> {
  const script = hex.encode(world.fund(ownerKey).pkScript);
  return (await coinsAt(world.manifest.operator, [script], true)).filter((c) => c.script === script && !claimed(c));
}

/** Whether the ledger shows any of `coins` spent or claimed within `ms`, so a submit that threw may still go through; the indexer can list a claim a moment after the operator took it. */
export async function anyClaimed(world: World, coins: readonly Pick<Coin, "txid" | "vout">[], ms = 5_000): Promise<boolean> {
  for (const end = Date.now() + ms; ;) {
    const read = await Promise.all(coins.map((c) => coinAt(world.manifest.operator, c.txid, c.vout).catch(() => undefined)));
    if (read.some((c) => c !== undefined && claimed(c))) return true;
    if (Date.now() >= end) return false;
    await new Promise((r) => setTimeout(r, 500));
  }
}

/** The Arkade sighash `cancelFund` will ask its signer for: no kernel digest covers a Fund coin, so the spend is built once to find it. */
export async function takeBackDigest(world: World, fund: Coin, owner: Owner): Promise<Uint8Array> {
  let asked: Uint8Array | undefined;
  const s = cancelFund(world, fund, owner.key, owner.program, async (sighash) => {
    asked = sighash;
    return new Uint8Array(64);
  });
  await build(world, s.legs, s.spec);
  if (!asked) throw new Error("taking the payment back asks for no signature");
  return asked;
}
