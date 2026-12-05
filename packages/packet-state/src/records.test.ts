import { test } from "node:test";
import assert from "node:assert/strict";
import { encode, decode, schema, Fields, type RecordData } from "./codec.ts";
import { Sheet, State, Roll, SHEET, STATE, ROLL } from "./records.ts";

const fill = (n: number, b: number) => new Uint8Array(n).fill(b);

test("the frozen widths are the packet lengths the contracts read", () => {
  assert.equal(Sheet.size, 122);
  assert.equal(State.size, 111);
  assert.equal(Roll.size, 96);
  assert.deepEqual([SHEET, STATE, ROLL], [0x48, 0x49, 0x4a]);
});

const sheet: RecordData = {
  serial: 4_294_967_296_007n,
  ownerKey: fill(32, 1),
  ownerProgram: fill(32, 2),
  genome: fill(32, 3),
  sire: 0n,
  dam: 0n,
  generation: 1n,
};

test("Sheet round-trips and serial is little-endian", () => {
  const b = encode(Sheet, sheet);
  assert.equal(b.length, 122);
  assert.equal(b[0], 0x07); // 4_294_967_296_007 = 0x3E8_0000_0007, LE low byte 0x07
  assert.deepEqual(decode(Sheet, b), sheet);
});

test("decode copies bytes fields out of a Buffer", () => {
  const wire = Buffer.from(encode(Sheet, sheet));
  const got = decode(Sheet, wire);
  wire.fill(0);
  assert.deepEqual(got, sheet);
});

test("State round-trips with every field at a distinct value", () => {
  const rec: RecordData = {
    serial: 5n, xp: 100n, energyAt: 1_700_000_000n, fertileAt: 1_700_000_500n,
    breedsLeft: 3n, seq: 7n, epoch: 2n, sessionNonce: 9n, mode: 2n, modeRound: 123456n,
    sessionModule: fill(32, 9), sessionId: fill(12, 8), partner: 6n, valueFloor: 330n,
    sessionFlags: 1n, sessionStart: 1_700_000_100n, sessionExpiry: 1_700_000_900n, sessionEnergy: 50n,
  };
  assert.deepEqual(decode(State, encode(State, rec)), rec);
});

test("Roll keeps its stage byte at offset 8", () => {
  const rec: RecordData = { serial: 5n, stage: 0n, data: fill(87, 0xaa) };
  const b = encode(Roll, rec);
  assert.equal(b[8], 0); // stage
  assert.deepEqual(decode(Roll, b), rec);
});

test("an int that overflows its width is refused", () => {
  assert.throws(() => encode(Roll, { serial: 1n << 64n, stage: 0n, data: fill(87, 0) }), /overflows 8 bytes/);
});

test("a bytes field of the wrong length is refused", () => {
  assert.throws(() => encode(Sheet, { ...sheet, genome: fill(31, 3) }), /must be 32 bytes/);
});

test("decode refuses the wrong total length", () => {
  assert.throws(() => decode(Sheet, fill(121, 0)), /expected 122 bytes, got 121/);
});

test("schema refuses a duplicate field name", () => {
  assert.throws(() => schema(0x50, "Ticket", [Fields.int("id", 8), Fields.bytes("owner", 32), Fields.int("id", 4)]), {
    message: "Ticket: duplicate field id",
  });
});
