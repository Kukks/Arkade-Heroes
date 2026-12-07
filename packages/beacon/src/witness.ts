import { QUICKNET_SCHEME, QUICKNET_SIGNATURE_BYTES } from "./quicknet.ts";
import type { BeaconChain } from "./relays.ts";

export interface Witness {
  readonly round: bigint;
  readonly sig: Uint8Array;
}

// The script's verify entrypoint takes (round: int, sig: bytes). Its witness lists
// the last parameter first: the signature, then round as a minimal Script number.

function encodeScriptNum(value: bigint): Uint8Array {
  if (value === 0n) return new Uint8Array(0);
  const neg = value < 0n;
  let abs = neg ? -value : value;
  const out: number[] = [];
  while (abs > 0n) {
    out.push(Number(abs & 0xffn));
    abs >>= 8n;
  }
  if (out[out.length - 1]! & 0x80) out.push(neg ? 0x80 : 0x00);
  else if (neg) out[out.length - 1]! |= 0x80;
  return Uint8Array.from(out);
}

function decodeScriptNum(b: Uint8Array): bigint {
  if (b.length === 0) return 0n;
  let v = 0n;
  for (let i = 0; i < b.length; i++) v |= BigInt(b[i]!) << BigInt(8 * i);
  const top = b[b.length - 1]!;
  if (top & 0x80) return -(v & ~(0x80n << BigInt(8 * (b.length - 1))));
  return v;
}

function checkRound(round: bigint): void {
  if (round < 1n || round >= 1n << 63n) throw new RangeError(`round ${round} is outside 1 <= round < 2^63`);
}

function checkSignatureLength(sig: Uint8Array, chain?: BeaconChain): void {
  const size = chain?.scheme === QUICKNET_SCHEME ? QUICKNET_SIGNATURE_BYTES : 64;
  if (sig.length !== size) throw new TypeError(`sig must be ${size} bytes, got ${sig.length}`);
}

export function encodeWitness(w: Witness, chain?: BeaconChain): Uint8Array[] {
  checkRound(w.round);
  checkSignatureLength(w.sig, chain);
  return [new Uint8Array(w.sig), encodeScriptNum(w.round)];
}

export function decodeWitness(items: readonly Uint8Array[], chain?: BeaconChain): Witness {
  if (items.length !== 2) throw new Error(`expected 2 witness items, got ${items.length}`);
  const sig = items[0]!;
  const encoded = items[1]!;
  const round = decodeScriptNum(encoded);
  const minimal = encodeScriptNum(round);
  if (minimal.length !== encoded.length || minimal.some((b, i) => b !== encoded[i])) throw new RangeError("round is not minimally encoded");
  checkRound(round);
  checkSignatureLength(sig, chain);
  return { round, sig: new Uint8Array(sig) };
}
