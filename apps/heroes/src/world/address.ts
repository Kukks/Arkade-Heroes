import { schnorr, secp256k1 } from "@noble/curves/secp256k1.js";
import { bytesToHex as hex, concatBytes } from "@noble/hashes/utils.js";

export interface ControlBlock {
  readonly version: number;
  readonly internalKey: Uint8Array;
  readonly merklePath: readonly Uint8Array[];
}

/** What the SDK exposes for one Hero instance: its pkScript and the tag function's [control block, script ‖ leaf version]. */
export interface HeroInstance {
  readonly pkScript: Uint8Array;
  readonly tagLeaf: readonly [ControlBlock, Uint8Array];
}

export interface LaneConstants {
  readonly heroKey: Uint8Array;
  readonly heroSiblings: Uint8Array;
  readonly heroLeafPre: Uint8Array;
  readonly heroLeafSuf: Uint8Array;
}

export interface HeroAddress {
  readonly pkScript: Uint8Array;
  readonly parity: Uint8Array;
}

const eq = (a: Uint8Array, b: Uint8Array) => hex(a) === hex(b);
const tagged = (tag: string, ...m: Uint8Array[]) => schnorr.utils.taggedHash(tag, ...m);
const N = secp256k1.Point.CURVE().n;

export const p2tr = (program: Uint8Array): Uint8Array => concatBytes(Uint8Array.of(0x51, 0x20), program);

export const serialBytes =(serial: bigint): Uint8Array =>
  Uint8Array.from({ length: 32 }, (_, i) => Number((serial >> BigInt(8 * i)) & 0xffn));

function split(hay: Uint8Array, needle: Uint8Array): [Uint8Array, Uint8Array] {
  const h = hex(hay);
  const n = hex(needle);
  const i = h.indexOf(n);
  if (i < 0 || i % 2 !== 0 || h.indexOf(n, i + 2) >= 0) throw new Error("the serial must occur exactly once in the tag leaf");
  return [hay.slice(0, i / 2), hay.slice(i / 2 + needle.length)];
}

/** A hero's pkScript and parity hint from the lane constants alone, as MintLane derives them in script. */
export function heroOutput(c: LaneConstants, serial: bigint): HeroAddress {
  let h = tagged("TapLeaf", concatBytes(c.heroLeafPre, serialBytes(serial), c.heroLeafSuf));
  for (let i = 0; i < c.heroSiblings.length; i += 32) {
    const s = c.heroSiblings.subarray(i, i + 32);
    h = hex(h) < hex(s) ? tagged("TapBranch", h, s) : tagged("TapBranch", s, h);
  }
  const t = BigInt("0x" + hex(tagged("TapTweak", c.heroKey, h))) % N;
  const q = schnorr.utils.lift_x(BigInt("0x" + hex(c.heroKey))).add(secp256k1.Point.BASE.multiply(t)).toBytes(true);
  return { pkScript: p2tr(q.slice(1)), parity: q.slice(0, 1) };
}

function derive(inst: HeroInstance, serial: bigint): LaneConstants {
  const [cb, scriptWithVersion] = inst.tagLeaf;
  const leaf = scriptWithVersion.slice(0, -1);
  if (leaf.length >= 253) throw new Error("tag leaf too long for a one-byte length");
  const [heroLeafPre, heroLeafSuf] = split(concatBytes(Uint8Array.of(cb.version & 0xfe, leaf.length), leaf), serialBytes(serial));
  const c = { heroKey: cb.internalKey, heroSiblings: concatBytes(...cb.merklePath), heroLeafPre, heroLeafSuf };
  const out = heroOutput(c, serial);
  if (!eq(out.pkScript, inst.pkScript) || out.parity[0] !== (cb.version & 1 ? 3 : 2)) {
    throw new Error(`serial ${serial}: recomputed output key differs from the SDK's`);
  }
  return c;
}

const KEYS = ["heroKey", "heroSiblings", "heroLeafPre", "heroLeafSuf"] as const;

/** The serial-independent constants MintLane needs to re-derive a hero's address, checked against at least three serials. */
export function heroConstants(instantiate: (serial: Uint8Array) => HeroInstance, serials: readonly bigint[]): LaneConstants {
  if (new Set(serials).size < 3) throw new Error("need at least three different serials");
  const [first, ...rest] = serials.map((s) => derive(instantiate(serialBytes(s)), s));
  for (const [i, d] of rest.entries()) {
    for (const k of KEYS) if (!eq(d[k], first![k])) throw new Error(`${k} depends on the serial (${serials[i + 1]})`);
  }
  return first!;
}
