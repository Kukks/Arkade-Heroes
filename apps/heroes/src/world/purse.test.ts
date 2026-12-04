import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { hex } from "@scure/base";
import { Mode, State, decode, encode, type RecordData } from "@arkade/packet-state";
import kernel from "../../test/vm/testdata/kernel.json" with { type: "json" };
import purse from "../../test/vm/testdata/purse.json" with { type: "json" };
import * as K from "./kernel.ts";

const sha = (...p: Uint8Array[]) => new Uint8Array(createHash("sha256").update(Buffer.concat(p)).digest());
const le = (v: bigint, n: number) => Uint8Array.from({ length: n }, (_, i) => Number((v >> BigInt(8 * i)) & 0xffn));
const moved = (before: RecordData, after: RecordData) => Object.keys(after).filter((k) => String(before[k]) !== String(after[k])).sort();

const worldId = hex.decode(kernel.worldId);
const serial = BigInt(kernel.hero.serial);
const idle = decode(State, hex.decode(kernel.hero.idle.state));
const seq = idle.seq as bigint;
const notAfter = BigInt(purse.notAfter);
const target = { worldId, serial, seq, notAfter };
const layout = (code: bigint, ...params: Uint8Array[]) =>
  sha(new TextEncoder().encode("arkade-heroes\0"), worldId, le(code, 1), le(serial, 8), le(seq, 4), ...params, le(notAfter, 5));

test("each purse digest agrees with the VM fixture and its signed field layout", () => {
  const { withdraw: w, deposit: d, train: r } = purse;
  const toProgram = hex.decode(w.toProgram), fund = { txid: hex.decode(purse.fund.txid), vout: BigInt(purse.fund.vout) };
  assert.deepEqual(toProgram, hex.decode(kernel.keys.receiver.program));
  for (const [name, actual, expected] of [
    ["withdraw", K.withdrawDigest({ ...target, amount: BigInt(w.amount), toProgram }), layout(2n, le(BigInt(w.amount), 8), toProgram)],
    ["deposit", K.depositDigest({ ...target, amount: BigInt(d.amount), fund }), layout(3n, le(BigInt(d.amount), 8), fund.txid, le(fund.vout, 4))],
    ["train", K.trainDigest({ ...target, energy: BigInt(r.energy) }), layout(4n, le(BigInt(r.energy), 2))],
    ["bump", K.bumpDigest(target), layout(5n)],
  ] as const) {
    assert.equal(hex.encode(actual), purse[name].digest, name);
    assert.deepEqual(actual, expected, name);
  }
  assert.throws(() => K.depositDigest({ ...target, amount: 1n, fund: { ...fund, txid: fund.txid.subarray(1) } }), /expected 32 bytes/);
  assert.throws(() => K.depositDigest({ ...target, amount: 1n, fund: { ...fund, vout: 1n << 32n } }), /overflows 4 bytes/);
});

test("each purse builder moves only its own fields and agrees with the VM fixture", () => {
  const t = BigInt(purse.train.t), energy = BigInt(purse.train.energy);
  for (const [name, next, fields] of [
    ["withdraw", K.withdrawn(idle), ["seq"]],
    ["deposit", K.deposited(idle), ["seq"]],
    ["train", K.trained(idle, t, energy), ["energyAt", "seq", "xp"]],
    ["bump", K.bumped(idle), ["epoch", "seq"]],
  ] as const) {
    assert.equal(hex.encode(encode(State, next)), purse[name].state, name);
    assert.deepEqual(moved(idle, next), fields, name);
    assert.equal(next.seq, seq + 1n, name);
  }
  assert.equal(K.trained(idle, t, energy).xp, (idle.xp as bigint) + energy * 10n);
  assert.equal(K.bumped(idle).epoch, (idle.epoch as bigint) + 1n);
});

test("the purse builders refuse what the scripts refuse", () => {
  const t = 2_500_000_000n;
  const charged = { ...idle, energyAt: t - 7n * 360n - 359n };
  assert.equal(K.trained(charged, t, 7n).energyAt, t - 359n);
  assert.throws(() => K.trained(charged, t, 8n), /enough energy/);
  assert.equal(K.trained(idle, t, 100n).energyAt, t);
  assert.throws(() => K.trained(idle, t, 101n), /enough energy/);
  assert.throws(() => K.trained(idle, t, 0n), /energy at least 1/);
  assert.equal(K.trained({ ...idle, xp: (1n << 32n) - 71n }, t, 7n).xp, (1n << 32n) - 1n);
  assert.throws(() => K.trained({ ...idle, xp: (1n << 32n) - 70n }, t, 7n), /overflows 4 bytes/);
  assert.throws(() => K.bumped({ ...idle, epoch: 65_535n }), /overflows 2 bytes/);
  assert.throws(() => K.withdrawn({ ...idle, seq: (1n << 32n) - 1n }), /overflows 4 bytes/);
  for (const mode of [Mode.EGG, Mode.SESSION]) {
    for (const build of [K.withdrawn, K.deposited, K.bumped, (s: RecordData) => K.trained(s, t, 1n)])
      assert.throws(() => build({ ...idle, mode }), /hero idle/);
  }
});
