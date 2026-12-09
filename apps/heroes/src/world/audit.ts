import { hex } from "@scure/base";
import { tapLeafHash } from "@scure/btc-signer/payment.js";
import { Extension, arkade, asset, verifyTapscriptSignatures, type Transaction } from "@arkade-os/sdk";
import { pending } from "@arkade/keeper";
import { FORGE_COINS, isForgeCoin } from "./forge.ts";
import { BASE, LANE_STRIDE, serialOf } from "./kernel.ts";
import { coinAt, coinsAt, coinsOf, held, holders, unitsAt, virtualTx, type Coin } from "./ledger.ts";
import { GEAR_KINDS, type GearSection } from "./manifest.ts";
import { sourceOf, type World } from "./world.ts";

const CHECKS = [
  "1 genesis issues HERO_CTRL, SEQ, GEN0 and HERO under HERO_CTRL below BASE",
  "2 every genesis HERO_CTRL output sits at GenesisVault(publisher)",
  "3 every vault is spent to a lane of the manifest",
  "4 every unspent HERO_CTRL coin sits at a lane, one per lane",
  "5 TROPHY is a fresh issuance with no control asset in the transaction its id names",
  "6 the gear genesis issues GEAR_CTRL, one unit on each Forge coin, and one unit of each kind under it, nothing else",
  "7 every unspent GEAR_CTRL coin is a Forge coin holding one unit",
  "8 each source passes checks 1 to 4, with disjoint HERO assets, world ids and serial ranges",
] as const;

function check(ok: boolean, n: 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8, why: string): asserts ok {
  if (!ok) throw new Error(`audit failed: ${CHECKS[n - 1]}: ${why}`);
}

// A plain Error still, so the page shows its check's name.
function placed(ok: boolean, n: 4 | 7, why: string): asserts ok {
  if (!ok) throw Object.assign(new Error(`audit failed: ${CHECKS[n - 1]}: ${why}`), { stray: true });
}

/** True for a live check that found a control unit outside the lanes or the Forge, or more than one at one of them; false for one that could not locate a unit. */
export const isStray = (e: unknown): boolean => e instanceof Error && (e as { stray?: unknown }).stray === true;

const outpoint = (c: Pick<Coin, "txid" | "vout">) => `${c.txid}:${c.vout}`;
const OUTPOINT = /^[0-9a-f]{64}:\d{1,10}$/;

/** The input of `tx` that spends `txid:vout` through its checkpoint, or -1. */
async function spending(url: string, tx: Transaction, txid: string, vout: number): Promise<number> {
  for (let i = 0; i < tx.inputsLength; i++) {
    const prev = (await virtualTx(url, hex.encode(tx.getInput(i).txid!))).getInput(0);
    if (hex.encode(prev.txid!) === txid && prev.index === vout) return i;
  }
  return -1;
}

// A vault spends only through its bind leaf, which the operator signs with its key tweaked for the bind's Arkade Script.
function operatorSigned(world: World, tx: Transaction, i: number, what: string): void {
  const bind = world.vault.vtxoScript.functionByName("bind");
  check(bind?.arkadeScript !== undefined, 3, "the vault has no bind");
  const key = arkade.computeArkadeScriptPublicKey(hex.decode(world.manifest.signer), bind.arkadeScript);
  try {
    verifyTapscriptSignatures(tx, i, [hex.encode(key)], [], undefined, tapLeafHash(bind.tapLeafScript[1].subarray(0, -1)));
  } catch (e) {
    check(false, 3, `${what} is not signed by the operator: ${e instanceof Error ? e.message : String(e)}`);
  }
}

/** Ids of the lanes whose control coin can no longer be spent or renewed: they summon no more heroes, and the rest of the world plays on. */
export type ClosedLanes = ReadonlySet<bigint>;

/** What a live check found: the closed and busy lanes and Forge coins, and every coin it located a control unit in, to re-read next time. */
export interface Live {
  readonly closed: ClosedLanes;
  /** Forge coins (`txid:vout`) that can no longer be spent or renewed: closed for forging, while the world passes. */
  readonly closedForge: ReadonlySet<string>;
  /** Lanes whose control coin cannot be spent for now, because a submitted transaction spends it or the operator swept it: never closed, never a stray. */
  readonly busy: ClosedLanes;
  readonly swept: ClosedLanes;
  /** Forge coins (`txid:vout`) in that state. */
  readonly busyForge: ReadonlySet<string>;
  /** Open modules whose scripts have no spendable coins. */
  readonly emptyModules: ReadonlySet<string>;
  readonly seen: readonly string[];
  /** Last finalized control coin at each lane, including pending, swept and closed lanes. */
  readonly laneCoins?: ReadonlyMap<bigint, Coin>;
}

