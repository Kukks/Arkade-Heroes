import { hex } from "@scure/base";
import { Script, SigHash } from "@scure/btc-signer";
import { tapLeafHash } from "@scure/btc-signer/payment.js";
import { concatBytes } from "@noble/hashes/utils.js";
import type { ExtendedVirtualCoin, Identity } from "@arkade-os/sdk";
import { FIRST_DUEL_ROUND_CAP, rating } from "../../engine/duel.ts";
import { GEAR, K, block, equip, fight, levelOf } from "../../engine/fight.ts";
import { FORGE_COINS, MAX_BUYER_COINS, MAX_GROUPS, buildForge, forgeSpec, isForgeCoin, itemsOf, kindId, type Forging } from "../../world/forge.ts";
import { holders, type Coin } from "../../world/ledger.ts";
import type { GearSection } from "../../world/manifest.ts";
import type { Signer } from "../../world/tx.ts";
import type { World } from "../../world/world.ts";
import { winChance } from "../odds.ts";
import { count } from "../panels/hero.ts";
import { sats } from "../state.ts";
import { assetLabel, type Player } from "../wallet.ts";

export const NO_FORGE = "This world has no Forge.";
export const ITEMS_IN_FIGHTS = "Stash gear in a hero’s bag. Pick one item when you challenge or accept in duels and death matches. Keep it in the bag until the fight. Gear has no effect on hunts.";
export const BUSY = "The Forge is busy. Try again shortly.";
export const CLOSED = "The Forge is closed. Items you hold stay in your wallet.";
export const HALTED = "No item can be forged until this world passes its audit again.";
export const NOT_SIGNED = "The operator's answer is not signed by every key this spend's leaves name. Nothing more was signed.";
export const ANSWER_DIFFERS = "The operator's answer is not the forge this page submitted. Nothing more was signed.";
export const COIN_DIFFERS = "One of your coins does not hold what the listing says. No forge was built from it.";

/** A refusal from the forge itself in the page's words; null for anything else, which `plain` keeps to the console. */
export function forgeRefusal(e: unknown): string | null {
  const m = e instanceof Error ? e.message : "";
  if (/lacks a signature its leaf names|carries no signature, and its leaf names|carries no final transaction/.test(m)) return NOT_SIGNED;
  if (/returned \d+ checkpoints, expected|does not match any submitted checkpoint|returned ark txid|returned final ark tx/.test(m)) return ANSWER_DIFFERS;
  if (/its own transaction |is not attached to input |carries transaction /.test(m)) return COIN_DIFFERS;
  return null;
}

export const forgeWhat = (world: Pick<World, "manifest">) =>
  world.manifest.gear ? "Trade TROPHY from your hunts for an item, then stash it in a hero's bag." : NO_FORGE;

/** As `forge.ark` has it: no forge in the hour before a Forge coin expires. */
export const FORGE_FLOOR = 3_600;

const STAT = { atk: "attack", def: "defence", init: "initiative", fortune: "fortune" } as const;

const TACTIC = {
  atk: "Hits harder with physical arts and strikes. Magic uses its own stat.",
  def: "Softens both physical and magic hits.",
  init: "Improves the chance of acting first each round.",
  fortune: "Boosts your chance of a critical hit and cuts your rival’s.",
};

export function gearPreview(genome: Uint8Array, xp: bigint, kind: number) {
  const { stat, pct } = GEAR[kind - 1]!;
  const level = levelOf(xp), base = block(genome, level), withItem = equip(base, kind);
  const gain = withItem[stat] - base[stat];
  let next;
  for (let l = level + 1; pct && l <= K.LEVEL_CAP; l++) {
    const future = block(genome, l);
    const bonus = equip(future, kind)[stat] - future[stat];
    if (bonus > gain) {
      next = { level: l, bonus };
      break;
    }
  }
  return {
    stat: STAT[stat], before: base[stat], after: withItem[stat], tactic: TACTIC[stat], next,
    rating: rating(base), equipped: rating(withItem),
  };
}

export const TRIAL_COUNT = 256;
export function mirrorWins(genome: Uint8Array, level: number) {
  const bare = block(genome, level);
  return Array.from({ length: GEAR.length + 1 }, (_, kind) => {
    const player = equip(bare, kind);
    return TRIAL_COUNT * winChance((seed) => fight(seed, bare, player, FIRST_DUEL_ROUND_CAP).winner === 1, TRIAL_COUNT);
  });
}

