import { hex } from "@scure/base";
import { Script, SigHash } from "@scure/btc-signer";
import { tapLeafHash } from "@scure/btc-signer/payment.js";
import { concatBytes } from "@noble/hashes/utils.js";
import type { ExtendedVirtualCoin, Identity } from "@arkade-os/sdk";
import { GEAR } from "../../engine/fight.ts";
import { MAX_BUYER_COINS, buildForge, forgeSpec, isForgeCoin, itemsOf, kindId, type Forging } from "../../world/forge.ts";
import { holders, type Coin } from "../../world/ledger.ts";
import type { GearSection } from "../../world/manifest.ts";
import type { Signer } from "../../world/tx.ts";
import type { World } from "../../world/world.ts";
import { count } from "../panels/hero.ts";
import { sats } from "../state.ts";
import { assetLabel, type Player } from "../wallet.ts";

export const NO_FORGE = "This world has no Forge.";
export const NOT_IN_FIGHTS = "Items do not change fights yet. Hunts, duels and death matches are fought as if no hero carried one.";
export const BUSY = "The Forge is busy. Try again shortly.";
export const CLOSED = "The Forge is closed. Items you hold stay in your wallet.";

export const forgeWhat = (world: Pick<World, "manifest">) =>
  world.manifest.gear ? "Trade TROPHY from your hunts for an item, then stash it in a hero's bag." : NO_FORGE;

/** As `forge.ark` has it: no forge in the hour before a Forge coin expires. */
export const FORGE_FLOOR = 3_600;

const STAT = { atk: "attack", def: "defence", init: "initiative", fortune: "fortune" } as const;

export function effectOf(kind: number, table: typeof GEAR = GEAR): string {
  const g = Number.isInteger(kind) ? table[kind - 1] : undefined;
  const parts = g ? [g.pct ? `+${g.pct}%` : "", g.flat ? `+${g.flat}` : ""].filter(Boolean) : [];
  return g && parts.length ? `${STAT[g.stat]} ${parts.join(" and ")}` : "no effect";
}

type Holding = { readonly assets?: readonly { readonly assetId: string; readonly amount: string | bigint }[] };
export const unitsOf = (coins: readonly Holding[], assetId: string): bigint =>
  coins.reduce((s, c) => (c.assets ?? []).reduce((t, a) => t + (a.assetId === assetId ? BigInt(a.amount) : 0n), s), 0n);

export type Choice<C> = { readonly coins: readonly C[] } | { readonly missing: bigint } | { readonly spread: number };

/** The fewest coins that together hold `price` TROPHY, largest holdings first. */
export function chooseCoins<C extends Holding>(coins: readonly C[], trophy: string, price: bigint): Choice<C> {
  const held = (c: C) => unitsOf([c], trophy);
  const ranked = coins.filter((c) => held(c) > 0n).sort((a, b) => Number(held(b) - held(a)));
  const taken: C[] = [];
  let sum = 0n;
  for (const c of ranked) {
    if (sum >= price) break;
    taken.push(c);
    sum += held(c);
  }
  if (sum < price) return { missing: price - sum };
  return taken.length > MAX_BUYER_COINS ? { spread: taken.length } : { coins: taken };
}

export const blocked = (choice: Choice<unknown>): string | null =>
  "missing" in choice ? `${choice.missing} TROPHY missing`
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
    choice: coins && chooseCoins(coins, trophy, k.price),
  }));
}

export type ForgeState = { readonly kind: "open"; readonly coins: readonly Coin[] } | { readonly kind: "busy" | "closed" };

const frozen = (c: Coin) => c.isUnrolled;
// A minute's margin, so a forge built now still clears the floor when the operator checks it.
const usable = (gear: GearSection, c: Coin, now: number) =>
  isForgeCoin(gear, c) && !c.isSpent && !frozen(c) && c.arkTxId === "" && (c.expiresAt === undefined || c.expiresAt - now > FORGE_FLOOR + 60);

/** Open while a Forge coin can be spent now; closed once every unspent GEAR_CTRL coin is frozen; busy otherwise, a forge in flight included. */
export function forgeState(gear: GearSection, listed: readonly Coin[], now: number): ForgeState {
  const coins = listed.filter((c) => usable(gear, c, now));
  if (coins.length) return { kind: "open", coins };
  const unspent = listed.filter((c) => !c.isSpent);
  return { kind: unspent.length > 0 && unspent.every(frozen) ? "closed" : "busy" };
}

export async function readForge(world: World, now: number): Promise<ForgeState> {
  const { gear, operator } = world.manifest;
  if (!gear) throw new Error(NO_FORGE);
  const spendable = forgeState(gear, await holders(operator, gear.ctrl), now);
  // The spendable listing leaves frozen coins out, so only the full one tells busy from closed.
  // ponytail: the full listing holds every Forge coin ever spent; an index of live GEAR_CTRL holders replaces it.
  return spendable.kind === "open" ? spendable : forgeState(gear, await holders(operator, gear.ctrl, "any"), now);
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
