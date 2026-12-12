import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { schnorr } from "@noble/curves/secp256k1.js";
import { concatBytes } from "@noble/hashes/utils.js";
import { base64, hex } from "@scure/base";
import { CSVMultisigTapscript, EmulatorPacket, Extension, Transaction, asset } from "@arkade-os/sdk";
import { Mode, Roll, Sheet, State, decode, encode } from "@arkade/packet-state";
import fixture from "../../test/vm/testdata/death-match.json" with { type: "json" };
import duel from "../../test/vm/testdata/duel.json" with { type: "json" };
import { FIRST_DUEL_ROUND_CAP } from "../engine/duel.ts";
import { block, fight, levelOf } from "../engine/fight.ts";
import { p2tr } from "./address.ts";
import { ran, type Pair } from "./duel.ts";
import { HISTORY_READS, fateOf, historyOf, type History } from "./graves.ts";
import { BASE, eggSheet, eggState, serialOf } from "./kernel.ts";
import { unitsAt } from "./ledger.ts";
import { assetArg, functionHash, instantiate, type Contract, type Deps } from "./world.ts";

const key = schnorr.getPublicKey(new Uint8Array(32).fill(1));
const deps: Deps = {
  operator: { getInfo: async () => ({
    signerPubkey: "02" + hex.encode(key), network: "regtest",
    checkpointTapscript: hex.encode(CSVMultisigTapscript.encode({ timelock: { type: "blocks", value: 10n }, pubkeys: [key] }).script),
    unilateralExitDelay: 10n,
  }) } as Deps["operator"],
  indexer: {} as Deps["indexer"],
};
const world = await instantiate({
  network: "regtest", operator: "http://graves", signer: "02" + hex.encode(key), genesis: "41".repeat(32), publisher: hex.encode(key),
  renewWindow: 43_200, lanes: [{ id: 3n, seqSupply: 1000n, treasury: hex.encode(key), price: 10_000n, script: "", breedPrice: 2_000n }],
  wilds: { trophy: "ab".repeat(32) + "0000", stockWindow: 50_400 }, duel: { poolWindow: 68_400, roundCap: FIRST_DUEL_ROUND_CAP }, deathMatch: { poolWindow: 68_400 },
}, deps);

const NOW = Math.floor(Date.now() / 1000), DIED = NOW - 600;
const owner = new Uint8Array(32).fill(7);
const packet = (type: number, bytes: Uint8Array) => ({ type: () => type, serialize: () => bytes });
const raw = (xs: readonly string[]) => xs.map((x) => hex.decode(x));
const sessionStates = (xs: readonly string[], contract: Contract) => raw(xs).map((state) => encode(State, { ...decode(State, state), sessionModule: contract.pkScript.slice(2) }));
let inputs = 0;

interface Out { readonly script: Uint8Array; readonly units?: bigint; readonly amount?: bigint }
type Lead = readonly [Contract, string];

/** Input 0 is spent through `lead`'s function; `records` maps a packet type to its records, in slot order. */
function txOf(outs: readonly Out[], records: Record<number, readonly Uint8Array[]>, lead?: Lead): Transaction {
  const tx = new Transaction();
  tx.addInput({ txid: new Uint8Array(32).fill(9), index: inputs++ });
  for (const o of outs) tx.addOutput({ script: o.script, amount: o.amount ?? 330n });
  const units = outs.flatMap((o, vout) => (o.units === undefined ? [] : [asset.AssetOutput.create(vout, o.units)]));
  tx.addOutput(Extension.create([
    ...(units.length ? [asset.Packet.create([asset.AssetGroup.create(asset.AssetId.fromString(world.assets.hero), null, [], units, [])])] : []),
    ...Object.entries(records).map(([type, rs]) => packet(Number(type), concatBytes(...rs))),
    ...(lead ? [EmulatorPacket.create([{ vin: 0, script: lead[0].vtxoScript.functionByName(lead[1])!.arkadeScript!, witness: new Uint8Array(0) }])] : []),
  ]).txOut());
  return tx;
}

