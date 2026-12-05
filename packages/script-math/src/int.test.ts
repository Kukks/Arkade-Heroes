import { test } from "node:test";
import assert from "node:assert/strict";
import { div, mod, shr, shl, modExp, minimalBytes, int2bytes, bytes2int, bytes2uint, cat, right, reverseBytes, substr } from "./int.ts";

const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");
const B = (...n: number[]) => Uint8Array.from(n);

test("division truncates toward zero and % takes the dividend's sign", () => {
  assert.equal(div(-7n, 2n), -3n);
  assert.equal(mod(-7n, 2n), -1n);
  assert.equal(div(7n, -2n), -3n);
  assert.equal(mod(7n, -2n), 1n);
  assert.throws(() => div(1n, 0n), /division by zero/);
});

test(">> is arithmetic, rounding toward negative infinity", () => {
  assert.equal(shr(-8n, 1n), -4n);
  assert.equal(shr(-7n, 1n), -4n);
  assert.equal(shl(1n, 8n), 256n);
  assert.throws(() => shr(1n, -1n), /negative shift/);
});

test("minimalBytes matches the documented Script-number vectors", () => {
  assert.equal(hex(minimalBytes(0n)), "");
  assert.equal(hex(minimalBytes(128n)), "8000");
  assert.equal(hex(minimalBytes(-128n)), "8080");
  assert.equal(hex(minimalBytes(1n)), "01");
  assert.equal(hex(minimalBytes(-1n)), "81");
});

test("int2bytes pads to width and keeps the sign in the top byte", () => {
  assert.equal(hex(int2bytes(0n, 1)), "00");
  assert.equal(hex(int2bytes(128n, 2)), "8000");
  assert.equal(hex(int2bytes(-128n, 4)), "80000080");
  assert.equal(hex(int2bytes(4_294_967_301n, 8)), "0500000001000000");
  assert.throws(() => int2bytes(128n, 1), /does not fit/);
});

test("int2bytes refuses a size that is not a non-negative integer with the size message", () => {
  for (const size of [NaN, 1.5, -1, 521, Infinity]) assert.throws(() => int2bytes(5n, size), { message: `size ${size} out of range` });
});

test("substr and right refuse an offset, length or count that is not a whole number with their range message", () => {
  for (const n of [NaN, 1.5, Infinity]) {
    assert.throws(() => substr(B(1, 2, 3, 4), n, 1), { message: "substr out of range" });
    assert.throws(() => substr(B(1, 2, 3, 4), 0, n), { message: "substr out of range" });
    assert.throws(() => right(B(1, 2, 3, 4), n), { message: "right out of range" });
  }
});

test("bytes2int reads the sign bit; bytes2uint is unsigned", () => {
  assert.equal(bytes2int(B(0xff)), -127n);
  assert.equal(bytes2int(B(0x80)), 0n);
  assert.equal(bytes2uint(B(0xff)), 255n);
  assert.equal(bytes2uint(B(0x00, 0x01)), 256n);
});

test("int2bytes and bytes2int round-trip a non-negative serial", () => {
  const v = 4_294_967_301n;
  assert.equal(bytes2int(int2bytes(v, 8)), v);
});

test("cat enforces the 520-byte limit; right and reverseBytes slice", () => {
  assert.equal(hex(cat(B(1, 2), B(3))), "010203");
  assert.throws(() => cat(new Uint8Array(500), new Uint8Array(21)), /over 520/);
  assert.equal(hex(right(B(1, 2, 3, 4), 2)), "0304");
  assert.equal(hex(reverseBytes(B(1, 2, 3))), "030201");
});

test("byte results are fresh Uint8Arrays and a Buffer argument is left as it was", () => {
  const src = Buffer.from([1, 2, 3]);
  const outs = [reverseBytes(src), substr(src, 0, 2), right(src, 2), cat(src, B()), int2bytes(1n, 2), minimalBytes(258n)];
  for (const out of outs) {
    assert.equal(Object.getPrototypeOf(out), Uint8Array.prototype);
    assert.notEqual(out.buffer, src.buffer);
  }
  assert.deepEqual(outs.slice(0, 3).map(hex), ["030201", "0102", "0203"]);
  for (const out of outs) out.fill(9);
  assert.equal(src.toString("hex"), "010203");
});

test("modExp agrees with a direct computation", () => {
  assert.equal(modExp(2n, 10n, 1000n), 24n); // 1024 % 1000
  assert.equal(modExp(3n, 0n, 7n), 1n);
});

test("modExp(b, e, 1) is 0, as on the VM", () => {
  for (const [b, e] of [[3n, 0n], [0n, 0n], [5n, 7n], [-2n, 1n]] as const) assert.equal(modExp(b, e, 1n), 0n);
});

test("a result over 520 bytes as a Script number is refused", () => {
  const max = (1n << 4159n) - 1n;
  assert.equal(minimalBytes(max).length, 520);
  assert.equal(minimalBytes(-max).length, 520);
  assert.equal(shl(1n, 4158n), 1n << 4158n);
  assert.equal(bytes2uint(new Uint8Array(520).fill(0xff).fill(0x7f, 519)), max);
  for (const over of [
    () => shl(1n, 4159n), () => shl(-1n, 4159n), () => bytes2uint(new Uint8Array(520).fill(0xff)),
    () => bytes2int(new Uint8Array(521).fill(1)), () => minimalBytes(max + 1n), () => div(-max - 1n, 1n),
    () => mod(max + 1n, max + 2n), () => shr(max + 1n, 0n), () => modExp(max + 1n, 1n, max + 2n),
  ]) assert.throws(over, RangeError);
});
