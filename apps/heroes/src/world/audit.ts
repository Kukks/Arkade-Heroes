import { hex } from "@scure/base";
import { tapLeafHash } from "@scure/btc-signer/payment.js";
import { Extension, arkade, asset, verifyTapscriptSignatures, type Transaction } from "@arkade-os/sdk";
import { FORGE_COINS, isForgeCoin } from "./forge.ts";
import { BASE, LANE_STRIDE } from "./kernel.ts";
import { coinAt, holders, unitsAt, virtualTx } from "./ledger.ts";
import { GEAR_KINDS, type GearSection } from "./manifest.ts";
import type { World } from "./world.ts";

const CHECKS = [
  "1 genesis issues HERO_CTRL, SEQ, GEN0 and HERO under HERO_CTRL below BASE",
  "2 every genesis HERO_CTRL output sits at GenesisVault(publisher)",
  "3 every vault is spent to a lane of the manifest",
  "4 every unspent HERO_CTRL coin sits at a lane, one per lane",
  "5 TROPHY is a fresh issuance with no control asset in the transaction its id names",
  "6 the gear genesis issues GEAR_CTRL, one unit on each Forge coin, and one unit of each kind under it, nothing else",
  "7 every unspent GEAR_CTRL coin is a Forge coin holding one unit",
] as const;

function check(ok: boolean, n: 1 | 2 | 3 | 4 | 5 | 6 | 7, why: string): asserts ok {
  if (!ok) throw new Error(`audit failed: ${CHECKS[n - 1]}: ${why}`);
}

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

/** Proves the publisher cannot mint heroes outside the lanes, nor gear outside the Forge: throws naming the first check that fails, else returns the closed lanes. */
export async function audit(world: World): Promise<ClosedLanes> {
  const { manifest: m, assets } = world;
  const url = m.operator;
  const lanes = new Set(m.lanes.map((l) => l.script));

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
    check(unitsAt(tx, assets.gen0, v) > 0n, 1, `vault ${v} holds no GEN0`);
  }

  // Swept coins and coins that can no longer be spent or renewed still hold their units where they sit, and no filter lists both without the spent ones.
  const now = (await holders(url, assets.heroCtrl, "any")).filter((c) => !c.isSpent);
  const stray = now.find((c) => !lanes.has(c.script));
  check(stray === undefined, 4, `${stray?.txid}:${stray?.vout} at ${stray?.script}`);
  check(now.length === m.lanes.length && new Set(now.map((c) => c.script)).size === m.lanes.length, 4, `${now.length} coins for ${m.lanes.length} lanes`);
  const closed: ClosedLanes = new Set(m.lanes.filter((l) => now.some((c) => c.script === l.script && c.isUnrolled)).map((l) => l.id));

  const trophy = asset.AssetId.fromString(m.wilds.trophy);
  const issued = Extension.fromTx(await virtualTx(url, hex.encode(trophy.txid))).getPackets().find((p) => p.type() === asset.Packet.PACKET_TYPE);
  const group = issued && asset.Packet.fromBytes(issued.serialize()).groups[trophy.groupIndex];
  check(group !== undefined, 5, `no asset group ${trophy.groupIndex}`);
  check(group.isIssuance() && group.controlAsset === null, 5, `issuance: ${group.isIssuance()}, control asset: ${group.controlAsset !== null}`);
  if (m.gear) await auditGear(url, m.gear);
  return closed;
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

  const now = (await holders(url, gear.ctrl, "any")).filter((c) => !c.isSpent);
  const stray = now.find((c) => !isForgeCoin(gear, c));
  check(stray === undefined, 7, `${stray?.txid}:${stray?.vout} at ${stray?.script}`);
  check(now.length === FORGE_COINS, 7, `${now.length} coins hold GEAR_CTRL, not ${FORGE_COINS}`);
}
