import { useState } from "react";
import { hex } from "@scure/base";
import { Mode, type RecordData } from "@arkade/packet-state";
import { levelOf } from "../../engine/fight.ts";
import type { Spend } from "../../world/actions.ts";
import { heroBySerial } from "../../world/heroes.ts";
import { BAG_KINDS, CARRIER, ENERGY_RATE, PURSE_CAP, XP_PER_ENERGY, energyAt } from "../../world/kernel.ts";
import { assetsOf, coin, held, type Hero } from "../../world/ledger.ts";
import { spend } from "../../world/tx.ts";
import type { World } from "../../world/world.ts";
import { nowSeconds, type Game } from "../game.ts";
import { plain } from "../plain.ts";
import { sats } from "../state.ts";
import { assetLabel } from "../wallet.ts";
import { anyClaimed } from "./purse.ts";

const VALID_FOR = 600;

export const notAfter = () => BigInt(nowSeconds() + VALID_FOR);
export const until = (t: bigint) => new Date(Number(t) * 1000).toLocaleTimeString("en-GB");
/** The script refuses a training dated ahead of its clock or 30 s behind it, so the page dates it 2 s back. */
export const trainedAt = (now: number) => BigInt(now - 2);

export const count = (n: bigint) => n.toLocaleString("en-US");
export const units = (world: Pick<World, "manifest">, assetId: string, n: bigint) => `${count(n)} unit${n === 1n ? "" : "s"} of ${assetLabel(world, assetId)}`;

export interface Training { readonly xp: bigint; readonly level: number; readonly nextXp: bigint; readonly nextLevel: number }

export function trainPreview(state: RecordData, energy: bigint): Training {
  const xp = state.xp as bigint, nextXp = xp + energy * XP_PER_ENERGY;
  return { xp, level: levelOf(xp), nextXp, nextLevel: levelOf(nextXp) };
}

/** Why training `energy` at `t` is refused before signing, as `trained` refuses it, or null. */
export function trainRefusal(state: RecordData, energy: bigint, t: bigint): string | null {
  if (energy < 1n) return "Training spends at least 1 energy.";
  const has = energyAt(state, t);
  return energy > has ? `It has ${has} energy; 1 more comes back every ${ENERGY_RATE / 60n} minutes.` : null;
}

/** The bag: every asset on the hero's coin but its own HERO units. */
export const bagOf = (world: Pick<World, "assets">, hero: Pick<Hero, "coin">): [string, bigint][] =>
  Object.entries(assetsOf(hero.coin)).filter(([id]) => id !== world.assets.hero);

/** Why `stashFunding` refuses these units for the bag, before the wallet pays anything, or null. */
export function stashRefusal(world: Pick<World, "assets">, hero: Pick<Hero, "coin">, assetId: string, amount: bigint): string | null {
  if (assetId === world.assets.hero) return "A hero's own HERO units cannot go in a bag.";
  if (amount < 1n) return "Stash at least 1 unit.";
  if (BigInt(hero.coin.value) > PURSE_CAP) return `A stash adds a ${sats(CARRIER)} carrier to the purse, which has no room for it.`;
  const kinds = bagOf(world, hero).map(([id]) => id);
  return !kinds.includes(assetId) && kinds.length >= BAG_KINDS ? `A bag holds at most ${BAG_KINDS} kinds besides HERO, and this one is full. Unstash a kind first.` : null;
}

/** Why `unstash` refuses taking these units out, or null. */
export function unstashRefusal(world: Pick<World, "assets">, hero: Pick<Hero, "coin">, assetId: string, amount: bigint): string | null {
  if (assetId === world.assets.hero) return "A hero's own HERO units stay on the hero.";
  const kept = held(hero.coin, assetId), purse = BigInt(hero.coin.value) - CARRIER;
  if (amount < 1n || amount > kept) return kept === 0n ? "The bag holds none of it." : `The bag holds ${count(kept)} of it.`;
  return purse < CARRIER ? `An unstash pays a ${sats(CARRIER)} carrier from the purse, which holds ${sats(purse)}. Deposit first.` : null;
}

/** Why the hero cannot retire now, as `retire` refuses it, or null. */
export function retireBlock(world: Pick<World, "assets">, hero: Pick<Hero, "coin" | "state">, egg = false): string | null {
  if (egg && hero.state.mode !== Mode.EGG) return "This egg has already hatched.";
  if (!egg && hero.state.mode !== Mode.IDLE) return "It is in a session, and can retire once the session ends.";
  const kinds = bagOf(world, hero).length;
  return kinds ? `Its bag holds ${kinds} kind${kinds === 1 ? "" : "s"} of asset. Unstash ${kinds === 1 ? "it" : "them"} first.` : null;
}

/** The hero as the ledger has it now, or why a panel will not act on it. */
export async function liveHero(game: Pick<Game, "world" | "player">, serial: bigint, egg = false): Promise<Hero | string> {
  const live = await heroBySerial(game.world, serial);
  if (!live || hex.encode(live.sheet.ownerKey as Uint8Array) !== hex.encode(game.player.key)) return "This hero is no longer in your wallet.";
  if (egg) return live.state.mode === Mode.EGG ? live : "This egg has already hatched.";
  return live.state.mode === Mode.IDLE ? live : "This hero is busy. It can act again once its session ends.";
}

export interface Status { readonly tone: "wait" | "ok" | "bad"; readonly text: string }

/** A panel's sheet and status line, and the steps either side of a signature, as the Purse panel takes them. */
export function useAct<S>(game: Game) {
  const [sheet, setSheet] = useState<S | null>(null);
  const [status, setStatus] = useState<Status | null>(null);
  const [busy, setBusy] = useState(false);

  /** A sentence back from `make` is a refusal, and no sheet opens. */
  const open = async (make: () => Promise<S | string>, failed: string) => {
    setBusy(true);
    setStatus({ tone: "wait", text: "Reading the ledger…" });
    try {
      const next = await make();
      if (typeof next === "string") return setStatus({ tone: "bad", text: next });
      setStatus(null);
      setSheet(next);
    } catch (e) {
      setStatus({ tone: "bad", text: plain(failed, e) });
    } finally {
      setBusy(false);
    }
  };

  /** A refusal throws back into the sheet; once the operator holds the spend, the status says where it stands. True once listed. */
  const settle = async (s: Spend, done: string): Promise<boolean> => {
    let arkTxid: string;
    try {
      ({ arkTxid } = await spend(game.world, s.legs, s.spec));
    } catch (e) {
      if (!(await anyClaimed(game.world, s.legs.map((l) => l.coin)))) throw e;
      setSheet(null);
      setStatus({ tone: "wait", text: "Sent. The operator holds it, and it shows here once it completes." });
      return false;
    }
    setSheet(null);
    setStatus({ tone: "wait", text: "Sent. Waiting for the ledger to list it…" });
    try {
      await coin(game.world.manifest.operator, arkTxid, 0);
      await game.refresh();
      setStatus({ tone: "ok", text: done });
      return true;
    } catch (e) {
      setStatus({ tone: "wait", text: plain("Sent. The ledger has not listed it yet", e) });
      return false;
    }
  };

  return { sheet, setSheet, status, setStatus, busy, open, settle };
}