const keeps = (serial: bigint, lead?: Lead, roll?: Uint8Array) => txOf(
  [{ script: world.heroScript(serial), units: serial }],
  {
    [Sheet.type]: [encode(Sheet, eggSheet(serial, owner, owner))], [State.type]: [encode(State, { ...eggState(serial, 1n), mode: Mode.IDLE })],
    ...(roll && { [Roll.type]: [roll] }),
  },
  lead,
);

/** A hunt bringing trophy `i`, won when `i` is odd. */
function hunt(serial: bigint, i: number): Transaction {
  const data = new Uint8Array(87);
  data[0] = i % 2;
  data[53] = i;
  return keeps(serial, [world.wilds, "hunt"], encode(Roll, { serial, stage: 1n, data }));
}

interface Row {
  readonly tx: Transaction; readonly vout?: number; readonly spentBy?: Transaction; readonly settled?: boolean;
  readonly createdAt?: number; readonly expiresAt?: number; readonly isUnrolled?: boolean;
  /** Missing from the first read of its outpoint, as a just-accepted transaction's outputs can be. */
  readonly late?: boolean;
}

const listed = (r: Row) => {
  const vout = r.vout ?? 0, out = r.tx.getOutput(vout), units = unitsAt(r.tx, world.assets.hero, vout);
  return {
    outpoint: { txid: r.tx.id, vout }, amount: String(out.amount), script: hex.encode(out.script!),
    isSpent: r.spentBy !== undefined || r.settled === true, arkTxid: r.spentBy?.id ?? "", isUnrolled: r.isUnrolled === true,
    createdAt: String(r.createdAt ?? NOW - 3600), expiresAt: String(r.expiresAt ?? NOW + 86_400),
    assets: units ? [{ assetId: world.assets.hero, amount: String(units) }] : [],
  };
};

/** The indexer lists `rows` and serves their transactions; the result fills with the ids of the transactions read. */
function serve(t: TestContext, rows: readonly Row[], extra: readonly Transaction[] = []): string[] {
  const txs = new Map(rows.flatMap((r) => (r.spentBy ? [r.tx, r.spentBy] : [r.tx])).map((tx) => [tx.id, tx]));
  for (const tx of extra) txs.set(tx.id, tx);
  const read: string[] = [], asked = new Map<string, number>();
  t.mock.method(globalThis, "fetch", async (input: string) => {
    const u = new URL(input), id = u.pathname.split("/virtualTx/")[1];
    if (id !== undefined) {
      read.push(id);
      const tx = txs.get(id);
      return tx ? Response.json({ txs: [base64.encode(tx.toPSBT())] }) : new Response("not found", { status: 404 });
    }
    const scripts = u.searchParams.getAll("scripts"), at = u.searchParams.get("outpoints");
    if (at) asked.set(at, (asked.get(at) ?? 0) + 1);
    const shown = rows.filter((r) => !r.late || (asked.get(`${r.tx.id}:${r.vout ?? 0}`) ?? 0) > 1);
    return Response.json({ vtxos: shown.map(listed).filter((v) => scripts.includes(v.script) || at === `${v.outpoint.txid}:${v.outpoint.vout}`) });
  });
  return read;
}

const S = BASE + 21n;

test("a hero whose last coin retire spent is retired, at that transaction's time", async (t) => {
  const born = keeps(S), retire = txOf([{ script: p2tr(owner) }], {}, [world.hero(S), "retire"]);
  serve(t, [{ tx: born, spentBy: retire }, { tx: retire, createdAt: DIED }]);
  const fate = await fateOf(world, S);
  assert.deepEqual(fate && { ...fate, last: fate.last.serial }, { kind: "retired", txid: retire.id, at: DIED, last: S });
});

