import { hex } from "@scure/base";
import { ArkAddress, Extension, asset, type Wallet } from "@arkade-os/sdk";
import type { Spend } from "./actions.ts";
import { MAX_DUEL, POOL_COINS, POOL_SATS } from "./duel.ts";
import { CARRIER } from "./kernel.ts";
import { coin, type Coin } from "./ledger.ts";
import { validateBreedPrice, validatePoolWindow, validateRenewWindow, validateStockWindow, type Manifest, type WildsSection } from "./manifest.ts";
import { SIG, spend, type Signer } from "./tx.ts";
import { MAX_HUNT } from "./wilds.ts";
import { connect, instantiate, openWorld, programsOf, type Deps, type World } from "./world.ts";

export interface LanePlan {
  readonly seqSupply: bigint;
  readonly gen0: bigint;
  readonly treasury: Uint8Array;
  readonly price: bigint;
  readonly breedPrice?: bigint;
}

export const VAULT_SATS = 2_000n;
export const BREED_PRICE = 5_000n;

/**
 * Issues HERO_CTRL, SEQ and GEN0 onto one GenesisVault coin per lane (outputs 0..n-1) and HERO under
 * HERO_CTRL, one unit to the wallet's change. Spends every coin of `wallet`: it must hold no assets.
 */
export async function issueGenesis(deps: Deps, wallet: Wallet, publisher: Uint8Array, lanes: readonly LanePlan[]): Promise<string> {
  const vault = (await connect(deps)).contract(programsOf(deps).vault, { publisherKey: publisher }).pkScript;
  const inputs = await wallet.getSpendableVtxos();
  const total = inputs.reduce((s, c) => s + BigInt(c.value), 0n);
  const change = lanes.length;
  const { AssetGroup, AssetRef, AssetOutput, Packet } = asset;
  const issue = (ctrl: number | null, outs: [number, bigint][]) =>
    AssetGroup.create(null, ctrl === null ? null : AssetRef.fromGroupIndex(ctrl), [], outs.map(([v, n]) => AssetOutput.create(v, n)), []);
  const groups = [
    issue(null, lanes.map((_, i) => [i, 1n])),
    issue(null, lanes.map((l, i) => [i, l.seqSupply])),
    issue(null, lanes.map((l, i) => [i, l.gen0])),
    issue(0, [[change, 1n]]),
  ];
  const outputs = [
    ...lanes.map(() => ({ script: vault, amount: VAULT_SATS })),
    { script: ArkAddress.decode(await wallet.getAddress()).pkScript, amount: total - VAULT_SATS * BigInt(lanes.length) },
    Extension.create([Packet.create(groups)]).txOut(),
  ];
  return (await wallet.buildAndSubmitOffchainTx(inputs, outputs)).arkTxid;
}

/**
 * The manifest of a genesis, lane k taking `lanes[k]`, with each lane script computed. The default pool
 * window gives the publisher an hour to renew a pool coin before it stops serving the longest duel.
 */
export async function planManifest(deps: Deps, operator: string, genesis: string, publisher: Uint8Array, lanes: readonly LanePlan[], renewWindow: number, wilds: WildsSection, poolWindow = renewWindow + MAX_DUEL + 3_600, deathMatchWindow = poolWindow): Promise<Manifest> {
  const info = await deps.operator.getInfo();
  const base: Manifest = {
    network: info.network, operator, signer: info.signerPubkey, genesis, publisher: hex.encode(publisher), renewWindow,
    lanes: lanes.map((l, i) => ({
      id: BigInt(i), seqSupply: l.seqSupply, treasury: hex.encode(l.treasury), price: l.price, script: "",
      breedPrice: validateBreedPrice(l.breedPrice ?? BREED_PRICE),
    })),
    wilds,
    duel: { poolWindow: validatePoolWindow(poolWindow, renewWindow) },
    deathMatch: { poolWindow: validatePoolWindow(deathMatchWindow, renewWindow, "manifest.deathMatch.poolWindow") },
  };
  const world = await instantiate(base, deps);
  return { ...base, lanes: base.lanes.map((l) => ({ ...l, script: hex.encode(world.lane(l.id).pkScript) })) };
}

export const bindVault = (world: World, vault: Coin, script: Uint8Array, sign: Signer): Spend => ({
  legs: [{ coin: vault, contract: world.vault, fn: "bind", args: [script.slice(2), SIG], signer: sign }],
  spec: {
    outputs: [{ script, amount: BigInt(vault.value) }],
    assets: vault.assets.map((a) => ({ assetId: a.assetId, inputs: [{ vin: 0, amount: BigInt(a.amount) }], outputs: [{ vout: 0, amount: BigInt(a.amount) }] })),
  },
});

export interface StockPlan {
  readonly coins: number;
  readonly sats: bigint;
  readonly trophy: bigint;
}

