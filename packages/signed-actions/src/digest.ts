import { sha256 } from "@noble/hashes/sha2.js";

// One domain tag; a kind byte right after it separates the signed things so no two
// kinds can hash to the same 32 bytes (signatures are over raw bytes).
export const DOMAIN = new TextEncoder().encode("arkade-heroes");
export const Kind = { ACTION: 0, LOGIN: 1, CARD: 2 } as const;

export type FieldValue = bigint | Uint8Array;
export interface DigestField {
  readonly size: number;
  readonly value: FieldValue;
}

function assertLen(b: Uint8Array, size: number): Uint8Array {
  if (b.length !== size) throw new RangeError(`expected ${size} bytes, got ${b.length}`);
  return b;
}

class Writer {
  private readonly parts: Uint8Array[] = [];
  bytes(b: Uint8Array): this {
    this.parts.push(b);
    return this;
  }
  int(v: bigint, size: number): this {
    if (v < 0n || v >= 1n << BigInt(8 * size)) throw new RangeError(`int ${v} overflows ${size} bytes`);
    const b = new Uint8Array(size);
    for (let i = 0; i < size; i++) {
      b[i] = Number(v & 0xffn);
      v >>= 8n;
    }
    return this.bytes(b);
  }
  field(f: DigestField): this {
    return typeof f.value === "bigint" ? this.int(f.value, f.size) : this.bytes(assertLen(f.value, f.size));
  }
  concat(): Uint8Array {
    const n = this.parts.reduce((a, p) => a + p.length, 0);
    const out = new Uint8Array(n);
    let k = 0;
    for (const p of this.parts) {
      out.set(p, k);
      k += p.length;
    }
    return out;
  }
}

export interface ActionDigestInput {
  readonly worldId: Uint8Array; // 32: the genesis transaction id
  readonly action: number; // 1 byte
  readonly serial: bigint; // 8
  readonly counter?: { readonly size: number; readonly value: bigint }; // seq (4) / epoch (2) / none
  readonly params?: readonly DigestField[];
}

/** One action code has one fixed field layout: field boundaries are not part of the preimage.
 *  Throws a RangeError for a preimage over 520 bytes, which no script can concatenate. */
export function actionDigest(i: ActionDigestInput): Uint8Array {
  const w = new Writer()
    .bytes(DOMAIN)
    .int(BigInt(Kind.ACTION), 1)
    .bytes(assertLen(i.worldId, 32))
    .int(BigInt(i.action), 1)
    .int(i.serial, 8);
  if (i.counter) w.int(i.counter.value, i.counter.size);
  for (const f of i.params ?? []) w.field(f);
  const preimage = w.concat();
  if (preimage.length > 520) throw new RangeError(`action preimage of ${preimage.length} bytes exceeds 520`);
  return sha256(preimage);
}

// A key's own statement of the taproot program its keyless payouts go to.
export function payoutCard(i: { worldId: Uint8Array; program: Uint8Array }): Uint8Array {
  const w = new Writer()
    .bytes(DOMAIN)
    .int(BigInt(Kind.CARD), 1)
    .bytes(assertLen(i.worldId, 32))
    .bytes(assertLen(i.program, 32));
  return sha256(w.concat());
}

export function loginChallenge(i: { worldId: Uint8Array; nonce: Uint8Array; ts: bigint }): Uint8Array {
  const w = new Writer()
    .bytes(DOMAIN)
    .int(BigInt(Kind.LOGIN), 1)
    .bytes(assertLen(i.worldId, 32))
    .bytes(assertLen(i.nonce, 32))
    .int(i.ts, 8);
  return sha256(w.concat());
}
