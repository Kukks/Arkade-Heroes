import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { schnorr } from "@noble/curves/secp256k1.js";
import { base64, hex } from "@scure/base";
import { CSVMultisigTapscript, Extension, Transaction, asset } from "@arkade-os/sdk";
import { p2tr } from "./address.ts";
import { audit } from "./audit.ts";
import { CATALOG, planManifest, type LanePlan } from "./genesis.ts";
import { LANE_STRIDE } from "./kernel.ts";
import { connect, forgeContract, openWorld, programsOf, type Deps, type World } from "./world.ts";
import { bindKey, signBind } from "../../test/bind-signature.ts";

const operator = "http://operator";
const operatorPriv = new Uint8Array(32).fill(1);
const key = schnorr.getPublicKey(operatorPriv);
const deps: Deps = {
  operator: { getInfo: async () => ({
    signerPubkey: "02" + hex.encode(key), network: "regtest", unilateralExitDelay: 10n,
    checkpointTapscript: hex.encode(CSVMultisigTapscript.encode({ timelock: { type: "blocks", value: 10n }, pubkeys: [key] }).script),
  }) } as Deps["operator"],
  indexer: {} as Deps["indexer"],
};

const plan = (seqSupply: bigint, gen0 = 40n): LanePlan => ({ seqSupply, gen0, treasury: key, price: 10_000n });
type Outs = [number, bigint][];
const issued = (ctrl: number | null, outs: Outs) =>
  asset.AssetGroup.create(null, ctrl === null ? null : asset.AssetRef.fromGroupIndex(ctrl), [], outs.map(([v, n]) => asset.AssetOutput.create(v, n)), []);

interface Fixture { readonly tx: Transaction; readonly trophy: Transaction; readonly gear?: Transaction; readonly vault: string; readonly world: World }

/** A gear genesis's groups: GEAR_CTRL on `ctrl`, then each kind of the catalog on `kind`, under GEAR_CTRL. */
const gearGroups = (ctrl: Outs = [[0, 1n], [1, 1n]], kind: Outs = [[2, 1n]]) => [issued(null, ctrl), ...CATALOG.map(() => issued(0, kind))];

/**
 * A genesis like issueGenesis's, one vault per lane, unless `seq` or `gen0` places those units elsewhere; `nonce` makes its txid another; TROPHY is the last group of its own transaction.
 * `gear` makes the world sell the default catalog: its groups go in a gear genesis paying outputs 0 and 1 to the Forge.
 */
async function genesis(lanes: readonly LanePlan[], o: { seq?: Outs; gen0?: Outs; trophy?: asset.AssetGroup[]; gear?: asset.AssetGroup[]; nonce?: number } = {}): Promise<Fixture> {

  const vault = (await connect(deps)).contract(programsOf(deps).vault, { publisherKey: key }).pkScript;
  const tx = new Transaction();
  tx.addInput({ txid: new Uint8Array(32).fill(o.nonce ?? 9), index: 0 });
  for (const _ of lanes) tx.addOutput({ script: vault, amount: 2_000n });
  tx.addOutput({ script: p2tr(key), amount: 2_000n });
  tx.addOutput(Extension.create([asset.Packet.create([
    issued(null, lanes.map((_, i) => [i, 1n])),
    issued(null, o.seq ?? lanes.map((l, i) => [i, l.seqSupply])),
    issued(null, o.gen0 ?? lanes.map((l, i) => [i, l.gen0])),
    issued(0, [[lanes.length, 1n]]),
  ])]).txOut());
  const trophy = new Transaction();
  trophy.addInput({ txid: new Uint8Array(32).fill(8), index: 0 });
  trophy.addOutput({ script: p2tr(key), amount: 2_000n });
  const groups = o.trophy ?? [issued(null, [[0, 100n]])];
  trophy.addOutput(Extension.create([asset.Packet.create(groups)]).txOut());
  const wilds = { trophy: asset.AssetId.create(trophy.id, groups.length - 1).toString(), stockWindow: 50_400 };
  let gear: Transaction | undefined;
  if (o.gear) {
    const forge = forgeContract(await connect(deps), wilds.trophy, CATALOG.map((k) => k.price), key).pkScript;
    gear = new Transaction();
    gear.addInput({ txid: new Uint8Array(32).fill(7), index: 0 });
    gear.addOutput({ script: forge, amount: 330n });
    gear.addOutput({ script: forge, amount: 330n });
    gear.addOutput({ script: p2tr(key), amount: 2_000n });
    gear.addOutput(Extension.create([asset.Packet.create(o.gear)]).txOut());
  }
  const plan = gear && { txid: gear.id, ctrl: asset.AssetId.create(gear.id, 0).toString(), kinds: CATALOG };
  const manifest = await planManifest(deps, operator, tx.id, key, lanes, 43_200, wilds, undefined, undefined, plan);
  return { tx, trophy, ...(gear && { gear }), vault: hex.encode(vault), world: await openWorld(manifest, deps) };
}

