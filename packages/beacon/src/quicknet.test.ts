import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { bls12_381 } from "@noble/curves/bls12-381.js";
import { hexToBytes } from "@noble/hashes/utils.js";
import { QUICKNET, fetchLatest, fetchRound } from "./relays.ts";
import { timeOfRound } from "./rounds.ts";
import { verifyQuicknet } from "./quicknet.ts";
import { decodeWitness, encodeWitness } from "./witness.ts";

interface Vector {
  chainHash: string;
  scheme: string;
  publicKey: string;
  genesis: number;
  period: number;
  round: number;
  randomness: string;
  signature: string;
}

const vector = JSON.parse(readFileSync(new URL("../vectors/quicknet.json", import.meta.url), "utf8")) as Vector;
const round = BigInt(vector.round);
const signature = hexToBytes(vector.signature);

const caseVector = (url: string, value: string) => ({ ok: true, json: async () => ({ round: vector.round, signature: value, randomness: url }) });

test("quicknet parameters agree with the recorded drand vector", () => {
  const { chainHash, scheme, publicKey, genesis, period } = vector;
  assert.deepEqual(QUICKNET, { chainHash, scheme, publicKey, genesis, period });
});

test("verifies the recorded quicknet signature only for its round and group key", () => {
  assert.equal(verifyQuicknet(vector.publicKey, round, signature), true);
  for (const otherRound of [round + 1n, round - 1n, 0n, 1n << 63n, round + (1n << 64n)]) {
    assert.equal(verifyQuicknet(vector.publicKey, otherRound, signature), false);
  }
  assert.equal(verifyQuicknet(bls12_381.G2.Point.BASE.toBytes(true), round, signature), false);
  const bad = signature.slice();
  bad[0] = bad[0]! ^ 0x20;
  assert.equal(verifyQuicknet(vector.publicKey, round, bad), false);
});

test("rejects malformed, noncanonical and identity encodings", () => {
  assert.throws(() => verifyQuicknet(vector.publicKey, round, new Uint8Array(64)), /sig must be 48 bytes/);
  assert.throws(() => verifyQuicknet(new Uint8Array(128), round, signature), /pk must be 96 bytes/);
  const bad = hexToBytes(vector.publicKey);
  const c0 = BigInt(`0x${vector.publicKey.slice(96)}`) + bls12_381.fields.Fp.ORDER;
  bad.set(hexToBytes(c0.toString(16).padStart(96, "0")), 48);
  assert.equal(verifyQuicknet(bad, round, signature), false);
  const identityKey = Uint8Array.of(0xc0, ...new Uint8Array(95));
  assert.equal(verifyQuicknet(identityKey, round, signature), false);
  const identity = Uint8Array.of(0xc0, ...new Uint8Array(47));
  assert.equal(verifyQuicknet(vector.publicKey, round, identity), false);
});

test("quicknet relay fallback stays on its chain and derives randomness from the verified signature", async () => {
  const requestUrls: string[] = [];
  const relays = ["https://bad.invalid", "https://valid.invalid"];
  const fetch = async (url: string) => {
    requestUrls.push(url);
    return caseVector(url, url.startsWith(relays[0]!) ? "00".repeat(64) : vector.signature);
  };
  const result = await fetchRound(vector.round, { chain: QUICKNET, fetch, relays });
  assert.deepEqual(result, { round: vector.round, signature: vector.signature, randomness: vector.randomness });
  assert.deepEqual(requestUrls, relays.map((relay) => `${relay}/${vector.chainHash}/public/${vector.round}`));
});

test("quicknet latest uses its own genesis for freshness", async (t) => {
  const now = t.mock.method(Date, "now", () => (timeOfRound(vector.round, QUICKNET) + 30) * 1000);
  const opts = { chain: QUICKNET, fetch: async (url: string) => caseVector(url, vector.signature), relays: ["https://valid.invalid"] };
  assert.equal((await fetchLatest(opts)).round, vector.round);
  now.mock.mockImplementation(() => (timeOfRound(vector.round, QUICKNET) + 31) * 1000);
  await assert.rejects(fetchLatest(opts), /more than 30 s old/);
});

test("quicknet witness preserves the same 48 signature bytes with minimal round encoding", () => {
  const wire = encodeWitness({ round, sig: signature }, QUICKNET);
  assert.deepEqual(wire[0], signature);
  assert.deepEqual(decodeWitness(wire, QUICKNET), { round, sig: signature });
  assert.throws(() => decodeWitness(wire), /sig must be 64 bytes/);
  assert.throws(() => encodeWitness({ round, sig: new Uint8Array(64) }, QUICKNET), /sig must be 48 bytes/);
});