export function effectOf(kind: number, table: typeof GEAR = GEAR): string {
  const g = Number.isInteger(kind) ? table[kind - 1] : undefined;
  const parts = g ? [g.pct ? `+${g.pct}%` : "", g.flat ? `+${g.flat}` : ""].filter(Boolean) : [];
  return g && parts.length ? `${STAT[g.stat]} ${parts.join(" and ")}` : "no effect";
}

type Holding = { readonly assets?: readonly { readonly assetId: string; readonly amount: string | bigint }[] };
export const unitsOf = (coins: readonly Holding[], assetId: string): bigint =>
  coins.reduce((s, c) => (c.assets ?? []).reduce((t, a) => t + (a.assetId === assetId ? BigInt(a.amount) : 0n), s), 0n);

export type Choice<C> =
  { readonly coins: readonly C[] } | { readonly missing: bigint } | { readonly spread: number } | { readonly kinds: bigint };

/**
 * The fewest coins that together hold `price` TROPHY, largest holdings first, within the asset groups a forge moves.
 * `also` is what it moves beside the coins' own kinds: GEAR_CTRL and the item. A coin that would take the count past
 * the cap is skipped and the next one considered.
 */
export function chooseCoins<C extends Holding>(coins: readonly C[], trophy: string, price: bigint, also: readonly string[]): Choice<C> {
  const held = (c: C) => unitsOf([c], trophy);
  const ranked = coins.filter((c) => held(c) > 0n).sort((a, b) => Number(held(b) - held(a)));
  const taken: C[] = [];
  let groups = new Set(also);
  let sum = 0n, past = 0;
  for (const c of ranked) {
    if (sum >= price) break;
    const next = new Set([...groups, ...(c.assets ?? []).map((a) => a.assetId)]);
    if (next.size > MAX_GROUPS) {
      past++;
      continue;
    }
    taken.push(c);
    groups = next;
    sum += held(c);
  }
  if (sum < price) return past ? { kinds: price - sum } : { missing: price - sum };
  return taken.length > MAX_BUYER_COINS ? { spread: taken.length } : { coins: taken };
}

export const blocked = (choice: Choice<unknown>): string | null =>
  "missing" in choice ? `${choice.missing} TROPHY missing`
    : "kinds" in choice ? `${choice.kinds} TROPHY missing: your other TROPHY sits on coins holding more kinds of asset than the ${MAX_GROUPS} a forge moves.`
    : "spread" in choice ? `This takes ${choice.spread} of your TROPHY coins; a forge takes at most ${MAX_BUYER_COINS}.`
    : null;

export interface Row<C> {
  readonly kind: number;
  readonly name: string;
  readonly effect: string;
  readonly price: bigint;
  readonly held: bigint | undefined;
  readonly choice: Choice<C> | undefined;
}

/** One row per kind; `coins` undefined while the wallet is unread, so no count shows as zero. */
export function rowsOf<C extends Holding>(gear: GearSection, trophy: string, coins: readonly C[] | undefined): Row<C>[] {
  const items = coins && itemsOf(gear, { assets: coins.flatMap((c) => c.assets ?? []) });
  return gear.kinds.map((k, i) => ({
    kind: i + 1, name: k.name, effect: effectOf(i + 1), price: k.price,
    held: items && (items.find((x) => x.kind === i + 1)?.units ?? 0n),
    choice: coins && chooseCoins(coins, trophy, k.price, [gear.ctrl, kindId(gear, i + 1)]),
  }));
}

export type ForgeState = { readonly kind: "open"; readonly coins: readonly Coin[] } | { readonly kind: "busy" | "closed" };

const frozen = (c: Coin) => c.isUnrolled;
// A minute's margin, so a forge built now still clears the floor when the operator checks it.
const usable = (gear: GearSection, c: Coin, now: number) =>
  isForgeCoin(gear, c) && !c.isSpent && !frozen(c) && c.arkTxId === "" && (c.expiresAt === undefined || c.expiresAt - now > FORGE_FLOOR + 60);

/** Open while a Forge coin can be spent now; closed once the live check found every Forge coin closed (`closed` is `Game.closedForge`); busy otherwise. */
export function forgeState(gear: GearSection, listed: readonly Coin[], closed: ReadonlySet<string>, now: number): ForgeState {
  const coins = listed.filter((c) => usable(gear, c, now));
  if (coins.length) return { kind: "open", coins };
  return { kind: closed.size >= FORGE_COINS ? "closed" : "busy" };
}

