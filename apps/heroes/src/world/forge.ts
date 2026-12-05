import { base64 } from "@scure/base";
import { Transaction, asset, assertSubmittedArkTxid, type ExtendedVirtualCoin, type Identity } from "@arkade-os/sdk";
import type { Renewal } from "./actions.ts";
import { CARRIER } from "./kernel.ts";
import { held, holders, type Coin } from "./ledger.ts";
import type { GearSection } from "./manifest.ts";
import type { Signer, Spec } from "./tx.ts";
import type { Contract, World } from "./world.ts";

/** Forge coins per world, each holding one GEAR_CTRL unit. */
export const FORGE_COINS = 2;
export const FORGE_SATS = CARRIER;

/** Coins a forge takes beside the Forge coin: its script allows eight inputs. */
export const MAX_BUYER_COINS = 7;

/** Kind `kind` of the catalog is group `kind` of the gear genesis. */
export const kindId = (gear: Pick<GearSection, "txid">, kind: number): string => asset.AssetId.create(gear.txid, kind).toString();

export interface Item {
  readonly kind: number;
  readonly name: string;
  readonly units: bigint;
}

type Holding = { readonly assets?: readonly { readonly assetId: string; readonly amount: string | bigint }[] };

/** The catalog items a coin holds, a ledger coin or a wallet's. */
export function itemsOf(gear: GearSection, c: Holding): Item[] {
  const units = (id: string) => (c.assets ?? []).reduce((s, a) => s + (a.assetId === id ? BigInt(a.amount) : 0n), 0n);
  return gear.kinds.flatMap((k, i) => {
    const n = units(kindId(gear, i + 1));
    return n > 0n ? [{ kind: i + 1, name: k.name, units: n }] : [];
  });
}

function forgeOf(world: World): { gear: GearSection; forge: Contract } {
  const { gear } = world.manifest;
  if (!gear || !world.forge) throw new Error("this world has no Forge");
  return { gear, forge: world.forge };
}

export const isForgeCoin = (gear: GearSection, c: Coin): boolean => c.script === gear.script && c.assets.length === 1 && held(c, gear.ctrl) === 1n;

/** The world's Forge coins, each holding its GEAR_CTRL unit and nothing else. */
export async function forgeCoins(world: World): Promise<Coin[]> {
  const { gear } = forgeOf(world);
  return (await holders(world.manifest.operator, gear.ctrl)).filter((c) => isForgeCoin(gear, c));
}

export interface Forging {
  readonly forge: Coin;
  readonly kind: number;
  /** The buyer's coins: together they hold the kind's price in TROPHY. */
  readonly coins: readonly ExtendedVirtualCoin[];
  /** Takes the item, every sat of the buyer's coins and every unit they hold that the forge does not burn. */
  readonly to: Uint8Array;
}

/** The Forge continues at output 0; output 1 takes the rest. */
export function forgeSpec(world: World, f: Forging): Spec {
  const { gear, forge } = forgeOf(world);
  const kind = Number.isInteger(f.kind) ? gear.kinds[f.kind - 1] : undefined;
  if (!kind) throw new RangeError(`kind ${f.kind}: the catalog has kinds 1 to ${gear.kinds.length}`);
  if (!isForgeCoin(gear, f.forge)) throw new Error(`${f.forge.txid}:${f.forge.vout} is not a Forge coin of this world`);
  if (f.coins.length < 1 || f.coins.length > MAX_BUYER_COINS) throw new RangeError(`a forge takes 1 to ${MAX_BUYER_COINS} of the buyer's coins, not ${f.coins.length}`);
  const item = kindId(gear, f.kind), trophy = world.manifest.wilds.trophy;
  const ins = new Map<string, { vin: number; amount: bigint }[]>([[item, []]]);
  f.coins.forEach((c, i) => (c.assets ?? []).forEach((a) => ins.set(a.assetId, [...(ins.get(a.assetId) ?? []), { vin: i + 1, amount: BigInt(a.amount) }])));
  if (ins.has(gear.ctrl)) throw new Error("a buyer's coin holds GEAR_CTRL");
  const sum = (id: string) => (ins.get(id) ?? []).reduce((s, x) => s + x.amount, 0n);
  if (sum(trophy) < kind.price) throw new RangeError(`${kind.name} costs ${kind.price} TROPHY; the coins hold ${sum(trophy)}`);
  const left = (id: string) => sum(id) + (id === item ? 1n : 0n) - (id === trophy ? kind.price : 0n);
  return {
    outputs: [
      { script: forge.pkScript, amount: BigInt(f.forge.value) },
      { script: f.to, amount: f.coins.reduce((s, c) => s + BigInt(c.value), 0n) },
    ],
    assets: [
      { assetId: gear.ctrl, inputs: [{ vin: 0, amount: 1n }], outputs: [{ vout: 0, amount: 1n }] },
      ...[...ins].map(([assetId, inputs]) => ({ assetId, inputs, outputs: left(assetId) > 0n ? [{ vout: 1, amount: left(assetId) }] : [] })),
    ],
  };
}

/** The unsigned forge: input 0 is the Forge coin through `forge(kind)`, then the buyer's coins through their own leaf. */
export async function buildForge(world: World, f: Forging) {
  const spec = forgeSpec(world, f);
  const unlock = (forgeOf(world).forge.unlock as Record<string, (a: unknown) => never>).forge!;
  let b = world.client.transaction()
    .from({ txid: f.forge.txid, vout: f.forge.vout, value: f.forge.value, script: f.forge.script }, unlock({ arkadeScript: [BigInt(f.kind)] }))
    .fund(f.coins.map((c) => ({ ...c, tapLeafScript: c.forfeitTapLeafScript })))
    .to(spec.outputs.map((o) => ({ script: o.script, amount: o.amount })));
  for (const a of spec.assets ?? []) b = b.withAsset(a);
  return b.build();
}

const b64 = (tx: Transaction) => base64.encode(tx.toPSBT());

/** Forges one item: `identity` signs the buyer's inputs and, once the operator has signed, their checkpoints. */
export async function forgeItem(world: World, f: Forging, identity: Pick<Identity, "sign">): Promise<{ arkTxid: string; finalArkTx: string }> {
  const { arkTx, checkpoints } = await buildForge(world, f);
  const buyer = f.coins.map((_, i) => i + 1);
  const signed = await identity.sign(arkTx, buyer);
  const res = await world.operator.submitTx(b64(signed), checkpoints.map(b64));
  assertSubmittedArkTxid(res, signed, "operator");
  const theirs = new Set(buyer.map((i) => checkpoints[i]!.id));
  const final = await Promise.all(res.signedCheckpointTxs.map(async (s) => {
    const cp = Transaction.fromPSBT(base64.decode(s));
    return theirs.has(cp.id) ? b64(await identity.sign(cp, [0])) : s;
  }));
  await world.operator.finalizeTx(res.arkTxid, final);
  return { arkTxid: res.arkTxid, finalArkTx: res.finalArkTx };
}

export const renewForge = (world: World, coin: Coin, sign: Signer): Renewal => ({
  legs: [{ coin, contract: forgeOf(world).forge, fn: "renew", signer: sign }],
});
