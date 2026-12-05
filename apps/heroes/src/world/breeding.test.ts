import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { schnorr } from "@noble/curves/secp256k1.js";
import { hex } from "@scure/base";
import { CSVMultisigTapscript } from "@arkade-os/sdk";
import { Mode, Roll, Sheet, State, decode, encode, type RecordData } from "@arkade/packet-state";
import fixture from "../../test/vm/testdata/breeding.json" with { type: "json" };
import { breedsOf, childGeneration, cooldownOf, mix } from "../engine/breed.ts";
import { Locus, expressed, hatchSeed } from "../engine/genome.ts";
import { RenewFirst, breed, hatch } from "./actions.ts";
import { heroOutput, p2tr } from "./address.ts";
import * as K from "./kernel.ts";
import type { Coin, Hero } from "./ledger.ts";
import { instantiate, type Deps } from "./world.ts";

const fill = (n: number, b: number) => new Uint8Array(n).fill(b);
const sha = (...p: Uint8Array[]) => new Uint8Array(createHash("sha256").update(Buffer.concat(p)).digest());
const le = (v: bigint, n: number) => Uint8Array.from({ length: n }, (_, i) => Number((v >> BigInt(8 * i)) & 0xffn));
const actionDomain = new TextEncoder().encode("arkade-heroes\0");
const caseOf = (name: string) => fixture.cases.find((c) => c.name === name)!;
const parentOf = (p: { sheet: string; state: string }) => ({ sheet: decode(Sheet, hex.decode(p.sheet)), state: decode(State, hex.decode(p.state)) });
const stud = caseOf("stud");
const dam = parentOf(stud.dam);
const sire = parentOf(stud.sire);
const worldId = sha(new TextEncoder().encode("vm-fixture/world"));
const egg = BigInt(fixture.lane.egg);
const t = BigInt(stud.t);

test("the breed digest covers the dam's seq, the sire and its sheet, the round, both fees and the deadline", () => {
  const b = {
    worldId, dam: dam.sheet.serial as bigint, seq: dam.state.seq as bigint, sire: sire.sheet.serial as bigint, sireSheet: sire.sheet,
    round: BigInt(stud.round), fee: BigInt(stud.fee), studFee: BigInt(stud.studFee), notAfter: BigInt(stud.notAfter),
  };
  const actual = K.breedDigest(b);
  assert.equal(hex.encode(actual), stud.digest);
  assert.deepEqual(actual, sha(actionDomain, worldId, le(19n, 1), le(b.dam, 8), le(b.seq, 4), le(b.sire, 8),
    sha(encode(Sheet, sire.sheet)), le(b.round, 8), le(b.fee, 8), le(b.studFee, 8), le(b.notAfter, 5)));
  for (const change of [{ seq: b.seq + 1n }, { sire: b.sire + 1n }, { sireSheet: { ...sire.sheet, generation: 1n } }, { round: 1n }, { fee: 1n }, { studFee: 0n }, { notAfter: 1n }])
    assert.notDeepEqual(K.breedDigest({ ...b, ...change }), actual);
});

test("the stud offer digest covers the sire's epoch, the stud fee and the expiry", () => {
  const s = { worldId, serial: sire.sheet.serial as bigint, epoch: sire.state.epoch as bigint, studFee: BigInt(stud.studFee), expiry: BigInt(stud.expiry) };
  const actual = K.studDigest(s);
  assert.equal(hex.encode(actual), stud.studDigest);
  assert.deepEqual(actual, sha(actionDomain, worldId, le(20n, 1), le(s.serial, 8), le(s.epoch, 2), le(s.studFee, 8), le(s.expiry, 5)));
  for (const change of [{ epoch: s.epoch + 1n }, { studFee: 0n }, { expiry: 1n }]) assert.notDeepEqual(K.studDigest({ ...s, ...change }), actual);
});

