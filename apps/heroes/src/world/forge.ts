import { base64, hex } from "@scure/base";
import { tapLeafHash } from "@scure/btc-signer/payment.js";
import {
  PrevArkTxField, Transaction, asset, assertSubmittedArkTxid, decodeTapscript, getArkPsbtFields, matchServerCheckpoints,
  scriptFromTapLeafScript, toXOnly, verifyTapscriptSignatures, type ExtendedVirtualCoin, type Identity,
} from "@arkade-os/sdk";
import type { Renewal } from "./actions.ts";
import { CARRIER } from "./kernel.ts";
import { assetsAt, held, holders, type Coin } from "./ledger.ts";
import type { GearSection } from "./manifest.ts";
import type { Signer, Spec } from "./tx.ts";
import type { Contract, World } from "./world.ts";

/** Forge coins per world, each holding one GEAR_CTRL unit. */
export const FORGE_COINS = 2;
export const FORGE_SATS = CARRIER;

/** Coins a forge takes beside the Forge coin: its script allows eight inputs. */
export const MAX_BUYER_COINS = 7;

/** Asset groups a forge may move, as `forge.ark` has it: GEAR_CTRL, the item and every kind the buyer's coins hold. */
export const MAX_GROUPS = 8;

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

/** Each buyer coin as the transaction that paid it holds it: the sats, the script and the units of every asset at that output. */
function checkCoins(f: Forging, arkTx: Transaction): void {
  f.coins.forEach((c, i) => {
    const at = `${c.txid}:${c.vout}`;
    const [raw] = getArkPsbtFields(arkTx, i + 1, PrevArkTxField);
    if (!raw) throw new Error(`${at}: its own transaction is not attached to input ${i + 1}`);
    const prev = Transaction.fromRaw(raw, { allowUnknownOutputs: true, allowUnknownInputs: true, disableScriptCheck: true });
    if (prev.id !== c.txid) throw new Error(`${at}: input ${i + 1} carries transaction ${prev.id} instead`);
    const out = c.vout < prev.outputsLength ? prev.getOutput(c.vout) : undefined;
    if (!out?.script || hex.encode(out.script) !== c.script || out.amount !== BigInt(c.value)) {
      throw new Error(`${at}: its own transaction does not hold ${c.value} sat at this coin's script`);
    }
    const paid = assetsAt(prev, c.vout), listed = new Map((c.assets ?? []).map((a) => [a.assetId, BigInt(a.amount)]));
    for (const id of new Set([...paid.keys(), ...listed.keys()])) {
      const [was, says] = [paid.get(id) ?? 0n, listed.get(id) ?? 0n];
      if (was !== says) throw new Error(`${at}: its own transaction holds ${was} units of ${id}, not the ${says} listed`);
    }
  });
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
  const built = await b.build();
  checkCoins(f, built.arkTx);
  return built;
}

const b64 = (tx: Transaction) => base64.encode(tx.toPSBT());

/** The keys input `i`'s leaf names, x-only, and the leaf script they are named in. */
export function leafKeys(ours: Transaction, i: number): { script: Uint8Array; keys: string[] } {
  const leaf = ours.getInput(i).tapLeafScript?.[0];
  if (!leaf) throw new Error(`input ${i} spends no leaf`);
  const script = scriptFromTapLeafScript(leaf);
  const { pubkeys } = decodeTapscript(script).params as { pubkeys: Uint8Array[] };
  return { script, keys: pubkeys.map((k) => hex.encode(toXOnly(k, "leaf key"))) };
}

/** Throws unless input `i` of `ours`, carrying the signatures the answer gives it, is signed by every key its leaf names. */
export function signedOnLeaf(theirs: Transaction, ours: Transaction, i: number, what: string): Transaction {
  const { script, keys } = leafKeys(ours, i);
  const hash = tapLeafHash(script);
  const sigs = theirs.getInput(i).tapScriptSig?.filter(([key]) =>
    hex.encode(key.leafHash) === hex.encode(hash) && keys.includes(hex.encode(key.pubKey)));
  if (!sigs?.length) throw new Error(`${what} carries no signature, and its leaf names ${keys.length}`);
  const carried = ours.clone();
  carried.updateInput(i, { tapScriptSig: sigs }, true);
  try {
    verifyTapscriptSignatures(carried, i, keys, undefined, undefined, hash);
  } catch (e) {
    throw new Error(`${what} lacks a signature its leaf names: ${e instanceof Error ? e.message : String(e)}`);
  }
  return carried;
}

export interface Signed {
  readonly arkTxid: string;
  /** The operator's final transaction, every input signed by every key its leaf names. */
  readonly finalArkTx: string;
  /** The checkpoints to finalize with: the buyer's signed, the Forge's as the operator returned it. */
  readonly checkpoints: readonly string[];
}

/**
 * Submits the forge, checks the operator's answer, then signs the buyer's checkpoints; the caller finalizes.
 * The answer must name this ark txid, carry a final transaction signed on every input's leaf, return only
 * checkpoints built here, and have signed the Forge's own checkpoint on its leaf.
 */
export async function signForge(world: World, f: Forging, identity: Pick<Identity, "sign">): Promise<Signed> {
  const { arkTx, checkpoints } = await buildForge(world, f);
  const buyer = f.coins.map((_, i) => i + 1);
  const signed = await identity.sign(arkTx, buyer);
  const res = await world.operator.submitTx(b64(signed), checkpoints.map(b64));
  assertSubmittedArkTxid(res, signed, "operator");
  if (res.finalArkTx === undefined) throw new Error("the operator's answer carries no final transaction");
  const final = Transaction.fromPSBT(base64.decode(res.finalArkTx));
  for (let i = 0; i < arkTx.inputsLength; i++) signedOnLeaf(final, arkTx, i, `the operator's final transaction: input ${i}`);
  const matched = matchServerCheckpoints([...res.signedCheckpointTxs], [...checkpoints], "the operator's answer");
  const mine = new Set(buyer.map((i) => checkpoints[i]!.id));
  matched.forEach(({ server, local }, i) => {
    if (!mine.has(local.id)) signedOnLeaf(server, local, 0, `the operator's checkpoint ${i}`);
  });
  const out = await Promise.all(matched.map(async ({ server, local }, i) =>
    (mine.has(local.id) ? b64(await identity.sign(server, [0])) : res.signedCheckpointTxs[i]!)));
  return { arkTxid: res.arkTxid, finalArkTx: res.finalArkTx, checkpoints: out };
}

/** Forges one item: `identity` signs the buyer's inputs and, once the operator's answer is signed on every input, their checkpoints. */
export async function forgeItem(world: World, f: Forging, identity: Pick<Identity, "sign">): Promise<Signed> {
  const s = await signForge(world, f, identity);
  await world.operator.finalizeTx(s.arkTxid, [...s.checkpoints]);
  return s;
}

export const renewForge = (contract: Contract, coin: Coin, sign: Signer): Renewal => ({
  legs: [{ coin, contract, fn: "renew", signer: sign }],
});