interface Bind { readonly checkpoint: Transaction; readonly tx: Transaction }
type Signers = { readonly checkpoint?: Uint8Array | null; readonly tx?: Uint8Array | null };

/** Vault `v` bound to `to`: a checkpoint spending genesis output `spends`, and the ark tx spending that checkpoint, each signed by the operator unless `signers` names another key or none. */
function bind(f: Fixture, v: number, to: Uint8Array, o: { spends?: number; ctrlTo?: number; signers?: Signers } = {}): Bind {
  const { checkpoint: byCheckpoint = bindKey(f.world, operatorPriv), tx: byTx = bindKey(f.world, operatorPriv) } = o.signers ?? {};
  const spent = f.tx.getOutput(o.spends ?? v);
  const vault = hex.decode(f.vault);
  const checkpoint = new Transaction();
  checkpoint.addInput({ txid: hex.decode(f.tx.id), index: o.spends ?? v });
  checkpoint.addOutput({ script: vault, amount: 2_000n });
  if (byCheckpoint) signBind(f.world, checkpoint, 0, { script: spent.script!, amount: spent.amount! }, byCheckpoint);
  const tx = new Transaction();
  tx.addInput({ txid: hex.decode(checkpoint.id), index: 0 });
  tx.addOutput({ script: to, amount: 2_000n });
  tx.addOutput({ script: p2tr(key), amount: 330n });
  tx.addOutput(Extension.create([asset.Packet.create([asset.AssetGroup.create(asset.AssetId.fromString(f.world.assets.heroCtrl), null,
    [asset.AssetInput.create(0, 1n)], [asset.AssetOutput.create(o.ctrlTo ?? 0, 1n)], [])])]).txOut());
  if (byTx) signBind(f.world, tx, 0, { script: vault, amount: 2_000n }, byTx);
  return { checkpoint, tx };
}
const toLanes = (f: Fixture) => f.world.manifest.lanes.map((l, v) => bind(f, v, f.world.lane(l.id).pkScript));

const row = (txid: string, vout: number, script: string, more: object = {}) =>
  ({ outpoint: { txid, vout }, amount: "2000", script, isSpent: false, expiresAt: "1900000000", assets: [], ...more });
const ctrl = (f: Fixture) => ({ assets: [{ assetId: f.world.assets.heroCtrl, amount: "1" }] });

interface Row { readonly isSpent?: boolean; readonly isSwept?: boolean; readonly isUnrolled?: boolean }
// As the operator filters a listing: spendable lists only the coins it can spend now, renewable adds the swept ones.
const listedBy = (q: URLSearchParams) => (r: Row) =>
  q.has("spendableOnly") ? !(r.isSpent || r.isSwept || r.isUnrolled) : q.has("renewableOnly") ? !(r.isSpent || r.isUnrolled) : true;
const unspendable: Row = { isUnrolled: true };

/** Gear genesis output `vout` listed as a Forge coin holding one GEAR_CTRL unit, unless `more` says otherwise. */
const forgeRow = (f: Fixture, vout: number, more: object = {}) =>
  row(f.gear!.id, vout, f.world.manifest.gear!.script, { amount: "330", assets: [{ assetId: f.world.manifest.gear!.ctrl, amount: "1" }], ...more });

