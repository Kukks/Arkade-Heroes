import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { hex } from "@scure/base";
import { Mode, Roll, Sheet, State, decode, encode } from "@arkade/packet-state";
import fixture from "../../test/vm/testdata/kernel.json" with { type: "json" };
import death from "../../test/vm/testdata/death.json" with { type: "json" };
import { absorb, absorbBounded } from "../engine/breed.ts";
import attestRetire from "../../test/vm/testdata/attest-retire.json" with { type: "json" };
import bag from "../../test/vm/testdata/bag.json" with { type: "json" };
import { COMMON, gen0Genome, hatchSeed } from "../engine/genome.ts";
import * as K from "./kernel.ts";

const fill = (n: number, b: number) => new Uint8Array(n).fill(b);
const sha = (...p: Uint8Array[]) => new Uint8Array(createHash("sha256").update(Buffer.concat(p)).digest());
const le = (v: bigint, n: number) => Uint8Array.from({ length: n }, (_, i) => Number((v >> BigInt(8 * i)) & 0xffn));

test("serials start at BASE and step by lane", () => {
  assert.equal(K.serialOf(0n, 0n), 4_294_967_296n);
  assert.equal(K.serialOf(3n, 10n), 4n * 4_294_967_296n + 10n);
});

test("an egg's records sit at the offsets the scripts slice", () => {
  const serial = K.serialOf(0n, 7n);
  const sheet = encode(Sheet, K.eggSheet(serial, fill(32, 0xaa), fill(32, 0xbb)));
  const state = encode(State, K.eggState(serial, 22_936_000n));
  assert.deepEqual(sheet.slice(0, 8), le(serial, 8));
  assert.deepEqual(sheet.slice(8, 40), fill(32, 0xaa));
  assert.deepEqual(sheet.slice(40, 72), fill(32, 0xbb));
  assert.deepEqual(sheet.slice(72), fill(50, 0));
  assert.equal(state[20], 7);
  assert.equal(state[31], 1);
  assert.deepEqual(state.slice(32, 40), le(22_936_000n, 8));
  assert.deepEqual(state.slice(40), fill(71, 0));
});

test("hatching writes a common-only genome from sha256(sig | serial) and keeps the round it was pinned to", () => {
  const serial = K.serialOf(0n, 7n);
  const sig = fill(64, 0x5c);
  const h = K.hatched(K.eggSheet(serial, fill(32, 1), fill(32, 2)), K.eggState(serial, 9n), sig);
  const seed = sha(sig, le(serial, 8));
  assert.deepEqual(hatchSeed(sig, serial), seed);
  assert.deepEqual(h.sheet.genome, gen0Genome(seed));
  assert.ok((h.sheet.genome as Uint8Array).every((b, i) => b === seed[i]! % COMMON && b < COMMON));
  assert.equal(h.state.mode, 0n);
  assert.equal(h.state.modeRound, 9n);
});

test("absorbing changes only the genome, to the engine's absorption of the dead hero's", () => {
  const sheet = (h: string) => decode(Sheet, hex.decode(h));
  const [survivor, dead, seed] = [sheet(death.survivor), sheet(death.dead), hex.decode(death.seed)];
  const genome = absorb(seed, survivor.genome as Uint8Array, dead.genome as Uint8Array, death.chance);
  const after = K.absorbed(survivor, dead, seed, death.chance);
  assert.deepEqual(after, { ...survivor, genome });
  assert.notDeepEqual(genome, survivor.genome);
  assert.ok(absorbBounded(survivor.genome as Uint8Array, genome, dead.genome as Uint8Array));
  assert.equal(hex.encode(encode(Sheet, after)), death.absorbed);
});

test("the transfer digest covers the new key, the new program, seq and the deadline", () => {
  const t = { worldId: fill(32, 9), serial: 5n, seq: 4n, newKey: fill(32, 1), newProgram: fill(32, 2), notAfter: 1_900_000_000n };
  const expect = sha(
    new TextEncoder().encode("arkade-heroes"), le(0n, 1), t.worldId, le(1n, 1), le(5n, 8), le(4n, 4),
    t.newKey, t.newProgram, le(t.notAfter, 5),
  );
  assert.deepEqual(K.transferDigest(t), expect);
  for (const change of [{ newKey: fill(32, 3) }, { newProgram: fill(32, 3) }, { seq: 5n }, { notAfter: 1n }])
    assert.notDeepEqual(K.transferDigest({ ...t, ...change }), expect);
});

