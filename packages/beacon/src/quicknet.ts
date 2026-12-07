import { bls12_381 } from "@noble/curves/bls12-381.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { equalBytes, hexToBytes } from "@noble/curves/utils.js";

export const QUICKNET_SCHEME = "bls-unchained-g1-rfc9380";
export const QUICKNET_SIGNATURE_BYTES = 48;
const PUBLIC_KEY_BYTES = 96;
const DOMAIN = "BLS_SIG_BLS12381G1_XMD:SHA-256_SSWU_RO_NUL_";
const { G1, G2, shortSignatures } = bls12_381;
const toBytes = (value: Uint8Array | string) => typeof value === "string" ? hexToBytes(value) : value;

function keyBytes(pk: Uint8Array | string): Uint8Array {
  const bytes = toBytes(pk);
  if (bytes.length !== PUBLIC_KEY_BYTES) throw new TypeError(`pk must be ${PUBLIC_KEY_BYTES} bytes, got ${bytes.length}`);
  return bytes;
}

function parsePublicKey(bytes: Uint8Array) {
  const point = G2.Point.fromBytes(bytes);
  if (point.is0() || !equalBytes(point.toBytes(true), bytes)) throw new Error("invalid quicknet group key");
  return point;
}

export function verifyQuicknet(pk: Uint8Array | string, round: bigint, sig: Uint8Array | string): boolean {
  const pkBytes = keyBytes(pk);
  const sigBytes = toBytes(sig);
  if (sigBytes.length !== QUICKNET_SIGNATURE_BYTES) throw new TypeError(`sig must be ${QUICKNET_SIGNATURE_BYTES} bytes, got ${sigBytes.length}`);
  if (round < 1n || round >= 1n << 63n) return false;
  try {
    const signature = G1.Point.fromBytes(sigBytes);
    if (signature.is0() || !equalBytes(signature.toBytes(true), sigBytes)) return false;
    const roundBytes = new Uint8Array(8);
    new DataView(roundBytes.buffer).setBigUint64(0, round);
    return shortSignatures.verify(signature, shortSignatures.hash(sha256(roundBytes), DOMAIN), parsePublicKey(pkBytes));
  } catch {
    return false;
  }
}