/** What a page or a coordination server holds before its first live check: no lane or Forge coin closed or busy, and nothing seen. */
export const UNCHECKED: Live = { closed: new Set(), closedForge: new Set(), busy: new Set(), swept: new Set(), busyForge: new Set(), emptyModules: new Set(), seen: [] };

/** Proves the publisher cannot mint heroes outside the lanes, nor gear outside the Forge: throws naming the first check that fails, else returns the closed lanes. */
export async function audit(world: World): Promise<ClosedLanes> {
  await auditFixed(world);
  return (await liveCheck(world, [], true)).closed;
}

/**
 * Checks 4 and 7 against the control coins as they are now. Each control unit is located: in the live and swept coins of its asset,
 * else in a coin a submitted transaction spends, else at one of `hints` (read here, never trusted), else, with `fallback`, among every coin that ever held it.
 * A unit outside the lanes or the Forge, or more than one at one, throws an error `isStray` names; a unit not located throws another.
 */
export const liveCheck = (world: World, hints: readonly string[] = [], fallback = false): Promise<Live> =>
  checkControl(world, hints, fallback, world.manifest.gear);

async function checkControl(world: World, hints: readonly string[], fallback: boolean, gear: GearSection | undefined): Promise<Live> {
  const { manifest: m, assets } = world;
  const url = m.operator;
  // Checks 1 and 6 fix each supply: no unit can sit anywhere this does not count.
  const supply = new Map<string, number>([[assets.heroCtrl, m.lanes.length], ...(gear ? [[gear.ctrl, FORGE_COINS] as const] : [])]);
  const rows = new Map<string, Coin>();
  const inFlight = new Set<string>();
  const read = (coins: readonly Coin[]) => { for (const c of coins) rows.set(outpoint(c), c); };
  // A coin a submitted transaction spends holds its unit at its own script still, and so does one spent after it was closed.
  const counts = (c: Coin) => !c.isSpent || inFlight.has(outpoint(c)) || (c.isUnrolled && c.arkTxId === "");
  const missing = () => [...supply].filter(([id, n]) => [...rows.values()].reduce((s, c) => s + (counts(c) ? held(c, id) : 0n), 0n) < BigInt(n)).map(([id]) => id);
  for (const id of supply.keys()) read(await holders(url, id, "renewable"));
  for (const id of missing()) {
    const spent = await coinsOf(url, (await pending(url, { assetId: id })).map((p) => `${p.txid}:${p.vout}`));
    for (const c of spent) inFlight.add(outpoint(c));
    read(spent);
  }
  if (missing().length) read(await coinsOf(url, hints.filter((h) => OUTPOINT.test(h) && !rows.has(h)).slice(0, m.lanes.length + FORGE_COINS)));
  if (fallback) for (const id of missing()) read(await holders(url, id, "any"));
  const unspent = [...rows.values()].filter(counts);
  const state = (c: Coin) => (inFlight.has(outpoint(c)) || c.isSwept === true ? "busy" : c.isUnrolled ? "closed" : "open");

  const ctrl = unspent.filter((c) => held(c, assets.heroCtrl) > 0n);
  const stray = ctrl.find((c) => !m.lanes.some((l) => l.script === c.script));
  placed(stray === undefined, 4, `${stray?.txid}:${stray?.vout} at ${stray?.script}`);
  const lanes = m.lanes.map((l) => ({ id: l.id, at: ctrl.filter((c) => c.script === l.script) }));
  for (const { id, at } of lanes) {
    placed(at.length <= 1 && at.every((c) => held(c, assets.heroCtrl) === 1n), 4, `lane ${id} holds ${at.reduce((s, c) => s + held(c, assets.heroCtrl), 0n)} units in ${at.length} coins`);
  }
  const forge = gear ? unspent.filter((c) => held(c, gear.ctrl) > 0n) : [];
  const off = forge.find((c) => !isForgeCoin(gear!, c));
  placed(off === undefined, 7, `${off?.txid}:${off?.vout} at ${off?.script}`);
  placed(forge.length <= FORGE_COINS, 7, `${forge.length} coins hold GEAR_CTRL, not ${FORGE_COINS}`);

  const lost = lanes.find(({ at }) => at.length === 0);
  check(lost === undefined, 4, `lane ${lost?.id}'s unit is in no unspent coin listed`);
  check(!gear || forge.length === FORGE_COINS, 7, `${forge.length} coins hold GEAR_CTRL, not ${FORGE_COINS}`);
  const open = [...world.modules.values()].filter((entry) => entry.status === "open");
  const stocked = new Set((await coinsAt(url, open.map((entry) => entry.script), "renewable"))
    .filter((c) => !c.isSpent && !c.isSwept && !c.isUnrolled).map((c) => c.script));
  return {
    closed: new Set(lanes.filter(({ at }) => state(at[0]!) === "closed").map(({ id }) => id)),
    closedForge: new Set(forge.filter((c) => state(c) === "closed").map(outpoint)),
    busy: new Set(lanes.filter(({ at }) => state(at[0]!) === "busy").map(({ id }) => id)),
    swept: new Set(lanes.filter(({ at }) => at[0]!.isSwept === true).map(({ id }) => id)),
    busyForge: new Set(forge.filter((c) => state(c) === "busy").map(outpoint)),
    emptyModules: new Set(open.filter((entry) => !stocked.has(entry.script)).map((entry) => entry.id)),
    seen: [...ctrl, ...forge].map(outpoint),
    laneCoins: new Map(lanes.map(({ id, at }) => [id, at[0]!])),
  };
}