const session = fixture.sessions;
const serial = BigInt(fixture.hero.serial);
const ordererSheet = decode(Sheet, hex.decode(session.idle.sheet));
const ordererState = decode(State, hex.decode(session.idle.state));
const acceptorState = decode(State, hex.decode(session.pair.idle.state));
const terms = {
  module: hex.decode(session.terms.module), stake: BigInt(session.terms.stake), death: BigInt(session.terms.death),
  energy: BigInt(session.terms.energy), length: BigInt(session.terms.length), terms: hex.decode(session.terms.terms),
};
const worldId = hex.decode(fixture.worldId);
const nonce = BigInt(session.pair.nonce);
const expiry = BigInt(session.pair.expiry);
const notAfter = BigInt(session.notAfter);
const acceptSerial = BigInt(session.pair.serial);
const acceptTerms = hex.decode(session.pair.acceptTerms);
const acceptNotAfter = BigInt(session.pair.acceptNotAfter);
const orderDigest = hex.decode(session.pair.orderDigest);
const actionDomain = new TextEncoder().encode("arkade-heroes\0");
const packedTerms = [terms.module, le(terms.stake, 8), le(terms.death, 1), le(terms.energy, 2), le(terms.length, 4), terms.terms];

test("the entry digest agrees with the VM fixture and its signed field layout", () => {
  const seq = ordererState.seq as bigint;
  const actual = K.enterDigest({ ...terms, worldId, serial, seq, notAfter });
  assert.equal(hex.encode(actual), session.entry.digest);
  assert.deepEqual(actual, sha(actionDomain, worldId, le(0x10n, 1), le(serial, 8), le(seq, 4), ...packedTerms, le(notAfter, 5)));
});

test("the order digest agrees with the VM fixture and its signed field layout", () => {
  const epoch = ordererState.epoch as bigint;
  const actual = K.orderDigest({ ...terms, worldId, serial, epoch, nonce, expiry });
  assert.deepEqual(actual, orderDigest);
  assert.deepEqual(actual, sha(actionDomain, worldId, le(0x11n, 1), le(serial, 8), le(epoch, 2), le(nonce, 4), ...packedTerms, le(expiry, 5)));
});

test("the acceptance digest agrees with the VM fixture and binds the orderer's current records", () => {
  const seq = acceptorState.seq as bigint;
  const fields = { worldId, serial: acceptSerial, seq, orderDigest, acceptTerms, ordererSheet, ordererState, acceptNotAfter };
  const actual = K.acceptDigest(fields);
  const orderer = sha(hex.decode(session.idle.sheet), hex.decode(session.idle.state));
  assert.equal(hex.encode(actual), session.pair.acceptDigest);
  assert.deepEqual(actual, sha(actionDomain, worldId, le(0x12n, 1), le(acceptSerial, 8), le(seq, 4), orderDigest, acceptTerms, orderer, le(acceptNotAfter, 5)));
  assert.notDeepEqual(K.acceptDigest({ ...fields, ordererState: { ...ordererState, xp: 0n } }), actual);
});

test("energy rounds down to whole units and caps after a full recharge", () => {
  const t = ordererState.energyAt as bigint;
  for (const [elapsed, expected] of [[-1n, 0n], [0n, 0n], [359n, 0n], [360n, 1n], [719n, 1n], [35_999n, 99n], [36_000n, 100n], [36_360n, 100n]] as const) {
    assert.equal(K.energyAt(ordererState, t + elapsed), expected);
  }
  assert.equal(K.energyAt(ordererState, Number(t) + 360), 1n);
});

test("entry charges exactly the available energy and checks unsigned record widths", () => {
  const t = 2_500_000_000n;
  const state = { ...ordererState, energyAt: t - 719n };
  const s = { ...terms, t, value: 5_330n, seq: 6n, sessionNonce: 4n, sessionId: K.sessionId(serial, 4n), partner: 0n, energy: 1n };
  const next = K.entered(state, s);
  assert.equal(next.energyAt, t - 359n);
  assert.equal(next.xp, (ordererState.xp as bigint) + 10n);
  assert.equal(next.modeRound, ordererState.modeRound);
  assert.throws(() => K.entered(state, { ...s, energy: 2n }), /enough energy/);
  assert.throws(() => K.entered({ ...state, xp: (1n << 32n) - 1n }, s), /overflows 4 bytes/);
  assert.throws(() => K.entered(state, { ...s, seq: 1n << 32n }), /overflows 4 bytes/);
  assert.throws(() => K.entered(state, { ...s, t: 1n << 32n }), /overflows 4 bytes/);
  assert.throws(() => K.sessionId(serial, 1n << 32n), /field overflows/);
  assert.equal(hex.encode(encode(Roll, K.entryRoll(serial, 0, terms.terms))), session.entry.roll);
});