export async function readForge(world: World, now: number, closed: ReadonlySet<string>): Promise<ForgeState> {
  const { gear, operator } = world.manifest;
  if (!gear) throw new Error(NO_FORGE);
  return forgeState(gear, await holders(operator, gear.ctrl), closed, now);
}

export type Read<T> = { readonly value: T } | { readonly error: string } | null;

export function forgeNotice(read: Read<ForgeState>): { readonly tone: "wait" | "bad"; readonly text: string } | null {
  if (read === null) return { tone: "wait", text: "Reading the Forge…" };
  if ("error" in read) return { tone: "bad", text: `${read.error}.` };
  return read.value.kind === "busy" ? { tone: "wait", text: BUSY } : read.value.kind === "closed" ? { tone: "bad", text: CLOSED } : null;
}

/** What the sheet says the signature allows, read off the spend `forgeItem` builds. */
export function forgeLines(world: World, f: Forging): string[] {
  const spec = forgeSpec(world, f), gear = world.manifest.gear!, kind = gear.kinds[f.kind - 1]!, item = kindId(gear, f.kind);
  const some = (id: string, n: bigint | string) => `${count(BigInt(n))} ${assetLabel(world, id)}`;
  const back = (spec.assets ?? []).flatMap(({ assetId: id, outputs }) => (typeof id === "string" ? outputs : [])
    .filter((o) => o.vout === 1).map((o) => [String(id), BigInt(o.amount) - (id === item ? 1n : 0n)] as const));
  const coins = f.coins.map((c) => [sats(c.value), ...(c.assets ?? []).map((a) => some(a.assetId, a.amount))].join(" and "));
  return [
    `Spends ${f.coins.length === 1 ? "this coin" : `these ${f.coins.length} coins`} from your wallet: ${coins.join("; ")}.`,
    `Burns exactly ${count(kind.price)} TROPHY.`,
    `Mints one ${kind.name} to your wallet.`,
    `Returns every other sat and unit to your wallet: ${[sats(spec.outputs[1]!.amount), ...back.filter(([, n]) => n > 0n).map(([id, n]) => some(id, n))].join(", ")}.`,
    "The Forge keeps its control unit.",
  ];
}

export const walletCoins = (p: Pick<Player, "wallet">): Promise<ExtendedVirtualCoin[]> =>
  p.wallet.getSpendableVtxos({ withRecoverable: false, requireSynced: true });

/** Signs the inputs the SDK's identity would, asking `sign` for each BIP341 script-path sighash. */
export function digestIdentity(key: Uint8Array, sign: Signer): Pick<Identity, "sign"> {
  const mine = hex.encode(key);
  return {
    async sign(tx, inputs = []) {
      const t = tx.clone();
      const prev = Array.from({ length: t.inputsLength }, (_, i) => {
        const u = t.getInput(i).witnessUtxo;
        if (!u) throw new Error(`input ${i} has no witness utxo`);
        return u;
      });
      for (const i of inputs) {
        const input = t.getInput(i);
        const type = input.sighashType ?? SigHash.DEFAULT;
        let signed = false;
        for (const [, leaf] of input.tapLeafScript ?? []) {
          const script = leaf.subarray(0, -1), version = leaf[leaf.length - 1]!;
          if (!Script.decode(script).some((op) => op instanceof Uint8Array && hex.encode(op) === mine)) continue;
          const sig = await sign(t.preimageWitnessV1(i, prev.map((u) => u.script), type, prev.map((u) => u.amount), undefined, script, version));
          // `true` as btc-signer's signIdx passes it: a checkpoint already carries the operator's signature.
          t.updateInput(i, { tapScriptSig: [[{ pubKey: key, leafHash: tapLeafHash(script, version) }, type === SigHash.DEFAULT ? sig : concatBytes(sig, Uint8Array.of(type))]] }, true);
          signed = true;
        }
        if (!signed) throw new Error(`input ${i} has no leaf this key signs`);
      }
      return t;
    },
  };
}

/** What `forgeItem` asks the buyer's key to sign: each buyer input, then input 0 of each buyer coin's checkpoint. */
export async function forgeDigests(world: World, f: Forging, key: Uint8Array): Promise<Uint8Array[]> {
  const { arkTx, checkpoints } = await buildForge(world, f);
  const asked: Uint8Array[] = [];
  const id = digestIdentity(key, async (d) => {
    asked.push(d);
    return new Uint8Array(64);
  });
  const buyer = f.coins.map((_, i) => i + 1);
  await id.sign(arkTx, buyer);
  for (const i of buyer) await id.sign(checkpoints[i]!, [0]);
  return asked;
}