test("a hero retired into a destination lane's immigrate is recorded as moved", async (t) => {
  const lane = world.manifest.lanes[0]!, serial = serialOf(lane.id, 21n), retiring = world.hero(serial);
  const destination = await instantiate({ ...world.manifest, genesis: "42".repeat(32), lanes: [{ ...lane, id: 4n }] }, deps);
  const baseLane = destination.lane(4n), source = assetArg(world.assets.hero), born = keeps(serial), checkpoint = new Transaction();
  const receiving = destination.client.contract(baseLane.program, {
    ...baseLane.args, "srcHero.txid": source.txid, "srcHero.gidx": source.gidx, srcRetire: functionHash(retiring, "retire"),
    srcFloor: serialOf(lane.id, 0n), srcCeil: serialOf(lane.id, lane.seqSupply - 1n),
  });
  checkpoint.addInput({ txid: hex.decode(born.id), index: 0 });
  checkpoint.addOutput({ script: retiring.pkScript, amount: 330n });
  const move = new Transaction();
  move.addInput({ txid: new Uint8Array(32).fill(9), index: inputs++ });
  move.addInput({ txid: hex.decode(checkpoint.id), index: 0 });
  move.addOutput({ script: receiving.pkScript, amount: 330n });
  move.addOutput({ script: destination.heroScript(serial), amount: 330n });
  move.addOutput(Extension.create([
    asset.Packet.create([
      asset.AssetGroup.create(asset.AssetId.fromString(world.assets.hero), null, [asset.AssetInput.create(1, serial)], [], []),
      asset.AssetGroup.create(asset.AssetId.fromString(destination.assets.hero), null, [], [asset.AssetOutput.create(1, serial)], []),
    ]),
    packet(Sheet.type, encode(Sheet, eggSheet(serial, owner, key))),
    packet(State.type, encode(State, { ...eggState(serial, 1n), mode: Mode.IDLE })),
    EmulatorPacket.create(([[receiving, "immigrate"], [retiring, "retire"]] as const).map(([contract, name], vin) => ({
      vin, script: contract.vtxoScript.functionByName(name)!.arkadeScript!, witness: new Uint8Array(0),
    }))),
  ]).txOut());
  serve(t, [{ tx: born, spentBy: move }, { tx: move, createdAt: DIED }], [checkpoint]);
  const fate = await fateOf(world, serial);
  assert.deepEqual(fate && { ...fate, last: fate.last.serial }, { kind: "moved", txid: move.id, at: DIED, last: serial });
});

test("a fate read before the indexer lists the ending transaction's outputs still has that transaction's time", async (t) => {
  const born = keeps(S), retire = txOf([{ script: p2tr(owner) }], {}, [world.hero(S), "retire"]);
  serve(t, [{ tx: born, spentBy: retire }, { tx: retire, createdAt: DIED, late: true }]);
  const fate = await fateOf(world, S);
  assert.equal(fate?.kind === "retired" && fate.at, DIED);
});

test("an unspent last coin is lapsed past its expiry, frozen once the operator will not spend it, and otherwise no fate; no coin is no fate", async (t) => {
  for (const [kind, row] of [["lapsed", { expiresAt: NOW - 60 }], ["frozen", { isUnrolled: true }], [undefined, {}]] as const) {
    serve(t, [{ tx: keeps(S + 1n), ...row }]);
    assert.equal((await fateOf(world, S + 1n))?.kind, kind, kind ?? "live");
  }
  serve(t, []);
  assert.equal(await fateOf(world, S + 2n), undefined);
});

test("a hero whose last listed coin was spent by a transaction that keeps it has no fate", async (t) => {
  const born = keeps(S + 3n), next = hunt(S + 3n, 1);
  serve(t, [{ tx: born, spentBy: next }, { tx: next, late: true }]);
  assert.equal(await fateOf(world, S + 3n), undefined);
});