test("a bred egg's records sit at the offsets breed pins", () => {
  const sheet = encode(Sheet, K.bredEggSheet(egg, dam.sheet, sire.sheet));
  assert.deepEqual(sheet.slice(0, 8), le(egg, 8));
  assert.deepEqual(sheet.slice(8, 72), encode(Sheet, dam.sheet).slice(8, 72));
  assert.deepEqual(sheet.slice(72, 104), fill(32, 0));
  assert.deepEqual(sheet.slice(104, 112), le(sire.sheet.serial as bigint, 8));
  assert.deepEqual(sheet.slice(112, 120), le(dam.sheet.serial as bigint, 8));
  assert.deepEqual(sheet.slice(120), le(1n, 2));
  const state = encode(State, K.bredEggState(egg, 22_936_000n));
  assert.deepEqual(state, encode(State, { ...K.eggState(egg, 22_936_000n), breedsLeft: 0n }));
  assert.equal(state[20], 0);
  assert.equal(state[31], 1);
  const roll = encode(Roll, K.breedRoll(egg, dam.sheet, sire.sheet));
  assert.deepEqual(roll, hex.decode(stud.roll));
  assert.deepEqual(roll.slice(8, 10), Uint8Array.of(0, 0));
  assert.deepEqual(roll.slice(10, 42), sire.sheet.genome);
  assert.deepEqual(roll.slice(42, 74), dam.sheet.genome);
  assert.deepEqual(roll.slice(74), fill(22, 0));
  const capped = (g: bigint) => ({ ...dam.sheet, generation: g });
  assert.equal(K.bredEggSheet(egg, capped(65_534n), sire.sheet).generation, 65_535n);
  assert.equal(K.bredEggSheet(egg, capped(65_535n), capped(65_535n)).generation, 65_535n);
  assert.equal(encode(Roll, K.breedRoll(egg, caseRecords("kin").dam.sheet, caseRecords("kin").sire.sheet))[9], 1);
});

function caseRecords(name: string) {
  const c = caseOf(name);
  return { dam: parentOf(c.dam), sire: parentOf(c.sire) };
}

test("each parent spends a breed and cools down by its own vitality and generation; only the dam's seq moves", () => {
  const cooldown = (s: RecordData) => BigInt(cooldownOf(expressed(s.genome as Uint8Array, Locus.VITALITY), Number(s.generation)));
  for (const name of ["stud", "generations-4x5", "generation-65534"]) {
    const { dam, sire } = caseRecords(name);
    const d = K.damBred(dam.sheet, dam.state, t);
    const s = K.sireBred(sire.sheet, sire.state, t);
    assert.deepEqual(d, { ...dam.state, fertileAt: t + cooldown(dam.sheet), breedsLeft: (dam.state.breedsLeft as bigint) - 1n, seq: (dam.state.seq as bigint) + 1n });
    assert.deepEqual(s, { ...sire.state, fertileAt: t + cooldown(sire.sheet), breedsLeft: (sire.state.breedsLeft as bigint) - 1n });
    assert.deepEqual([encode(State, d), encode(State, s)].map((b) => hex.encode(b)), caseOf(name).states.slice(0, 2));
  }
  assert.throws(() => K.damBred(dam.sheet, { ...dam.state, mode: Mode.EGG }, t), /hero idle/);
  assert.throws(() => K.sireBred(sire.sheet, { ...sire.state, fertileAt: t + 1n }, t), /fertile/);
  assert.throws(() => K.damBred(dam.sheet, { ...dam.state, breedsLeft: 0n }, t), /breeds left/);
  assert.throws(() => K.damBred(dam.sheet, { ...dam.state, seq: (1n << 32n) - 1n }, t), /overflows 4 bytes/);
  const last = K.sireBred(sire.sheet, { ...sire.state, fertileAt: t, breedsLeft: 1n }, t);
  assert.equal(last.breedsLeft, 0n);
});

test("a bred egg hatches by mix over its roll, idle, its round kept, breedsLeft by the child's vitality", () => {
  for (const c of fixture.cases) {
    const sheet = decode(Sheet, hex.decode(c.sheets[2]!));
    const state = decode(State, hex.decode(c.states[2]!));
    const roll = decode(Roll, hex.decode(c.roll));
    const sig = fill(64, 0x5c);
    const h = K.hatchedBred(sheet, state, roll, sig);
    const data = roll.data as Uint8Array;
    const { genome } = mix(hatchSeed(sig, egg), data.subarray(1, 33), data.subarray(33, 65), c.generation, data[0] === 1);
    assert.equal(h.state.modeRound, BigInt(c.round));
    assert.deepEqual(h.sheet, { ...sheet, genome });
    assert.deepEqual(h.state, { ...state, mode: Mode.IDLE, breedsLeft: BigInt(breedsOf(expressed(genome, Locus.VITALITY), c.generation)) });
    assert.equal(childGeneration(Number(parentOf(c.dam).sheet.generation), Number(parentOf(c.sire).sheet.generation)), c.generation);
  }
});