/** How many checks running may fail to locate a unit before the next one reads every coin that ever held it. */
const UNLOCATED_TRIES = 3;

/** A page's or a server's running checks: each reads as `liveCheck` does, and one that follows this many failures to locate a unit reads every coin that ever held it. */
export function runningCheck(world: World): (hints: readonly string[]) => Promise<Live> {
  let unlocated = 0;
  return async (hints) => {
    try {
      const live = await liveCheck(world, hints, unlocated + 1 >= UNLOCATED_TRIES);
      unlocated = 0;
      return live;
    } catch (e) {
      if (!isStray(e)) unlocated++;
      throw e;
    }
  };
}

/** Checks 1, 2, 3, 5, 6 and 8, then returns each lane's audited starting GEN0 supply. */
export async function auditFixed(world: World): Promise<ReadonlyMap<bigint, bigint>> {
  const initialGen0 = await auditKernel(world);
  const { manifest: m } = world;
  const url = m.operator;
  const trophy = asset.AssetId.fromString(m.wilds.trophy);
  const issued = Extension.fromTx(await virtualTx(url, hex.encode(trophy.txid))).getPackets().find((p) => p.type() === asset.Packet.PACKET_TYPE);
  const group = issued && asset.Packet.fromBytes(issued.serialize()).groups[trophy.groupIndex];
  check(group !== undefined, 5, `no asset group ${trophy.groupIndex}`);
  check(group.isIssuance() && group.controlAsset === null, 5, `issuance: ${group.isIssuance()}, control asset: ${group.controlAsset !== null}`);
  if (m.gear) await auditGear(url, m.gear);
  await auditSources(world);
  return initialGen0;
}

