import { bn254 } from "@noble/curves/bn254.js";
import { keccak_256 } from "@noble/hashes/sha3.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, concatBytes, hexToBytes, utf8ToBytes } from "@noble/hashes/utils.js";

// BN254 BLS verification for the drand bls-bn254-unchained-on-g1 scheme,
// the same algorithm the Arkade Script library runs, in BigInt.

const toBytes = (v: Uint8Array | string) => (typeof v === "string" ? hexToBytes(v) : v);
const be = (b: Uint8Array) => BigInt("0x" + (bytesToHex(b) || "0"));
const cat = (...a: ArrayLike<number>[]) => concatBytes(...a.map((x) => Uint8Array.from(x)));

const N = 21888242871839275222246405745257275088696311157297823662689037894645226208583n;
const C1 = 4n;
const C2 = 0x183227397098d014dc2822db40c0ac2ecbc0b548b438e5469e10460b6c3e7ea3n;
const C3 = 0x016789af3a83522eb353c98fc6b36d713d5d8d1cc5dffffffan;
const C4 = 0x10216f7ba065e00de81ac1e7808072c9dd2b2385cd7b438469602eb24829a9bdn;
const C5 = (N - 1n) / 2n;
const modExp = (b: bigint, e: bigint, m: bigint) => {
  let r = 1n;
  b %= m;
  while (e > 0n) {
    if (e & 1n) r = (r * b) % m;
    b = (b * b) % m;
    e >>= 1n;
  }
  return r;
};

function mapToPoint(u: bigint): { x: bigint; y: bigint } {
  let tv1 = (((u * u) % N) * C1) % N;
  const tv2 = (1n + tv1) % N;
  tv1 = (1n + N - tv1) % N;
  const tv3 = modExp((tv1 * tv2) % N, N - 2n, N);
  const tv5 = (((((u * tv1) % N) * tv3) % N) * C3) % N;
  const x1 = (C2 + N - tv5) % N;
  const x2 = (C2 + tv5) % N;
  const tv8 = (((tv2 * tv2) % N) * tv3) % N;
  let x = (1n + (((C4 * tv8) % N) * tv8)) % N;
  const g = (v: bigint) => ((((v * v) % N) * v) + 3n) % N;
  if (modExp(g(x1), C5, N) === 1n) x = x1;
  else if (modExp(g(x2), C5, N) === 1n) x = x2;
  const gx = g(x);
  let y = modExp(gx, (N + 1n) / 4n, N);
  if ((y * y) % N !== gx) throw new Error("sqrt failed");
  if (u % 2n !== y % 2n) y = N - y;
  return { x, y };
}

const { G1, G2, fields } = bn254;
const { Fp2, Fp12 } = fields;

const NEG_G2 = G2.Point.fromAffine({
  x: Fp2.create({
    c0: 10857046999023057135944570762232829481370756359578518086990519993285655852781n,
    c1: 11559732032986387107991004021392285783925812861821192530917403151452391805634n,
  }),
  y: Fp2.create({
    c0: 13392588948715843804641432497768002650278120570034223513918757245338268106653n,
    c1: 17805874995975841540914202342111839520379459829704422454583296818431106115052n,
  }),
});

export interface G2Fields {
  readonly xC1: bigint;
  readonly xC0: bigint;
  readonly yC1: bigint;
  readonly yC0: bigint;
}

// The 128-byte group key is xC1 ‖ xC0 ‖ yC1 ‖ yC0, each a 32-byte big-endian
// field element. These are the G2Point constructor fields a consuming contract
// takes as its `pk` argument.
export function publicKeyFields(pk: Uint8Array | string): G2Fields {
  const b = toBytes(pk);
  if (b.length !== 128) throw new TypeError(`pk must be 128 bytes, got ${b.length}`);
  const w = (i: number) => be(b.slice(i * 32, i * 32 + 32));
  return { xC1: w(0), xC0: w(1), yC1: w(2), yC0: w(3) };
}

function parsePublicKey(pk: Uint8Array) {
  const f = publicKeyFields(pk);
  return G2.Point.fromAffine({
    x: Fp2.create({ c0: f.xC0, c1: f.xC1 }),
    y: Fp2.create({ c0: f.yC0, c1: f.yC1 }),
  });
}

function hashToG1(round: bigint) {
  const roundBytes = new Uint8Array(8);
  new DataView(roundBytes.buffer).setBigUint64(0, round);
  const m = keccak_256(roundBytes);
  const dstPrime = cat(utf8ToBytes("BLS_SIG_BN254G1_XMD:KECCAK-256_SVDW_RO_NUL_"), [0x2b]);
  const b0 = keccak_256(cat(new Uint8Array(136), m, [0x00, 0x60], [0x00], dstPrime));
  const xor = (a: Uint8Array, b: Uint8Array) => a.map((v, i) => v ^ b[i]!);
  const b1 = keccak_256(cat(b0, [0x01], dstPrime));
  const b2 = keccak_256(cat(xor(b0, b1), [0x02], dstPrime));
  const b3 = keccak_256(cat(xor(b0, b2), [0x03], dstPrime));
  const uniform = cat(b1, b2, b3);
  const u0 = be(uniform.slice(0, 48)) % N;
  const u1 = be(uniform.slice(48, 96)) % N;
  return G1.Point.fromAffine(mapToPoint(u0)).add(G1.Point.fromAffine(mapToPoint(u1)));
}

/** The round's randomness: sha256 of its signature. */
export function randomness(sig: Uint8Array | string): Uint8Array {
  return sha256(toBytes(sig));
}

/**
 * Verify a drand evmnet round against the group public key. Throws only on a
 * malformed length; a well-formed but wrong signature returns false, as does a
 * round outside 1 <= round < 2^63, the rounds the script can hash.
 */
export function verifyBeacon(pk: Uint8Array | string, round: bigint, sig: Uint8Array | string): boolean {
  const pkB = toBytes(pk);
  const sigB = toBytes(sig);
  if (pkB.length !== 128) throw new TypeError(`pk must be 128 bytes, got ${pkB.length}`);
  if (sigB.length !== 64) throw new TypeError(`sig must be 64 bytes, got ${sigB.length}`);
  if (round < 1n || round >= 1n << 63n) return false;
  try {
    const h = hashToG1(round);
    const s = G1.Point.fromAffine({ x: be(sigB.slice(0, 32)), y: be(sigB.slice(32, 64)) });
    s.assertValidity();
    const pub = parsePublicKey(pkB);
    const gt = Fp12.mul(bn254.pairing(s, NEG_G2), bn254.pairing(h, pub));
    return Fp12.eql(gt, Fp12.ONE);
  } catch {
    return false;
  }
}