test("a buried hero's survivor is the partner its records name and the burial keeps, whatever the server listed", async (t) => {
  const sheets = raw(fixture.heroes.map((h) => h.sheet));
  const serials = sheets.map((s) => decode(Sheet, s).serial as bigint);
  const value = BigInt(fixture.value), pool = { script: world.deathMatch.pkScript };
  for (const [kind, b] of Object.entries(fixture.burials)) {
    const winner = serials[b.winner]!, loser = serials[1 - b.winner]!;
    const kept = (s: bigint) => ({ script: world.heroScript(s), units: s, amount: value });
    const decided = txOf([pool, ...serials.map(kept)], { [Sheet.type]: sheets, [State.type]: sessionStates(b.states, world.deathMatch), [Roll.type]: raw(b.decided) }, [world.deathMatch, "run"]);
    const bury = txOf([pool, ...serials.map((s) => (s === winner ? kept(s) : { script: p2tr(owner), amount: value - BigInt(b.stake) }))],
      { [Sheet.type]: [sheets[b.winner]!], [State.type]: raw([b.cleared[b.winner]!]) }, [world.deathMatch, "bury"]);
    serve(t, [{ tx: decided, vout: 1, spentBy: bury }, { tx: decided, vout: 2, spentBy: bury }, { tx: bury, createdAt: DIED }, { tx: bury, vout: 1 + b.winner }]);
    const [survivor, dead] = await Promise.all([winner, loser].map((s) => fateOf(world, s)));
    assert.equal(survivor, undefined, kind);
    assert.ok(dead?.kind === "buried", kind);
    assert.deepEqual([dead.by, dead.txid, dead.at], [winner, bury.id, DIED], kind);
    const { seed, a, b: side, rounds } = dead.fight;
    assert.ok("genome" in side);
    assert.equal(fight(seed, block(a.genome, a.level), block(side.genome, side.level), rounds).winner, b.winner, `${kind}: the replay's winner`);
    const won = (await historyOf(world, winner)).outings.map((o) => o.kind === "deathMatch" && [o.against, o.won, o.how, o.stake]);
    assert.deepEqual(won, [[loser, true, "fight", BigInt(b.stake)]], kind);
    const other = txOf([pool, kept(winner + 1n)], {}, [world.deathMatch, "bury"]);
    serve(t, [{ tx: decided, vout: 2 - b.winner, spentBy: other }]);
    await assert.rejects(fateOf(world, loser), /does not keep hero/, kind);
  }
});

test("a zero-stake duel the acceptor's held Swift Boots decided is won by the side the module's run settles for, and its replay arms that item", async (t) => {
  const b = duel.gear.boots, sheets = raw(duel.heroes.map((h) => h.sheet)), records = raw(b.revealed) as [Uint8Array, Uint8Array];
  const pair = sheets.map((s, slot) => ({ serial: decode(Sheet, s).serial, slot, sheet: decode(Sheet, s), state: decode(State, hex.decode(b.states[slot]!)) })) as unknown as Pair;
  let o = ran(pair, records, duel.roundCap);
  while (!o.over) o = ran(pair, o.next.map((r) => encode(Roll, r)) as [Uint8Array, Uint8Array], duel.roundCap);
  const bare = pair.map((h) => block(h.sheet.genome as Uint8Array, levelOf(h.state.xp as bigint)));
  assert.notEqual(fight(records[0].subarray(41, 73), bare[0]!, bare[1]!, duel.roundCap).winner, o.winner, "fought bare, the other side wins");
  // At its value floor a coin stakes nothing, so only the fight can say who won.
  const floor = pair[0].state.valueFloor as bigint, pool = { script: world.duel.pkScript };
  const kept = (h: Pair[number]) => ({ script: world.heroScript(h.serial), units: h.serial, amount: floor });
  const revealed = txOf([pool, ...pair.map(kept)], { [Sheet.type]: sheets, [State.type]: sessionStates(b.states, world.duel), [Roll.type]: records }, [world.duel, "reveal"]);
  const settled = txOf([pool, ...pair.map(kept)], { [Sheet.type]: sheets, [State.type]: raw(b.cleared) }, [world.duel, "run"]);
  serve(t, [{ tx: revealed, vout: 1, spentBy: settled }, { tx: revealed, vout: 2, spentBy: settled }, { tx: settled, vout: 1 }, { tx: settled, vout: 2 }]);
  const told = (h: History) => h.outings.map((x) => x.kind === "duel" && [x.how, x.stake, x.won, x.fight && "genome" in x.fight.b && [x.fight.a.item, x.fight.b.item]]);
  const histories = await Promise.all(pair.map((h) => historyOf(world, h.serial)));
  assert.deepEqual(histories.map(told), [[["fight", 0n, o.winner === 0, [0, 3]]], [["fight", 0n, o.winner === 1, [0, 3]]]], "challenger, then acceptor");
  for (const [i, history] of histories.entries()) {
    const match = history.outings[0];
    assert.ok(match?.kind === "duel");
    assert.equal(match.challenger, i === 0);
    assert.equal(match.rivalKey, hex.encode(pair[1 - i]!.sheet.ownerKey as Uint8Array));
  }
});