/** A stock coin's sats: a carrier for each win its TROPHY can pay (each pays at least 3) and the carrier it keeps. */
export const stockSats = (trophy: bigint): bigint => CARRIER * (trophy / 3n + 1n);

export const STOCK: StockPlan = { coins: 2, sats: stockSats(100n), trophy: 100n };

function checkStock(plan: StockPlan): StockPlan {
  const least = stockSats(plan.trophy);
  if (plan.sats < least) throw new RangeError(`stock: a coin with ${plan.trophy} TROPHY needs at least ${least} sats, ${CARRIER} for each win it can pay and ${CARRIER} it keeps`);
  return plan;
}

/** Issues `units` of a fresh asset with no control asset from `wallet`; returns its asset id once the indexer lists it. */
export async function issueTrophy(operator: string, wallet: Wallet, units: bigint): Promise<string> {
  const { arkTxId, assetId } = await wallet.assetManager.issue({ amount: units });
  await coin(operator, arkTxId, 0);
  return assetId;
}

/** One coin at the Wilds script per stock coin, each with `sats` and `trophy` units; returns them once listed. */
export async function fundStock(world: World, wallet: Wallet, plan: StockPlan): Promise<Coin[]> {
  checkStock(plan);
  const { address } = world.wilds;
  const assets = [{ assetId: world.manifest.wilds.trophy, amount: plan.trophy }];
  const recipients = Array.from({ length: plan.coins }, () => ({ address, amount: Number(plan.sats), assets }));
  const [first, ...rest] = recipients;
  if (!first) throw new Error("no stock coins to fund");
  // ponytail: one transaction funds every stock coin, so the operator's transaction weight caps the count; split the sends for a larger stock.
  const txid = await wallet.send({ recipients: [first, ...rest] });
  const coins = await Promise.all(recipients.map((_, vout) => coin(world.manifest.operator, txid, vout)));
  const script = hex.encode(world.wilds.pkScript);
  if (coins.some((c) => c.script !== script)) throw new Error(`${txid}: a stock output is not at the Wilds script`);
  return coins;
}

/** Genesis, each vault bound to its lane, TROPHY issued, the stock and the Duel and DeathMatch pools funded; returns once the indexer lists every coin. */
export async function createWorld(deps: Deps, o: {
  operator: string; wallet: Wallet; publisher: { key: Uint8Array; sign: Signer }; lanes: readonly LanePlan[]; renewWindow: number;
  stock?: Partial<StockPlan>; stockWindow?: number;
  duel?: { poolWindow?: number; coins?: number; sats?: bigint };
  deathMatch?: { poolWindow?: number; coins?: number; sats?: bigint };
}): Promise<Manifest> {
  validateRenewWindow(o.renewWindow);
  const stock = checkStock({ ...STOCK, sats: stockSats(o.stock?.trophy ?? STOCK.trophy), ...o.stock });
  const stockWindow = validateStockWindow(o.stockWindow ?? o.renewWindow + 2 * MAX_HUNT, o.renewWindow);
  const genesis = await issueGenesis(deps, o.wallet, o.publisher.key, o.lanes);
  await coin(o.operator, genesis, o.lanes.length);
  const trophy = await issueTrophy(o.operator, o.wallet, stock.trophy * BigInt(stock.coins));
  const manifest = await planManifest(deps, o.operator, genesis, o.publisher.key, o.lanes, o.renewWindow, { trophy, stockWindow }, o.duel?.poolWindow, o.deathMatch?.poolWindow);
  const world = await openWorld(manifest, deps);
  for (const l of manifest.lanes) {
    const vault = await coin(o.operator, genesis, Number(l.id));
    const { legs, spec } = bindVault(world, vault, world.lane(l.id).pkScript, o.publisher.sign);
    await coin(o.operator, (await spend(world, legs, spec)).arkTxid, 0);
  }
  await fundStock(world, o.wallet, stock);
  const coins = o.duel?.coins ?? POOL_COINS;
  if (coins > 0) {
    const pool = { address: world.duel.address, amount: Number(o.duel?.sats ?? POOL_SATS) };
    const txid = await o.wallet.send(pool, ...Array.from({ length: coins - 1 }, () => pool));
    for (let vout = 0; vout < coins; vout++) await coin(o.operator, txid, vout);
  }
  const matchCoins = o.deathMatch?.coins ?? POOL_COINS;
  if (matchCoins > 0) {
    const pool = { address: world.deathMatch.address, amount: Number(o.deathMatch?.sats ?? POOL_SATS) };
    const txid = await o.wallet.send(pool, ...Array.from({ length: matchCoins - 1 }, () => pool));
    for (let vout = 0; vout < matchCoins; vout++) await coin(o.operator, txid, vout);
  }
  return manifest;
}
