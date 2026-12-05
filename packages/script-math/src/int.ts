// Mirror Arkade Script integer and byte semantics exactly, so an off-chain engine
// reproduces what a script computed. Grounded in the compiler's language docs
// (expressions.md operators, types.md number encoding, builtins.md byte ops).

// |v| >= 2^4159 takes over 520 bytes as a Script number, which the VM refuses.
const LIMIT = 1n << 4159n;
function num(v: bigint): bigint {
  if (v >= LIMIT || v <= -LIMIT) throw new RangeError("result over 520 bytes as a Script number");
  return v;
}

export function div(a: bigint, b: bigint): bigint {
  if (b === 0n) throw new RangeError("division by zero");
  return num(a / b); // BigInt division truncates toward zero
}

// `%` takes the sign of the dividend: -7 % 2 == -1.
export function mod(a: bigint, b: bigint): bigint {
  if (b === 0n) throw new RangeError("modulo by zero");
  return num(a % b);
}

export function shl(a: bigint, n: bigint): bigint {
  if (n < 0n) throw new RangeError("negative shift");
  return num(a << n);
}

// `>>` is arithmetic, rounding toward negative infinity.
export function shr(a: bigint, n: bigint): bigint {
  if (n < 0n) throw new RangeError("negative shift");
  return num(a >> n);
}

export function modExp(base: bigint, exp: bigint, m: bigint): bigint {
  if (m <= 0n) throw new RangeError("modulus must be positive");
  if (exp < 0n) throw new RangeError("negative exponent");
  let r = 1n % m;
  let b = ((base % m) + m) % m;
  let e = exp;
  while (e > 0n) {
    if (e & 1n) r = (r * b) % m;
    b = (b * b) % m;
    e >>= 1n;
  }
  return num(r);
}

// Minimal little-endian signed-magnitude Script-number bytes: bytes(0) is empty,
// bytes(128) is 0x8000, bytes(-128) is 0x8080.
export function minimalBytes(v: bigint): Uint8Array {
  if (v === 0n) return new Uint8Array(0);
  num(v);
  const neg = v < 0n;
  let m = neg ? -v : v;
  const out: number[] = [];
  while (m > 0n) {
    out.push(Number(m & 0xffn));
    m >>= 8n;
  }
  if (out[out.length - 1]! & 0x80) out.push(neg ? 0x80 : 0x00);
  else if (neg) out[out.length - 1]! |= 0x80;
  return Uint8Array.from(out);
}

// Fixed-width form of minimalBytes, padded to `size`; fails when the value does not fit.
export function int2bytes(v: bigint, size: number): Uint8Array {
  if (!Number.isInteger(size) || size < 0 || size > 520) throw new RangeError(`size ${size} out of range`);
  const m = minimalBytes(v);
  if (m.length > size) throw new RangeError(`int ${v} does not fit ${size} bytes`);
  const out = new Uint8Array(size);
  out.set(m, 0);
  if (v < 0n && m.length < size) {
    out[m.length - 1]! &= 0x7f;
    out[size - 1]! |= 0x80;
  }
  return out;
}

// Script-number bytes as an int: the top bit of the last byte is the sign.
export function bytes2int(b: Uint8Array): bigint {
  if (b.length === 0) return 0n;
  const last = b.length - 1;
  const neg = (b[last]! & 0x80) !== 0;
  let v = 0n;
  for (let i = last; i >= 0; i--) {
    const byte = i === last ? b[i]! & 0x7f : b[i]!;
    v = (v << 8n) | BigInt(byte);
  }
  return num(neg ? -v : v);
}

// Unsigned little-endian bytes as an int.
export function bytes2uint(b: Uint8Array): bigint {
  let v = 0n;
  for (let i = b.length - 1; i >= 0; i--) v = (v << 8n) | BigInt(b[i]!);
  return num(v);
}

export function reverseBytes(b: Uint8Array): Uint8Array {
  return new Uint8Array(b).reverse();
}

export function size(b: Uint8Array): number {
  return b.length;
}

export function cat(a: Uint8Array, b: Uint8Array): Uint8Array {
  if (a.length + b.length > 520) throw new RangeError("cat result over 520 bytes");
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

export function substr(b: Uint8Array, offset: number, len: number): Uint8Array {
  if (!Number.isInteger(offset) || !Number.isInteger(len) || offset < 0 || len < 0 || offset + len > b.length) throw new RangeError("substr out of range");
  return new Uint8Array(b.subarray(offset, offset + len));
}

export function right(b: Uint8Array, count: number): Uint8Array {
  if (!Number.isInteger(count) || count < 0 || count > b.length) throw new RangeError("right out of range");
  return new Uint8Array(b.subarray(b.length - count));
}