function hunts(serial: bigint, n: number): Row[] {
  const txs = [keeps(serial), ...Array.from({ length: n }, (_, i) => hunt(serial, i))];
  return txs.map((tx, i) => {
    const next = txs[i + 1];
    return { tx, createdAt: NOW - 3600 + i, ...(next && { spentBy: next }) };
  });
}

test("history lists the latest outings newest first, up to its limit, and says older ones are not shown", async (t) => {
  serve(t, hunts(S + 3n, 12));
  const h = await historyOf(world, S + 3n);
  assert.deepEqual(h.outings.map((o) => o.kind === "hunt" && [o.trophy, o.won]), [11, 10, 9, 8, 7, 6, 5, 4, 3, 2].map((i) => [BigInt(i), i % 2 === 1]));
  assert.equal(h.older, true);
});

test("one history walk reads at most HISTORY_READS transactions, however long the hero lived", async (t) => {
  const read = serve(t, hunts(S + 4n, 3 * HISTORY_READS));
  const h = await historyOf(world, S + 4n, 1000);
  assert.ok(read.length <= HISTORY_READS, `${read.length} reads`);
  assert.deepEqual([h.outings.length, h.older], [HISTORY_READS - 1, true]);
});

test("a history cursor resumes before the last outing, even after another fight", async (t) => {
  const serial = S + 11n;
  const rows = hunts(serial, 35);
  const read = serve(t, rows);
  const first = await historyOf(world, serial);
  assert.ok(first.cursor);
  const next = hunt(serial, 35);
  rows[rows.length - 1] = { ...rows[rows.length - 1]!, spentBy: next };
  rows.push({ tx: next });
  const rest = await historyOf(world, serial, 100, first.cursor);
  assert.equal(rest.older, false);
  assert.equal(rest.cursor, undefined);
  assert.deepEqual([...first.outings, ...rest.outings].map((o) => o.txid), rows.slice(1, -1).reverse().map((r) => r.tx.id));
  assert.equal(read.length, 36);
  await assert.rejects(historyOf(world, serial, 10, "missing"), /no longer listed/);
});

test("history walks on past a renewal, which leaves no spender link, and says when it reached the first coin", async (t) => {
  const s = S + 5n, born = keeps(s), first = hunt(s, 1), renewed = keeps(s), second = hunt(s, 2);
  serve(t, [
    { tx: born, spentBy: first, createdAt: NOW - 400 }, { tx: first, settled: true, createdAt: NOW - 300 },
    { tx: renewed, spentBy: second, createdAt: NOW - 200 }, { tx: second, createdAt: NOW - 100 },
  ]);
  const h = await historyOf(world, s);
  assert.deepEqual([h.outings.map((o) => o.txid), h.older], [[second.id, first.id], false]);
});