async function auditSources(world: World): Promise<void> {
  const { lanes } = world.manifest;
  const heroes = new Set([world.assets.hero]);
  const ids = new Set([hex.encode(world.worldId)]);
  const ranges = lanes.map((l) => ({ floor: serialOf(l.id, 0n), ceil: serialOf(l.id, l.seqSupply - 1n) }));
  check(lanes.every((l) => !l.source || world.sources.some((s) => s.assets.hero === l.source!.hero)), 8, "a lane's source was not opened");
  for (const source of world.sources) {
    const id = hex.encode(source.worldId);
    check(!heroes.has(source.assets.hero), 8, `overlapping HERO asset ${source.assets.hero}`);
    check(!ids.has(id), 8, `overlapping world id ${id}`);
    const { floor, ceil } = sourceOf(source);
    check(ranges.every((r) => ceil < r.floor || r.ceil < floor), 8, `overlapping serial range ${floor}..${ceil}`);
    heroes.add(source.assets.hero);
    ids.add(id);
    ranges.push({ floor, ceil });
    try {
      await auditKernel(source);
      await checkControl(source, [], true, undefined);
      await auditSources(source);
    } catch (e) {
      check(false, 8, `source ${id}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
}

async function auditKernel(world: World): Promise<ReadonlyMap<bigint, bigint>> {
  const { manifest: m, assets } = world;
  const url = m.operator;

  const tx = await virtualTx(url, m.genesis);
  const packet = Extension.fromTx(tx).getPackets().find((p) => p.type() === asset.Packet.PACKET_TYPE);
  check(packet !== undefined, 1, "no asset packet");
  const groups = asset.Packet.fromBytes(packet.serialize()).groups;
  const [ctrl, , , hero] = groups;
  check(groups.length === 4 && ctrl !== undefined && hero !== undefined && groups.every((g) => g.isIssuance()), 1,
    `${groups.length} groups, all issued: ${groups.every((g) => g.isIssuance())}`);
  const vouts = ctrl.outputs.map((o) => o.vout);
  check(ctrl.controlAsset === null, 1, "HERO_CTRL has a control asset");
  check(ctrl.outputs.every((o) => o.amount === 1n) && new Set(vouts).size === m.lanes.length, 1, `HERO_CTRL is not one unit on each of ${m.lanes.length} outputs`);
  const ref = hero.controlAsset?.ref;
  const underCtrl = ref !== undefined && ("groupIndex" in ref ? ref.groupIndex === 0 : ref.assetId.toString() === assets.heroCtrl);
  const minted = hero.outputs.reduce((s, o) => s + o.amount, 0n);
  check(underCtrl, 1, "HERO is not controlled by HERO_CTRL");
  check(minted < BASE, 1, `HERO issues ${minted} units`);

  const vault = hex.encode(world.vault.pkScript);
  for (const v of vouts) check(hex.encode(tx.getOutput(v).script ?? new Uint8Array(0)) === vault, 2, `output ${v}`);

  for (const l of m.lanes) {
    check(l.seqSupply >= 1n && l.seqSupply <= LANE_STRIDE, 3, `lane ${l.id}'s supply ${l.seqSupply} is outside 1..${LANE_STRIDE}`);
    check(l.id <= 1n << 30n, 3, `lane id ${l.id} is above 2^30`);
  }
  const bound = new Set<string>();
  const initialGen0 = new Map<bigint, bigint>();
  for (const v of vouts) {
    const c = await coinAt(url, m.genesis, v);
    check(c !== undefined && c.isSpent && c.arkTxId !== "", 3, `vault ${m.genesis}:${v} is not spent by an ark transaction`);
    const bind = await virtualTx(url, c.arkTxId);
    const i = await spending(url, bind, m.genesis, v);
    check(i >= 0, 3, `${c.arkTxId} does not spend vault ${m.genesis}:${v}`);
    operatorSigned(world, await virtualTx(url, hex.encode(bind.getInput(i).txid!)), 0, `the checkpoint of ${c.arkTxId}`);
    operatorSigned(world, bind, i, c.arkTxId);
    const script = hex.encode(bind.getOutput(0).script ?? new Uint8Array(0));
    const lane = m.lanes.find((l) => l.script === script);
    check(lane !== undefined, 3, `vault ${v} went to ${script} in ${c.arkTxId}`);
    check(unitsAt(bind, assets.heroCtrl, 0) === 1n, 3, `${c.arkTxId} does not put the HERO_CTRL unit on output 0`);
    check(!bound.has(script), 3, `lane ${lane.id} is bound from two vaults`);
    bound.add(script);
    const seq = unitsAt(tx, assets.seq, v);
    check(seq === lane.seqSupply, 1, `vault ${v} holds ${seq} SEQ, lane ${lane.id}'s supply is ${lane.seqSupply}`);
    const gen0 = unitsAt(tx, assets.gen0, v);
    check(gen0 > 0n, 1, `vault ${v} holds no GEN0`);
    initialGen0.set(lane.id, gen0);
  }
  return initialGen0;
}

async function auditGear(url: string, gear: GearSection): Promise<void> {
  const tx = await virtualTx(url, gear.txid);
  const packet = Extension.fromTx(tx).getPackets().find((p) => p.type() === asset.Packet.PACKET_TYPE);
  check(packet !== undefined, 6, "no asset packet");
  const [ctrl, ...rest] = asset.Packet.fromBytes(packet.serialize()).groups;
  check(ctrl !== undefined && ctrl.isIssuance() && ctrl.controlAsset === null, 6, "GEAR_CTRL is not a fresh issuance with no control asset");
  check(ctrl.outputs.length === FORGE_COINS && new Set(ctrl.outputs.map((o) => o.vout)).size === FORGE_COINS && ctrl.outputs.every((o) => o.amount === 1n), 6,
    `GEAR_CTRL is not one unit on each of ${FORGE_COINS} outputs`);
  for (const o of ctrl.outputs) check(hex.encode(tx.getOutput(o.vout).script ?? new Uint8Array(0)) === gear.script, 6, `GEAR_CTRL output ${o.vout} is not at the Forge`);
  const kinds = rest.slice(0, GEAR_KINDS);
  check(kinds.length === GEAR_KINDS, 6, `${kinds.length} kinds`);
  kinds.forEach((g, i) => {
    const ref = g.controlAsset?.ref;
    const units = g.outputs.reduce((s, o) => s + o.amount, 0n);
    check(g.isIssuance() && ref !== undefined && "groupIndex" in ref && ref.groupIndex === 0 && units === 1n, 6, `kind ${i + 1} is not one unit issued under GEAR_CTRL`);
  });
  const further = rest.findIndex((g, i) => i >= GEAR_KINDS && g.isIssuance());
  check(further < 0, 6, `group ${further + 1} is a further issuance`);
}
