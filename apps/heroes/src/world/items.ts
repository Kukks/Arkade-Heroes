import { hex } from "@scure/base";
import { asset } from "@arkade-os/sdk";
import itemOfferArtifact from "../../contracts/artifacts/item_offer.json" with { type: "json" };
import type { Spend } from "./actions.ts";
import { p2tr } from "./address.ts";
import { CARRIER } from "./kernel.ts";
import type { Coin } from "./ledger.ts";
import { SIG, type Signer, type Spec } from "./tx.ts";
import { assetArg, program, type Contract, type World } from "./world.ts";

const ITEM_OFFER = program(itemOfferArtifact);

/** The asset of a side that moves sats only: a bid's `giveAsset`, or the `wantAsset` of an ask for sats. */
export const NO_ASSET = "00".repeat(34);
export const ITEM_FLOOR = 7_200;
const SLACK = 60;
export const MAX_UNITS = (1n << 53n) - 1n;
const MAX_SATS = 2_100_000_000_000_000n;
const MAX_TIME = (1n << 32n) - 1n;

/** An ItemOffer's constructor values: with `giveAmount > 0` an ask, with `0` a bid of the coin's sats. */
export interface ItemTerms {
  readonly giveAsset: string;
  readonly giveAmount: bigint;
  readonly wantAsset: string;
  readonly wantAmount: bigint;
  readonly wantValue: bigint;
  readonly makerKey: Uint8Array;
  readonly makerProgram: Uint8Array;
  readonly notAfter: bigint;
}

export interface ItemCoin {
  readonly coin: Pick<Coin, "txid" | "vout" | "value" | "script" | "expiresAt" | "assets">;
  readonly terms: ItemTerms;
}

const canonical = (id: string) => {
  try {
    return asset.AssetId.fromString(id).toString() === id;
  } catch {
    return false;
  }
};
const side = (id: string, amount: bigint) => (id === NO_ASSET ? amount === 0n : canonical(id) && amount > 0n && amount <= MAX_UNITS);

/** Why the page neither funds nor fills these terms, as a fixed text, or undefined. */
export function itemTermsRefusal(t: ItemTerms): string | undefined {
  if (!side(t.giveAsset, t.giveAmount)) return "giveAsset and giveAmount: units of one asset, or no asset and 0";
  if (!side(t.wantAsset, t.wantAmount)) return "wantAsset and wantAmount: units of one asset, or no asset and 0";
  if (t.giveAmount === 0n && t.wantAmount === 0n) return "an item offer gives or wants units";
  if (t.giveAsset === t.wantAsset) return "an item offer does not give and want one asset";
  if (t.wantValue < CARRIER || t.wantValue > MAX_SATS) return "wantValue: from the carrier to 21 million bitcoin, in sats";
  if (t.makerKey.length !== 32 || t.makerProgram.length !== 32) return "makerKey and makerProgram: 32 bytes each";
  if (t.notAfter < 1n || t.notAfter > MAX_TIME) return "notAfter: a time in seconds that fits four bytes";
  return undefined;
}

const argOf = (id: string) => (id === NO_ASSET ? { txid: new Uint8Array(32), gidx: 0n } : assetArg(id));

export function itemOffer(world: World, t: ItemTerms): Contract {
  const refused = itemTermsRefusal(t);
  if (refused) throw new RangeError(refused);
  return world.client.contract(ITEM_OFFER, {
    giveAsset: argOf(t.giveAsset), giveAmount: t.giveAmount, wantAsset: argOf(t.wantAsset), wantAmount: t.wantAmount,
    wantValue: t.wantValue, makerKey: t.makerKey, makerProgram: t.makerProgram, notAfter: t.notAfter,
  });
}

/** What the maker's wallet sends: `value` sats with exactly the units the offer gives, so no surplus waits for a taker. */
export function itemFunding(world: World, t: ItemTerms, value: bigint) {
  if (value < CARRIER) throw new RangeError("an item offer coin holds at least the carrier");
  return { address: itemOffer(world, t).address, amount: value, assets: t.giveAmount > 0n ? [{ assetId: t.giveAsset, amount: t.giveAmount }] : [] };
}

/** The offer that fills `offer`, whose coin holds `value` sats: the taker's, with the value its own coin must hold. */
export const mirror = (offer: ItemTerms, value: bigint, taker: { key: Uint8Array; program: Uint8Array; notAfter: bigint }): { terms: ItemTerms; value: bigint } => ({
  terms: {
    giveAsset: offer.wantAsset, giveAmount: offer.wantAmount, wantAsset: offer.giveAsset, wantAmount: offer.giveAmount,
    wantValue: value, makerKey: taker.key, makerProgram: taker.program, notAfter: taker.notAfter,
  },
  value: offer.wantValue,
});

export const holds = (c: Pick<Coin, "assets">, t: Pick<ItemTerms, "giveAsset" | "giveAmount">): boolean =>
  t.giveAmount === 0n ? c.assets.length === 0 : c.assets.length === 1 && c.assets[0]!.assetId === t.giveAsset && BigInt(c.assets[0]!.amount) === t.giveAmount;

export const itemLapsed = (t: Pick<ItemTerms, "notAfter">, nowSeconds: number): boolean => t.notAfter - BigInt(nowSeconds) <= BigInt(SLACK);