const idle = decode(State, hex.decode(fixture.hero.idle.state));
const at = { worldId, serial, seq: idle.seq as bigint, notAfter: BigInt(attestRetire.notAfter) };
const layout = (code: bigint, ...params: Uint8Array[]) =>
  sha(actionDomain, worldId, le(code, 1), le(serial, 8), le(at.seq, 4), ...params, le(at.notAfter, 5));

test("the attest and retire digests agree with the VM fixture and their signed field layout", () => {
  const { attest, retire, migrate } = attestRetire;
  const readerHash = hex.decode(attest.readerHash), destination = hex.decode(migrate.destination);
  const reader = { txid: hex.decode(attest.reader.txid), vout: BigInt(attest.reader.vout) };
  const payout = hex.decode(attestRetire.payout), none = new Uint8Array(32);
  assert.deepEqual(payout, hex.decode(fixture.keys.owner.program));
  for (const [name, actual, expected, digest] of [
    ["attest", K.attestDigest({ ...at, readerHash, reader }), layout(8n, readerHash, reader.txid, le(reader.vout, 4)), attest.digest],
    ["retire", K.retireDigest({ ...at, destination: none, payout }), layout(9n, none, payout), retire.digest],
    ["migrate", K.retireDigest({ ...at, destination, payout }), layout(9n, destination, payout), migrate.digest],
  ] as const) {
    assert.equal(hex.encode(actual), digest, name);
    assert.deepEqual(actual, expected, name);
  }
  assert.throws(() => K.retireDigest({ ...at, destination: none, payout: payout.slice(1) }), /expected 32 bytes/);
});

test("attesting advances seq and nothing else, and only from idle", () => {
  const next = K.attested(idle);
  assert.equal(hex.encode(encode(State, next)), attestRetire.attest.state);
  assert.deepEqual(Object.keys(next).filter((k) => String(idle[k]) !== String(next[k])), ["seq"]);
  for (const mode of [Mode.EGG, Mode.SESSION]) assert.throws(() => K.attested({ ...idle, mode }), /hero idle/);
});

test("the stash and unstash digests agree with the VM fixture and their signed field layout", () => {
  const asset = { txid: hex.decode(bag.asset.txid), gidx: BigInt(bag.asset.gidx) };
  const target = { ...at, notAfter: BigInt(bag.notAfter), asset }, toProgram = hex.decode(bag.unstash.toProgram);
  const named = (amount: bigint) => [asset.txid, le(asset.gidx, 2), le(amount, 8)];
  const fund = { txid: hex.decode(bag.fund.txid), vout: BigInt(bag.fund.vout) }, outpoint = [fund.txid, le(fund.vout, 4)];
  const [stashAmount, unstashAmount] = [BigInt(bag.stash.amount), BigInt(bag.unstash.amount)];
  const stash = K.stashDigest({ ...target, amount: stashAmount, fund });
  const unstash = K.unstashDigest({ ...target, amount: unstashAmount, toProgram });
  assert.equal(target.notAfter, at.notAfter);
  assert.equal(hex.encode(stash), bag.stash.digest);
  assert.deepEqual(stash, layout(6n, ...named(stashAmount), ...outpoint));
  assert.equal(hex.encode(unstash), bag.unstash.digest);
  assert.deepEqual(unstash, layout(7n, ...named(unstashAmount), toProgram));
  assert.deepEqual(toProgram, hex.decode(fixture.keys.receiver.program));
  assert.deepEqual(K.stashDigest({ ...target, amount: (1n << 64n) - 1n, fund }), layout(6n, ...named((1n << 64n) - 1n), ...outpoint));
  assert.throws(() => K.stashDigest({ ...target, amount: 1n << 64n, fund }), /overflows 8 bytes/);
  assert.throws(() => K.stashDigest({ ...target, amount: 1n, fund: { ...fund, txid: fund.txid.subarray(1) } }), /expected 32 bytes/);
  assert.throws(() => K.unstashDigest({ ...target, asset: { ...asset, gidx: 1n << 16n }, amount: 1n, toProgram }), /overflows 2 bytes/);
  assert.throws(() => K.unstashDigest({ ...target, amount: 1n, toProgram: toProgram.subarray(1) }), /expected 32 bytes/);
});

test("stashing and unstashing move only seq, and only on an idle hero", () => {
  for (const [build, step] of [[K.stashed, bag.stash], [K.unstashed, bag.unstash]] as const) {
    assert.deepEqual(build(idle), { ...idle, seq: (idle.seq as bigint) + 1n });
    assert.equal(hex.encode(encode(State, build(idle))), step.state);
    for (const mode of [Mode.EGG, Mode.SESSION]) assert.throws(() => build({ ...idle, mode }), /hero idle/);
    assert.throws(() => build({ ...idle, seq: (1n << 32n) - 1n }), /overflows 4 bytes/);
  }
});
