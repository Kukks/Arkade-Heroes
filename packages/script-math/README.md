# @arkade/script-math

TypeScript versions of Arkade Script's integer and byte builtins, written to mirror their semantics so off-chain code computes what a contract computes: division truncating toward zero, `%` taking the dividend's sign, arithmetic right shift, `modExp`, minimal Script-number bytes, fixed-width `int2bytes`, `bytes2int` and `bytes2uint`, and the byte helpers `cat`, `substr`, `right`, `reverseBytes` and `size`. The integer operations and `cat` refuse a result over the 520-byte limit. No dependencies.

## Use it

In another package of this workspace, add `"@arkade/script-math": "workspace:*"` to its `dependencies` and run `pnpm i`. The package is private and exports its TypeScript source (`src/index.ts`), so run it through a TypeScript-aware tool such as `tsx` or Vite.

```ts
import { div, int2bytes, minimalBytes, mod, shr } from "@arkade/script-math";

const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");
console.log(div(-7n, 2n), mod(-7n, 2n), shr(-7n, 1n));
console.log(hex(minimalBytes(-128n)), hex(int2bytes(-128n, 4)));
```

This prints `-3n -1n -4n`, then `8080 80000080`.

## API

Integers are `bigint`; sizes, offsets and counts are `number`. Every error is a `RangeError`.

| Export | Signature | What it does | Throws |
|---|---|---|---|
| `div` | `(a: bigint, b: bigint) => bigint` | `a / b`, truncated toward zero | `division by zero` |
| `mod` | `(a: bigint, b: bigint) => bigint` | the remainder, with the dividend's sign: `mod(-7n, 2n)` is `-1n` | `modulo by zero` |
| `shl` | `(a: bigint, n: bigint) => bigint` | `a << n` | `negative shift` |
| `shr` | `(a: bigint, n: bigint) => bigint` | arithmetic shift, rounding toward negative infinity: `shr(-7n, 1n)` is `-4n` | `negative shift` |
| `modExp` | `(base: bigint, exp: bigint, m: bigint) => bigint` | `base` to the power `exp`, modulo `m`, in `[0, m)`; `modExp(b, e, 1n)` is `0n` | `modulus must be positive`, `negative exponent` |
| `minimalBytes` | `(v: bigint) => Uint8Array` | the minimal little-endian sign-magnitude Script number: `0n` is empty, `128n` is `0x8000`, `-128n` is `0x8080` | |
| `int2bytes` | `(v: bigint, size: number) => Uint8Array` | `minimalBytes(v)` padded to `size` bytes, the sign in the top bit of the last byte | `size <n> out of range` (not an integer from 0 to 520, `NaN` included), `int <v> does not fit <size> bytes` |
| `bytes2int` | `(b: Uint8Array) => bigint` | Script-number bytes; the top bit of the last byte is the sign | |
| `bytes2uint` | `(b: Uint8Array) => bigint` | unsigned little-endian bytes | |
| `reverseBytes` | `(b: Uint8Array) => Uint8Array` | a reversed copy | |
| `size` | `(b: Uint8Array) => number` | `b.length` | |
| `cat` | `(a: Uint8Array, b: Uint8Array) => Uint8Array` | `a` then `b` | `cat result over 520 bytes` |
| `substr` | `(b: Uint8Array, offset: number, len: number) => Uint8Array` | `len` bytes from `offset` | `substr out of range` (an `offset` or `len` that is not a non-negative integer, `NaN` included, or a range past the end) |
| `right` | `(b: Uint8Array, count: number) => Uint8Array` | the last `count` bytes | `right out of range` (a `count` that is not an integer from 0 to `b`'s length, `NaN` included) |

Every function that returns a `bigint`, and `minimalBytes` and `int2bytes`, also throws `result over 520 bytes as a Script number` when the value's magnitude reaches 2^4159. Byte results are fresh `Uint8Array`s, and inputs, `Buffer`s included, are never changed.

## Tests

From the repository root:

```sh
pnpm --filter @arkade/script-math test
```

13 tests against fixed vectors, among them the Script-number examples of the Arkade Script language documentation. They cover the signs of division and modulo, both shifts, minimal encodings, `int2bytes` padding and sign and its refusal of a size that is not an integer from 0 to 520, the same refusal of a fractional or `NaN` offset, length or count by `substr` and `right`, `bytes2int` against `bytes2uint`, the `cat` limit, fresh byte results, `modExp`, and the 520-byte limit on integer results.

## Limits

- Written to mirror the language's documented semantics; the tests compare with fixed vectors, not with a script run on a VM.
- The 520-byte limit is checked by the integer operations and `cat` only: `reverseBytes`, `substr` and `right` accept an input over 520 bytes and can return one, and `bytes2int` and `bytes2uint` accept a longer input whose value fits.
- Integer and byte operations only: no hashing, signatures or transaction introspection.