/** Serves the transactions; its rows report vault v spent by binds[v] to lane v, whatever the transactions say, lane v's coin with `flags[v]`, `more` beside them, and `forges` as the GEAR_CTRL holders. */
function serve(t: TestContext, f: Fixture, binds: readonly Bind[], o: { flags?: readonly Row[]; more?: readonly Row[]; forges?: readonly Row[] } = {}) {
  const forges = o.forges ?? (f.gear ? [forgeRow(f, 0), forgeRow(f, 1)] : []);
  const txs = new Map([f.tx, f.trophy, ...(f.gear ? [f.gear] : []), ...binds.flatMap((b) => [b.checkpoint, b.tx])].map((tx) => [tx.id, tx]));
  const lane = (v: number) => row(binds[v]!.tx.id, 0, f.world.manifest.lanes[v]!.script, { ...ctrl(f), ...o.flags?.[v] });
  const asked: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: string) => {
    const u = new URL(input);
    asked.push(u.pathname);
    const id = u.pathname.split("/virtualTx/")[1];
    if (id !== undefined) {
      const tx = txs.get(id);
      return tx ? Response.json({ txs: [base64.encode(tx.toPSBT())] }) : new Response("not found", { status: 404 });
    }
    if (f.gear && u.searchParams.get("assetIds") === f.world.manifest.gear!.ctrl) return Response.json({ vtxos: forges.filter(listedBy(u.searchParams)) });
    const [txid, vout] = (u.searchParams.get("outpoints") ?? "").split(":");
    if (txid === f.tx.id) return Response.json({ vtxos: [row(txid, Number(vout), f.vault, { isSpent: true, arkTxid: binds[Number(vout)]!.tx.id })] });
    const v = binds.findIndex((b) => b.tx.id === txid);
    const listed: Row[] = [...binds.map((_, i) => lane(i)), ...(o.more ?? [])];
    return Response.json({ vtxos: v >= 0 ? [lane(v)] : listed.filter(listedBy(u.searchParams)) });
  });
  return asked;
}

const refused = async (t: TestContext, f: Fixture, binds: readonly Bind[], why: RegExp, world = f.world) => {
  serve(t, f, binds);
  await assert.rejects(audit(world), why);
};

test("the audit passes a world whose vaults are bound to its lanes, reading each bind and its checkpoint", async (t) => {
  const f = await genesis([plan(1000n), plan(LANE_STRIDE)]);
  const binds = toLanes(f);
  const asked = serve(t, f, binds);
  await audit(f.world);
  for (const tx of binds.flatMap((b) => [b.tx, b.checkpoint])) assert.ok(asked.includes(`/v1/indexer/virtualTx/${tx.id}`), tx.id);
});

test("check 3 fails a vault bound to a key that is no lane, whatever the indexer reports", async (t) => {
  const f = await genesis([plan(1000n)]);
  await refused(t, f, [bind(f, 0, p2tr(key))], /audit failed: 3 .*: vault 0 went to 5120/);
});

test("check 3 fails a bind whose checkpoint spends another output than the vault", async (t) => {
  const f = await genesis([plan(1000n)]);
  await refused(t, f, [bind(f, 0, f.world.lane(0n).pkScript, { spends: 1, signers: { checkpoint: null } })], /audit failed: 3 .* does not spend vault .*:0$/);
});

test("check 3 fails a bind that leaves the HERO_CTRL unit off output 0", async (t) => {
  const f = await genesis([plan(1000n)]);
  await refused(t, f, [bind(f, 0, f.world.lane(0n).pkScript, { ctrlTo: 1 })], /audit failed: 3 .* HERO_CTRL unit/);
});

test("check 3 fails a bind or checkpoint that the operator did not sign with its key for the vault's bind", async (t) => {
  const cases: [Signers | "replayed", RegExp][] = [
    [{ checkpoint: null }, /audit failed: 3 .*: the checkpoint of [0-9a-f]{64} is not signed by the operator: /],
    [{ tx: null }, /audit failed: 3 .*: [0-9a-f]{64} is not signed by the operator: .*missing/],
    [{ tx: operatorPriv }, /audit failed: 3 .*: [0-9a-f]{64} is not signed by the operator: Missing signatures/],
    ["replayed", /audit failed: 3 .*: [0-9a-f]{64} is not signed by the operator: Invalid signature/],
  ];
  for (const [i, [signers, why]] of cases.entries()) {
    const f = await genesis([plan(1000n)], { nonce: 40 + i });
    const b = bind(f, 0, f.world.lane(0n).pkScript, { signers: signers === "replayed" ? { tx: null } : signers });
    // The operator's own signature, on the leaf the bind spends, but made for the checkpoint.
    const { tapLeafScript, tapScriptSig } = b.checkpoint.getInput(0);
    if (signers === "replayed") b.tx.updateInput(0, { witnessUtxo: { script: hex.decode(f.vault), amount: 2_000n }, tapLeafScript: tapLeafScript!, tapScriptSig: tapScriptSig! });
    await refused(t, f, [b], why);
  }
});