const key = schnorr.getPublicKey(fill(32, 1));
const deps: Deps = {
  operator: { getInfo: async () => ({
    signerPubkey: "02" + hex.encode(key), network: "regtest",
    checkpointTapscript: hex.encode(CSVMultisigTapscript.encode({ timelock: { type: "blocks", value: 10n }, pubkeys: [key] }).script),
    unilateralExitDelay: 10n,
  }) } as Deps["operator"],
  indexer: {} as Deps["indexer"],
};
const treasury = fill(32, 0xbb);
const world = await instantiate({
  network: "regtest", operator: "http://localhost:7070", signer: "02" + hex.encode(key), genesis: "41".repeat(32), publisher: hex.encode(key),
  renewWindow: 43_200, lanes: [{ id: 3n, seqSupply: 1000n, treasury: hex.encode(treasury), price: 10_000n, script: "", breedPrice: 2_000n }],
  wilds: { trophy: "ab".repeat(32) + "0000", stockWindow: 50_400 }, duel: { poolWindow: 68_400, roundCap: 20 }, deathMatch: { poolWindow: 68_400 },
}, deps);
const coin = (script: Uint8Array, value: number, assets: Record<string, bigint>): Coin => ({
  txid: "00".repeat(32), vout: 0, value, script: hex.encode(script), isSpent: false, isUnrolled: false, arkTxId: "", expiresAt: 0, commitmentTxids: [],
  assets: Object.entries(assets).map(([assetId, amount]) => ({ assetId, amount: String(amount) })),
});
const heroOf = (p: { sheet: RecordData; state: RecordData }, slot = 0, value = 5_330): Hero => {
  const serial = p.sheet.serial as bigint;
  return { serial, slot, coin: { ...coin(world.heroScript(serial), value, { [world.assets.hero]: serial }), expiresAt: Number(t) + 86_016 }, sheet: p.sheet, state: p.state };
};
const lane = coin(world.lane(3n).pkScript, 1_000, { [world.assets.heroCtrl]: 1n, [world.assets.seq]: 990n, [world.assets.gen0]: 40n });
const terms = (c: ReturnType<typeof caseOf>) => ({
  t: BigInt(c.t), round: c.round, fee: BigInt(c.fee), studFee: BigInt(c.studFee), notAfter: BigInt(c.notAfter), sig: hex.decode(c.sig),
  ...(c.studSig && { stud: { expiry: BigInt(c.expiry), sig: hex.decode(c.studSig) } }),
});
const deltas = (assets: NonNullable<ReturnType<typeof breed>["spec"]["assets"]>) => Object.fromEntries(assets.map((a) => [
  String(a.assetId), a.outputs.reduce((n, o) => n + BigInt(o.amount), 0n) - a.inputs.reduce((n, i) => n + BigInt(i.amount), 0n),
]));

test("breed builds the transaction the VM rows accept, byte for byte", () => {
  const spend = breed(world, heroOf(dam), heroOf(sire), lane, terms(stud));
  const parity = heroOutput(world.heroConstants, egg).parity;
  assert.deepEqual(spend.legs.map((l) => l.fn), ["breed", "mate", "spawn"]);
  assert.deepEqual(spend.legs[0]!.args, [0n, 0n, egg, t, BigInt(stud.round), 2_000n, 1_000n, BigInt(stud.notAfter), hex.decode(stud.sig),
    BigInt(stud.expiry), hex.decode(stud.studSig)]);
  assert.deepEqual(spend.legs[2]!.args, [parity]);
  const { outputs, packets, assets } = spend.spec;
  assert.deepEqual(outputs.map((o) => o.amount), [2_000n, 5_330n, 330n, 1_000n, 2_000n, 1_000n]);
  assert.deepEqual(outputs.map((o) => hex.encode(o.script)), [
    world.heroScript(dam.sheet.serial as bigint), world.heroScript(sire.sheet.serial as bigint), world.heroScript(egg),
    world.lane(3n).pkScript, p2tr(treasury), p2tr(sire.sheet.ownerProgram as Uint8Array),
  ].map((s) => hex.encode(s)));
  assert.equal(hex.encode(packets![Sheet.type]!), stud.sheets.join(""));
  assert.equal(hex.encode(packets![State.type]!), stud.states.join(""));
  assert.equal(hex.encode(packets![Roll.type]!), stud.roll);
  assert.deepEqual(deltas(assets!), { [world.assets.hero]: egg, [world.assets.heroCtrl]: 0n, [world.assets.seq]: -1n, [world.assets.gen0]: 0n });
  const kept = assets!.find((a) => a.assetId === world.assets.seq)!;
  assert.deepEqual(kept.outputs, [{ vout: 3, amount: 989n }]);

  const same = caseOf("same-owner");
  const one = breed(world, heroOf(parentOf(same.dam)), heroOf(parentOf(same.sire)), lane, terms(same));
  assert.deepEqual(one.spec.outputs.map((o) => o.amount), [3_000n, 5_330n, 330n, 1_000n, 2_000n]);
  assert.deepEqual(one.legs[0]!.args!.slice(-2), [0n, new Uint8Array(0)]);
});

