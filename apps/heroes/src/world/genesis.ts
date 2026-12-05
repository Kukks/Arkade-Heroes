import { hex } from "@scure/base";
import { ArkAddress, Extension, asset, type Wallet } from "@arkade-os/sdk";
import { FIRST_DUEL_ROUND_CAP } from "../engine/duel.ts";
import type { Spend } from "./actions.ts";
import { MAX_DUEL, POOL_COINS, POOL_SATS } from "./duel.ts";
import { FORGE_COINS, FORGE_SATS } from "./forge.ts";
import { CARRIER } from "./kernel.ts";
import { coin, type Coin } from "./ledger.ts";
import { GEAR_KINDS, validateBreedPrice, validatePoolWindow, validateRenewWindow, validateStockWindow, type GearKind, type GearSection, type Manifest, type ModulePool, type WildsSection } from "./manifest.ts";
import { SIG, spend, type Signer } from "./tx.ts";
import { MAX_HUNT } from "./wilds.ts";
import { connect, forgeContract, instantiate, openWorld, programsOf, served, type Deps, type ModuleKind, type World } from "./world.ts";

export interface LanePlan {
  readonly seqSupply: bigint;
  readonly gen0: bigint;
  readonly treasury: Uint8Array;
  readonly price: bigint;
  readonly breedPrice?: bigint;
}

export const VAULT_SATS = 2_000n;
export const BREED_PRICE = 5_000n;

const { AssetGroup, AssetId, AssetInput, AssetRef, AssetOutput, Packet } = asset;
const issue = (ctrl: number | null, outs: [number, bigint][]) =>
  AssetGroup.create(null, ctrl === null ? null : AssetRef.fromGroupIndex(ctrl), [], outs.map(([v, n]) => AssetOutput.create(v, n)), []);

/**
 * Issues HERO_CTRL, SEQ and GEN0 onto one GenesisVault coin per lane (outputs 0..n-1) and HERO under
 * HERO_CTRL, one unit to the wallet's change. Spends every coin of `wallet`: it must hold no assets.
 */
