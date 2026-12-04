import { sha256 } from "@noble/hashes/sha2.js";
import { concatBytes } from "@noble/hashes/utils.js";

// 16 loci of two alleles: locus i is expressed at byte 2i, hidden at 2i + 1. An allele's tier is
// value / COMMON (0 common .. 4 legendary), its variant value % COMMON; first generation rolls tier 0 only.
export const GENOME_BYTES = 32;
export const LOCI = 16;
export const COMMON = 52;

export const Locus = {
  BODY: 0, PATTERN: 1, EYES: 2, CREST: 3, AURA: 4, PALETTE: 5,
  MIGHT: 6, VIGOR: 7, GRACE: 8, WIT: 9, FORTUNE: 10,
  ELEMENT: 11, TEMPER: 12, ART_1: 13, ART_2: 14, VITALITY: 15,
} as const;

export const tierOf = (allele: number): number => Math.floor(allele / COMMON);
export const variantOf = (allele: number): number => allele % COMMON;
export const expressed = (genome: Uint8Array, locus: number): number => genome[2 * locus]!;
export const hidden = (genome: Uint8Array, locus: number): number => genome[2 * locus + 1]!;

export const ELEMENTS = ["Ember", "Gale", "Terra", "Tide", "Volt", "Frost", "Radiant", "Umbral"] as const;
export const elementOf = (genome: Uint8Array): number => variantOf(expressed(genome, Locus.ELEMENT)) % ELEMENTS.length;

const le8 = (v: bigint): Uint8Array => {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, v, true);
  return b;
};

// seed = sha256(beacon signature | serial), as the hatch script derives it.
export function hatchSeed(beaconSig: Uint8Array, serial: bigint): Uint8Array {
  return sha256(concatBytes(beaconSig, le8(serial)));
}

export function gen0Genome(seed: Uint8Array): Uint8Array {
  if (seed.length !== GENOME_BYTES) throw new RangeError(`seed must be ${GENOME_BYTES} bytes`);
  return seed.map((b) => b % COMMON);
}