test("breed takes a lane's last SEQ unit by burning it, leaving the SEQ output entry out", () => {
  const last = coin(world.lane(3n).pkScript, 1_000, { [world.assets.heroCtrl]: 1n, [world.assets.seq]: 1n, [world.assets.gen0]: 40n });
  const { legs, spec } = breed(world, heroOf(dam), heroOf(sire), last, terms(stud));
  const serial = K.serialOf(3n, 999n);
  assert.equal(legs[0]!.args![2], serial);
  assert.deepEqual(spec.assets!.find((a) => a.assetId === world.assets.seq), { assetId: world.assets.seq, inputs: [{ vin: 2, amount: 1n }], outputs: [] });
  assert.deepEqual(deltas(spec.assets!), { [world.assets.hero]: serial, [world.assets.heroCtrl]: 0n, [world.assets.seq]: -1n, [world.assets.gen0]: 0n });
});

test("breed refuses a fee other than the lane's price, a short purse and one hero twice", () => {
  assert.throws(() => breed(world, heroOf(dam), heroOf(sire), lane, { ...terms(stud), fee: 2_001n }), /breed price 2000/);
  assert.throws(() => breed(world, heroOf(dam, 0, 3_659), heroOf(sire), lane, terms(stud)), /purse pays the breeding/);
  assert.doesNotThrow(() => breed(world, heroOf(dam, 0, 3_660), heroOf(sire), lane, terms(stud)));
  assert.throws(() => breed(world, heroOf(dam), heroOf(dam), lane, terms(stud)), /distinct heroes/);
});

test("breed refuses a dam or a sire whose coin is in its renewal window by t plus ENTRY_SLACK", () => {
  const left = (p: typeof dam, s: number): Hero => {
    const h = heroOf(p);
    return { ...h, coin: { ...h.coin, expiresAt: Number(t + K.ENTRY_SLACK) + world.manifest.renewWindow + s } };
  };
  const refused = (p: typeof dam) => (e: unknown) => e instanceof RenewFirst && e.serial === p.sheet.serial;
  assert.throws(() => breed(world, left(dam, -1), heroOf(sire), lane, terms(stud)), refused(dam));
  assert.throws(() => breed(world, heroOf(dam), left(sire, -1), lane, terms(stud)), refused(sire));
  assert.doesNotThrow(() => breed(world, left(dam, 0), left(sire, 0), lane, terms(stud)));
});

test("hatch takes the bred path for a bred egg, which needs its roll, and the first-generation path otherwise", () => {
  const eggHero: Hero = { ...heroOf({ sheet: decode(Sheet, hex.decode(stud.sheets[2]!)), state: decode(State, hex.decode(stud.states[2]!)) }, 2, 330) };
  const sig = fill(64, 0x5c);
  assert.throws(() => hatch(world, eggHero, sig), /a bred egg hatches with its roll record/);
  const bred = hatch(world, { ...eggHero, roll: decode(Roll, hex.decode(stud.roll)) }, sig);
  assert.equal(bred.legs[0]!.fn, "hatchBred");
  assert.deepEqual(bred.legs[0]!.args, [2n, sig]);
  const next = K.hatchedBred(eggHero.sheet, eggHero.state, decode(Roll, hex.decode(stud.roll)), sig);
  assert.equal(hex.encode(bred.spec.packets![Sheet.type]!), hex.encode(encode(Sheet, next.sheet)));
  assert.equal(hex.encode(bred.spec.packets![State.type]!), hex.encode(encode(State, next.state)));
  assert.equal(bred.spec.packets![Roll.type], undefined);
  const first = { ...eggHero, sheet: K.eggSheet(egg, fill(32, 1), fill(32, 2)), state: K.eggState(egg, 9n) };
  assert.equal(hatch(world, first, sig).legs[0]!.fn, "hatch");
});