test("check 3 fails two vaults bound to one lane", async (t) => {
  const f = await genesis([plan(1000n), plan(1000n)]);
  const lane0 = f.world.lane(0n).pkScript;
  await refused(t, f, [bind(f, 0, lane0), bind(f, 1, lane0)], /audit failed: 3 .*: lane 0 is bound from two vaults/);
});

test("check 3 fails a lane whose supply would reach the next lane's serials", async (t) => {
  const f = await genesis([plan(LANE_STRIDE + 1n), plan(1000n)]);
  await refused(t, f, toLanes(f), /audit failed: 3 .*: lane 0's supply 4294967297 is outside 1\.\.4294967296/);
});

test("check 3 fails a lane with no supply or an id above 2^30, and passes the bounds themselves", async (t) => {
  const f = await genesis([plan(1000n)]);
  const lane = f.world.manifest.lanes[0]!;
  const withLane = (l: Partial<typeof lane>) => ({ ...f.world, manifest: { ...f.world.manifest, lanes: [{ ...lane, ...l }] } });
  await refused(t, f, toLanes(f), /audit failed: 3 .*: lane 0's supply 0 is outside/, withLane({ seqSupply: 0n }));
  await refused(t, f, toLanes(f), /audit failed: 3 .*: lane id 1073741825 is above 2\^30/, withLane({ id: (1n << 30n) + 1n }));
  serve(t, f, toLanes(f));
  await audit(withLane({ id: 1n << 30n }));
});

test("check 1 fails a vault that does not hold exactly its lane's SEQ supply", async (t) => {
  for (const seq of [[[1, 1000n]], [[0, 1001n]]] as Outs[]) {
    const f = await genesis([plan(1000n)], { seq });
    await refused(t, f, toLanes(f), /audit failed: 1 .*: vault 0 holds \d+ SEQ, lane 0's supply is 1000/);
  }
});

test("check 1 fails a vault that holds no GEN0", async (t) => {
  const f = await genesis([plan(1000n)], { gen0: [[1, 40n]] });
  await refused(t, f, toLanes(f), /audit failed: 1 .*: vault 0 holds no GEN0/);
});

test("check 5 fails a TROPHY issued under a control asset, or not issued in the transaction its id names", async (t) => {
  const moved = asset.AssetGroup.create(asset.AssetId.fromString("cd".repeat(32) + "0000"), null, [asset.AssetInput.create(0, 100n)], [asset.AssetOutput.create(0, 100n)], []);
  for (const trophy of [[issued(null, [[0, 1n]]), issued(0, [[0, 100n]])], [moved]]) {
    const f = await genesis([plan(1000n)], { trophy });
    await refused(t, f, toLanes(f), /audit failed: 5 /);
  }
});

test("check 4 counts a swept lane coin, which the operator lists as renewable but not as spendable", async (t) => {
  const f = await genesis([plan(1000n), plan(1000n)]);
  serve(t, f, toLanes(f), { flags: [{}, { isSwept: true }] });
  assert.deepEqual(await audit(f.world), new Set());
});

test("a lane whose control coin can no longer be spent or renewed is closed while the world passes, and vaults in that state after their binds count as spent", async (t) => {
  const f = await genesis([plan(1000n), plan(1000n)]);
  const binds = toLanes(f);
  const vaults = binds.map((b, v) => row(f.tx.id, v, f.vault, { ...ctrl(f), ...unspendable, isSpent: true, arkTxid: b.tx.id }));
  serve(t, f, binds, { flags: [{}, unspendable], more: vaults });
  assert.deepEqual(await audit(f.world), new Set([1n]));
});

test("a world whose every lane is closed passes its audit", async (t) => {
  const f = await genesis([plan(1000n), plan(1000n)]);
  serve(t, f, toLanes(f), { flags: [unspendable, unspendable] });
  assert.deepEqual(await audit(f.world), new Set([0n, 1n]));
});

test("check 4 still fails a HERO_CTRL coin anywhere but a lane, whether or not it can be spent", async (t) => {
  const f = await genesis([plan(1000n)]);
  const at = hex.encode(p2tr(key));
  for (const flags of [{}, unspendable]) {
    serve(t, f, toLanes(f), { more: [row("cd".repeat(32), 0, at, { ...ctrl(f), ...flags })] });
    await assert.rejects(audit(f.world), new RegExp(`audit failed: 4 .*: ${"cd".repeat(32)}:0 at ${at}$`));
  }
});

test("the audit passes a world whose GEAR_CTRL sits on its two Forge coins, reading the gear genesis and its holders", async (t) => {
  const f = await genesis([plan(1000n)], { gear: gearGroups() });
  const asked = serve(t, f, toLanes(f));
  await audit(f.world);
  assert.ok(asked.includes(`/v1/indexer/virtualTx/${f.gear!.id}`));
});

test("check 7 counts a Forge coin that is swept or can no longer be spent, and the world passes", async (t) => {
  const f = await genesis([plan(1000n)], { gear: gearGroups() });
  for (const flags of [{ isSwept: true }, unspendable]) {
    serve(t, f, toLanes(f), { forges: [forgeRow(f, 0), forgeRow(f, 1, flags)] });
    assert.deepEqual(await audit(f.world), new Set());
  }
});

test("check 6 fails a gear genesis that puts GEAR_CTRL off the Forge, issues a kind twice or outside GEAR_CTRL, or issues anything more", async (t) => {
  const cases: [asset.AssetGroup[], RegExp][] = [
    [gearGroups([[0, 1n], [2, 1n]]), /audit failed: 6 .*: GEAR_CTRL output 2 is not at the Forge$/],
    [gearGroups([[0, 2n], [1, 1n]]), /audit failed: 6 .*: GEAR_CTRL is not one unit on each of 2 outputs$/],
    [gearGroups([[0, 1n]]), /audit failed: 6 .*: GEAR_CTRL is not one unit on each of 2 outputs$/],
    [[issued(0, [[0, 1n], [1, 1n]]), ...gearGroups().slice(1)], /audit failed: 6 .*: GEAR_CTRL is not a fresh issuance with no control asset$/],
    [gearGroups(undefined, [[2, 2n]]), /audit failed: 6 .*: kind 1 is not one unit issued under GEAR_CTRL$/],
    [[...gearGroups().slice(0, 4), issued(null, [[2, 1n]])], /audit failed: 6 .*: kind 4 is not one unit issued under GEAR_CTRL$/],
    [gearGroups().slice(0, 4), /audit failed: 6 .*: 3 kinds$/],
    [[...gearGroups(), issued(0, [[2, 1n]])], /audit failed: 6 .*: group 5 is a further issuance$/],
  ];
  for (const [gear, why] of cases) {
    const f = await genesis([plan(1000n)], { gear });
    await refused(t, f, toLanes(f), why);
  }
});

test("check 7 fails a GEAR_CTRL unit off the Forge, a Forge coin holding two, or a count other than two", async (t) => {
  const f = await genesis([plan(1000n)], { gear: gearGroups() });
  const ctrl = f.world.manifest.gear!.ctrl;
  const cases: [Row[], RegExp][] = [
    [[forgeRow(f, 0), forgeRow(f, 2, { script: hex.encode(p2tr(key)) })], /audit failed: 7 .*: [0-9a-f]{64}:2 at 5120/],
    [[forgeRow(f, 0), forgeRow(f, 1, { assets: [{ assetId: ctrl, amount: "2" }] })], /audit failed: 7 .*: [0-9a-f]{64}:1 at 5120/],
    [[forgeRow(f, 0), forgeRow(f, 1), forgeRow(f, 2)], /audit failed: 7 .*: 3 coins hold GEAR_CTRL, not 2$/],
    [[forgeRow(f, 0)], /audit failed: 7 .*: 1 coins hold GEAR_CTRL, not 2$/],
  ];
  for (const [forges, why] of cases) {
    serve(t, f, toLanes(f), { forges });
    await assert.rejects(audit(f.world), why);
  }
});