/** A coin the page neither fills nor lists: within ITEM_FLOOR and a minute of expiry, of unknown expiry, or its offer a minute from notAfter. */
export const itemNearFloor = (c: Pick<Coin, "expiresAt">, t: Pick<ItemTerms, "notAfter">, nowSeconds: number): boolean =>
  c.expiresAt === undefined || c.expiresAt - nowSeconds <= ITEM_FLOOR + SLACK || itemLapsed(t, nowSeconds);

/** Two crossed offers at inputs 0 and 1, each maker paid exactly what it wants at the output of its own index. */
export function fillSpec(a: ItemTerms, b: ItemTerms): Spec {
  if (a.giveAsset !== b.wantAsset || a.giveAmount !== b.wantAmount || b.giveAsset !== a.wantAsset || b.giveAmount !== a.wantAmount) {
    throw new Error("the offers do not cross: each must give what the other wants");
  }
  if (hex.encode(a.makerProgram) === hex.encode(b.makerProgram)) throw new Error("both offers pay one program");
  const moved = (t: ItemTerms, vin: number) =>
    t.giveAmount > 0n ? [{ assetId: t.giveAsset, inputs: [{ vin, amount: t.giveAmount }], outputs: [{ vout: 1 - vin, amount: t.giveAmount }] }] : [];
  return {
    outputs: [{ script: p2tr(a.makerProgram), amount: a.wantValue }, { script: p2tr(b.makerProgram), amount: b.wantValue }],
    assets: [...moved(a, 0), ...moved(b, 1)],
  };
}

/** The page's only fill: two item offer coins and nothing else, their sats spent exactly on what the offers want. */
export function fillItems(world: World, a: ItemCoin, b: ItemCoin, nowSeconds = Math.floor(Date.now() / 1000)): Spend {
  const spec = fillSpec(a.terms, b.terms);
  if (BigInt(a.coin.value) + BigInt(b.coin.value) !== a.terms.wantValue + b.terms.wantValue) throw new Error("the coins' sats are not the sats the offers want");
  const legs = [a, b].map(({ coin, terms }) => {
    const contract = itemOffer(world, terms);
    if (coin.script !== hex.encode(contract.pkScript)) throw new Error(`${coin.txid}:${coin.vout} is not at its offer's address`);
    if (!holds(coin, terms)) throw new Error(`${coin.txid}:${coin.vout} holds other units than its offer gives`);
    if (itemNearFloor(coin, terms, nowSeconds)) throw new Error(`${coin.txid}:${coin.vout} is too near expiry to fill`);
    return { coin, contract, fn: "fill" };
  });
  return { legs, spec };
}

/** Takes an offer coin back whole to its maker's program, every unit it holds with it. */
export const cancelItemOffer = (world: World, { coin, terms }: ItemCoin, sign: Signer): Spend => ({
  legs: [{ coin, contract: itemOffer(world, terms), fn: "cancel", args: [SIG], signer: sign }],
  spec: {
    outputs: [{ script: p2tr(terms.makerProgram), amount: BigInt(coin.value) }],
    assets: coin.assets.map(({ assetId, amount }) => ({ assetId, inputs: [{ vin: 0, amount: BigInt(amount) }], outputs: [{ vout: 0, amount: BigInt(amount) }] })),
  },
});

export const ITEM_FIELDS = ["giveAsset", "giveAmount", "wantAsset", "wantAmount", "wantValue", "makerKey", "makerProgram", "notAfter"] as const;
export type ItemTermsJson = Record<(typeof ITEM_FIELDS)[number], string>;

export const itemTermsJson = (t: ItemTerms): ItemTermsJson => ({
  giveAsset: t.giveAsset, giveAmount: t.giveAmount.toString(), wantAsset: t.wantAsset, wantAmount: t.wantAmount.toString(),
  wantValue: t.wantValue.toString(), makerKey: hex.encode(t.makerKey), makerProgram: hex.encode(t.makerProgram), notAfter: t.notAfter.toString(),
});

const DECIMAL = /^(0|[1-9][0-9]{0,19})$/;
const BYTES32 = /^[0-9a-f]{64}$/;
const ID = /^[0-9a-f]{68}$/;

/** Terms from `itemTermsJson`'s strings, or a fixed text naming why not. */
export function decodeItemTerms(o: Readonly<Record<string, unknown>>): ItemTerms | string {
  for (const f of ITEM_FIELDS) if (typeof o[f] !== "string") return `${f}: not a string`;
  const s = o as ItemTermsJson;
  for (const f of ["giveAsset", "wantAsset"] as const) if (!ID.test(s[f])) return `${f}: not 34 bytes of lowercase hex`;
  for (const f of ["giveAmount", "wantAmount", "wantValue", "notAfter"] as const) if (!DECIMAL.test(s[f])) return `${f}: not a decimal integer string`;
  for (const f of ["makerKey", "makerProgram"] as const) if (!BYTES32.test(s[f])) return `${f}: not 32 bytes of lowercase hex`;
  const t: ItemTerms = {
    giveAsset: s.giveAsset, giveAmount: BigInt(s.giveAmount), wantAsset: s.wantAsset, wantAmount: BigInt(s.wantAmount),
    wantValue: BigInt(s.wantValue), makerKey: hex.decode(s.makerKey), makerProgram: hex.decode(s.makerProgram), notAfter: BigInt(s.notAfter),
  };
  return itemTermsRefusal(t) ?? t;
}