export async function issueGenesis(deps: Deps, wallet: Wallet, publisher: Uint8Array, lanes: readonly LanePlan[]): Promise<string> {
  const vault = (await connect(deps)).contract(programsOf(deps).vault, { publisherKey: publisher }).pkScript;
  const inputs = await wallet.getSpendableVtxos();
  const total = inputs.reduce((s, c) => s + BigInt(c.value), 0n);
  const change = lanes.length;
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

/** The default catalog: kind k raises one fighter stat, as `equip` reads it; the names are page copy. */
export const CATALOG: readonly GearKind[] = [
  { name: "Iron Blade", price: 6n },
  { name: "Oak Ward", price: 6n },
  { name: "Swift Boots", price: 4n },
  { name: "Lucky Charm", price: 9n },
];

export type GearPlan = Omit<GearSection, "script">;

/**
 * Issues GEAR_CTRL onto FORGE_COINS coins at the world's Forge (outputs 0..) and kind k under it as group
 * k, one unit to the wallet's change. Spends every coin of `wallet`; any asset they hold goes to the change.
 */
export async function issueGear(deps: Deps, wallet: Wallet, publisher: Uint8Array, trophy: string, kinds: readonly GearKind[] = CATALOG): Promise<GearPlan> {
  if (kinds.length !== GEAR_KINDS) throw new RangeError(`gear: the Forge sells ${GEAR_KINDS} kinds, not ${kinds.length}`);
  const forge = forgeContract(await connect(deps), trophy, kinds.map((k) => k.price), publisher).pkScript;
  const inputs = await wallet.getSpendableVtxos();
  const total = inputs.reduce((s, c) => s + BigInt(c.value), 0n);
  const change = FORGE_COINS;
  const held = new Map<string, [number, bigint][]>();
  inputs.forEach((c, vin) => c.assets?.forEach((a) => held.set(a.assetId, [...(held.get(a.assetId) ?? []), [vin, BigInt(a.amount)]])));
  const groups = [
    issue(null, Array.from({ length: FORGE_COINS }, (_, i): [number, bigint] => [i, 1n])),
    ...kinds.map(() => issue(0, [[change, 1n]])),
    ...[...held].map(([id, ins]) => AssetGroup.create(AssetId.fromString(id), null, ins.map(([v, n]) => AssetInput.create(v, n)),
      [AssetOutput.create(change, ins.reduce((s, [, n]) => s + n, 0n))], [])),
  ];
  const outputs = [
    ...Array.from({ length: FORGE_COINS }, () => ({ script: forge, amount: FORGE_SATS })),
    { script: ArkAddress.decode(await wallet.getAddress()).pkScript, amount: total - FORGE_SATS * BigInt(FORGE_COINS) },
    Extension.create([Packet.create(groups)]).txOut(),
  ];
  const txid = (await wallet.buildAndSubmitOffchainTx(inputs, outputs)).arkTxid;
  return { txid, ctrl: AssetId.create(txid, 0).toString(), kinds };
}

/**
 * The manifest of a genesis, lane k taking `lanes[k]`, with each lane script computed and each kind's `.1` listed with its `pools` plan. The default pool
 * window gives the publisher an hour to renew a pool coin before it stops serving the longest duel.
 */
export async function planManifest(deps: Deps, operator: string, genesis: string, publisher: Uint8Array, lanes: readonly LanePlan[], renewWindow: number, wilds: WildsSection, poolWindow = renewWindow + MAX_DUEL + 3_600, deathMatchWindow = poolWindow, gear?: GearPlan, pools: Readonly<Record<ModuleKind, ModulePool>> = POOLS): Promise<Manifest> {
  const info = await deps.operator.getInfo();
  const base: Manifest = {
    network: info.network, operator, signer: info.signerPubkey, genesis, publisher: hex.encode(publisher), renewWindow,
    lanes: lanes.map((l, i) => ({
      id: BigInt(i), seqSupply: l.seqSupply, treasury: hex.encode(l.treasury), price: l.price, script: "",
      breedPrice: validateBreedPrice(l.breedPrice ?? BREED_PRICE),
    })),
    wilds,
    duel: { poolWindow: validatePoolWindow(poolWindow, renewWindow), roundCap: FIRST_DUEL_ROUND_CAP },
    deathMatch: { poolWindow: validatePoolWindow(deathMatchWindow, renewWindow, "manifest.deathMatch.poolWindow") },
    ...(gear && { gear: { ...gear, script: "" } }),
  };
  const world = await instantiate(base, deps);
  return {
    ...base, lanes: base.lanes.map((l) => ({ ...l, script: hex.encode(world.lane(l.id).pkScript) })),
    ...(gear && world.forge && { gear: { ...gear, script: hex.encode(world.forge.pkScript) } }),
    modules: served(world).map(({ id, kind, artifact, codeHash, args, script, status }) => ({ id, kind, artifact, codeHash, args, script, pool: pools[kind], status })),
  };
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

const POOLS: Readonly<Record<ModuleKind, ModulePool>> = {
  wilds: { coins: STOCK.coins, sats: STOCK.sats, trophy: STOCK.trophy },
  duel: { coins: POOL_COINS, sats: POOL_SATS },
  deathMatch: { coins: POOL_COINS, sats: POOL_SATS },
};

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

/** Genesis, each vault bound to its lane, TROPHY issued, with `gear` the catalog issued onto the Forge coins, the stock and the Duel and DeathMatch pools funded; returns once the indexer lists every coin. */
export async function createWorld(deps: Deps, o: {
  operator: string; wallet: Wallet; publisher: { key: Uint8Array; sign: Signer }; lanes: readonly LanePlan[]; renewWindow: number;
  stock?: Partial<StockPlan>; stockWindow?: number;
  duel?: { poolWindow?: number; coins?: number; sats?: bigint };
  deathMatch?: { poolWindow?: number; coins?: number; sats?: bigint };
  gear?: { kinds?: readonly GearKind[] };
}): Promise<Manifest> {
  validateRenewWindow(o.renewWindow);
  const stock = checkStock({ ...STOCK, sats: stockSats(o.stock?.trophy ?? STOCK.trophy), ...o.stock });
  const stockWindow = validateStockWindow(o.stockWindow ?? o.renewWindow + 2 * MAX_HUNT, o.renewWindow);
  const genesis = await issueGenesis(deps, o.wallet, o.publisher.key, o.lanes);
  await coin(o.operator, genesis, o.lanes.length);
  const trophy = await issueTrophy(o.operator, o.wallet, stock.trophy * BigInt(stock.coins));
  const gear = o.gear && (await issueGear(deps, o.wallet, o.publisher.key, trophy, o.gear.kinds));
  if (gear) await coin(o.operator, gear.txid, FORGE_COINS);
  const pools = {
    wilds: { coins: stock.coins, sats: stock.sats, trophy: stock.trophy },
    duel: { coins: o.duel?.coins ?? POOL_COINS, sats: o.duel?.sats ?? POOL_SATS },
    deathMatch: { coins: o.deathMatch?.coins ?? POOL_COINS, sats: o.deathMatch?.sats ?? POOL_SATS },
  };
  const manifest = await planManifest(deps, o.operator, genesis, o.publisher.key, o.lanes, o.renewWindow, { trophy, stockWindow }, o.duel?.poolWindow, o.deathMatch?.poolWindow, gear, pools);
  const world = await openWorld(manifest, deps);
  for (const l of manifest.lanes) {
    const vault = await coin(o.operator, genesis, Number(l.id));
    const { legs, spec } = bindVault(world, vault, world.lane(l.id).pkScript, o.publisher.sign);
    await coin(o.operator, (await spend(world, legs, spec)).arkTxid, 0);
  }
  await fundStock(world, o.wallet, stock);
  const coins = pools.duel.coins;
  if (coins > 0) {
    const pool = { address: world.duel.address, amount: Number(pools.duel.sats) };
    const txid = await o.wallet.send(pool, ...Array.from({ length: coins - 1 }, () => pool));
    for (let vout = 0; vout < coins; vout++) await coin(o.operator, txid, vout);
  }
  const matchCoins = pools.deathMatch.coins;
  if (matchCoins > 0) {
    const pool = { address: world.deathMatch.address, amount: Number(pools.deathMatch.sats) };
    const txid = await o.wallet.send(pool, ...Array.from({ length: matchCoins - 1 }, () => pool));
    for (let vout = 0; vout < matchCoins; vout++) await coin(o.operator, txid, vout);
  }
  return manifest;
}
