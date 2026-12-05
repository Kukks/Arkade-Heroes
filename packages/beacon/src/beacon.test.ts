import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { verifyBeacon, randomness, publicKeyFields } from "./verify.ts";
import { timeOfRound, roundAt } from "./rounds.ts";
import { encodeWitness, decodeWitness } from "./witness.ts";
import { fetchLatest, fetchRound, EVMNET } from "./relays.ts";

interface Vector {
  chainHash: string;
  publicKey: string;
  genesis: number;
  period: number;
  round: number;
  randomness: string;
  signature: string;
}
const V = JSON.parse(readFileSync(new URL("../vectors/evmnet.json", import.meta.url), "utf8")) as Vector;
const sigBytes = Uint8Array.from(Buffer.from(V.signature, "hex"));
const chain = { genesis: V.genesis, period: V.period };

test("the committed evmnet vector verifies against the group key", () => {
  assert.equal(verifyBeacon(V.publicKey, BigInt(V.round), V.signature), true);
});

test("a tampered signature does not verify", () => {
  const bad = sigBytes.slice();
  bad[0] = bad[0]! ^ 0x01;
  assert.equal(verifyBeacon(V.publicKey, BigInt(V.round), bad), false);
});

test("a valid signature for the wrong round does not verify", () => {
  assert.equal(verifyBeacon(V.publicKey, BigInt(V.round) + 1n, V.signature), false);
});

test("randomness is sha256 of the signature", () => {
  assert.equal(Buffer.from(randomness(V.signature)).toString("hex"), V.randomness);
});

test("a wrong-length signature is refused", () => {
  assert.throws(() => verifyBeacon(V.publicKey, BigInt(V.round), new Uint8Array(63)), /64 bytes/);
});

test("a round converts to a time and back", () => {
  assert.equal(roundAt(timeOfRound(V.round, chain), chain), V.round);
  assert.equal(timeOfRound(1, chain), chain.genesis);
  assert.equal(roundAt(chain.genesis, chain), 1);
});

test("roundAt steps exactly at the period boundary", () => {
  const t = timeOfRound(V.round, chain);
  assert.equal(roundAt(t - 1, chain), V.round - 1);
  assert.equal(roundAt(t, chain), V.round);
  assert.equal(roundAt(t + chain.period - 1, chain), V.round);
  assert.equal(roundAt(t + chain.period, chain), V.round + 1);
});

test("the witness round-trips and carries signature then round", () => {
  const items = encodeWitness({ round: BigInt(V.round), sig: sigBytes });
  assert.equal(items.length, 2);
  assert.deepEqual(items[0], sigBytes);
  assert.equal(Buffer.from(items[1]!).toString("hex"), "c0f95d01"); // 22936000, minimal Script number
  const back = decodeWitness(items);
  assert.equal(back.round, BigInt(V.round));
  assert.deepEqual(back.sig, sigBytes);
});

test("the witness keeps its own signature bytes: changing the caller's array after the call changes nothing", () => {
  const sig = sigBytes.slice();
  const items = encodeWitness({ round: BigInt(V.round), sig });
  sig.fill(0);
  assert.deepEqual(items[0], sigBytes);
  const back = decodeWitness(items);
  items[0]!.fill(0);
  assert.deepEqual(back.sig, sigBytes);
});

test("encodeWitness and decodeWitness return fresh Uint8Arrays that share no memory with a Buffer argument", () => {
  const sig = Buffer.from(sigBytes);
  const items = encodeWitness({ round: BigInt(V.round), sig });
  const wire = items.map((b) => Buffer.from(b));
  const back = decodeWitness(wire);
  for (const out of [...items, back.sig]) assert.equal(Object.getPrototypeOf(out), Uint8Array.prototype);
  sig.fill(0);
  for (const b of wire) b.fill(0);
  assert.deepEqual(items[0], sigBytes);
  assert.deepEqual(back.sig, sigBytes);
});

test("outside 1 <= round < 2^63, verifyBeacon is false and encodeWitness throws", () => {
  const r = BigInt(V.round);
  for (const round of [r + (1n << 64n), r - (1n << 64n), r + (5n << 64n), 0n, 1n << 63n]) {
    assert.equal(verifyBeacon(V.publicKey, round, V.signature), false, `round ${round}`);
    assert.throws(() => encodeWitness({ round, sig: sigBytes }), RangeError);
  }
  assert.equal(encodeWitness({ round: (1n << 63n) - 1n, sig: sigBytes })[1]!.length, 8);
});

test("decodeWitness refuses a round that is not minimally encoded, as the script does", () => {
  const [sig, round] = encodeWitness({ round: BigInt(V.round), sig: sigBytes });
  const eightBytes = new Uint8Array(8);
  eightBytes.set(round!);
  for (const encoded of [Uint8Array.of(...round!, 0), eightBytes]) {
    assert.throws(() => decodeWitness([sig!, encoded]), /round is not minimally encoded/);
  }
});

test("encodeWitness refuses a bad signature length", () => {
  assert.throws(() => encodeWitness({ round: 1n, sig: new Uint8Array(10) }), /64 bytes/);
});

test("fetchRound returns the first relay response that verifies", async () => {
  const fetch = async () => ({ ok: true, json: async () => ({ round: V.round, signature: V.signature }) });
  const beacon = await fetchRound(V.round, { fetch, publicKey: V.publicKey, chainHash: V.chainHash });
  assert.equal(beacon.signature, V.signature);
  assert.equal(beacon.randomness, V.randomness);
});

test("fetchRound rejects a relay whose signature does not verify", async () => {
  const fetch = async () => ({ ok: true, json: async () => ({ round: V.round, signature: "00".repeat(64) }) });
  await assert.rejects(
    fetchRound(V.round, { fetch, publicKey: V.publicKey, chainHash: V.chainHash, relays: ["https://relay.invalid"] }),
    /no relay/,
  );
});

test("fetchLatest asks each relay for latest and skips one whose signature does not verify", async (t) => {
  t.mock.method(Date, "now", () => timeOfRound(V.round, chain) * 1000);
  const asked: string[] = [];
  const fetch = async (url: string) => {
    asked.push(url);
    const signature = url.startsWith("https://bad.invalid") ? "00".repeat(64) : V.signature;
    return { ok: true, json: async () => ({ round: V.round, signature }) };
  };
  const relays = ["https://bad.invalid", "https://good.invalid"];
  const beacon = await fetchLatest({ fetch, publicKey: V.publicKey, chainHash: V.chainHash, relays });
  assert.equal(beacon.round, V.round);
  assert.equal(beacon.signature, V.signature);
  assert.deepEqual(asked, relays.map((r) => `${r}/${V.chainHash}/public/latest`));
});

test("fetchLatest counts a round more than maxAgeSeconds, 30 by default, behind the local clock as that relay failing", async (t) => {
  const asked: string[] = [];
  const fetch = async (url: string) => {
    asked.push(url);
    return { ok: true, json: async () => ({ round: V.round, signature: V.signature }) };
  };
  const relays = ["https://a.invalid", "https://b.invalid"];
  const opts = { fetch, publicKey: V.publicKey, chainHash: V.chainHash, relays };
  let now = timeOfRound(V.round, chain) + 30;
  t.mock.method(Date, "now", () => now * 1000);
  assert.equal((await fetchLatest(opts)).round, V.round);
  now += 1;
  asked.length = 0;
  const stale = `round ${V.round} is more than 30 s old`;
  await assert.rejects(fetchLatest(opts), { message: `no relay returned a valid round latest: https://a.invalid: ${stale}; https://b.invalid: ${stale}` });
  assert.deepEqual(asked, relays.map((r) => `${r}/${V.chainHash}/public/latest`));
  assert.equal((await fetchLatest({ ...opts, maxAgeSeconds: 31 })).round, V.round);
  assert.equal((await fetchLatest({ ...opts, chainInfo: { genesis: chain.genesis + 1, period: chain.period } })).round, V.round);
  assert.equal((await fetchRound(V.round, opts)).round, V.round);
});

test("fetchLatest rejects when no relay verifies", async () => {
  const fetch = async () => ({ ok: true, json: async () => ({ round: V.round + 1, signature: V.signature }) });
  await assert.rejects(fetchLatest({ fetch, publicKey: V.publicKey, chainHash: V.chainHash, relays: ["https://relay.invalid"] }), /no relay/);
});

test("fetchRound leaves a relay that does not answer within timeoutMs for the next", { timeout: 2_000 }, async () => {
  const asked: string[] = [];
  const signals: (AbortSignal | undefined)[] = [];
  const fetch = (url: string, init?: { signal?: AbortSignal }) => {
    asked.push(url);
    signals.push(init?.signal);
    if (url.startsWith("https://silent.invalid")) return new Promise<never>(() => {});
    return Promise.resolve({ ok: true, json: async () => ({ round: V.round, signature: V.signature }) });
  };
  const relays = ["https://silent.invalid", "https://healthy.invalid"];
  const beacon = await fetchRound(V.round, { fetch, publicKey: V.publicKey, chainHash: V.chainHash, relays, timeoutMs: 50 });
  assert.equal(beacon.signature, V.signature);
  assert.equal(asked.length, 2);
  assert.equal(signals[0]?.aborted, true);
});

test("fetchLatest names each relay past its deadline, and a relay has 5 000 ms by default", { timeout: 2_000 }, async (t) => {
  t.mock.method(Date, "now", () => timeOfRound(V.round, chain) * 1000);
  const timeout = t.mock.method(AbortSignal, "timeout");
  const answer = async () => ({ ok: true, json: async () => ({ round: V.round, signature: V.signature }) });
  await fetchLatest({ fetch: answer, publicKey: V.publicKey, chainHash: V.chainHash, relays: ["https://relay.invalid"] });
  assert.deepEqual(timeout.mock.calls.map((c) => c.arguments[0]), [5_000]);
  const silent = () => new Promise<never>(() => {});
  await assert.rejects(
    fetchLatest({ fetch: silent,publicKey: V.publicKey, chainHash: V.chainHash, relays: ["https://a.invalid", "https://b.invalid"], timeoutMs: 20 }),
    /https:\/\/a\.invalid: .*timeout.*; https:\/\/b\.invalid: .*timeout/,
  );
});

test("publicKeyFields splits the group key into G2 constructor fields", () => {
  const f = publicKeyFields(V.publicKey);
  assert.equal(f.xC1, BigInt("0x" + V.publicKey.slice(0, 64)));
  assert.equal(f.yC0, BigInt("0x" + V.publicKey.slice(192, 256)));
});

test("the committed vector matches the packaged evmnet config", () => {
  assert.equal(V.publicKey, EVMNET.publicKey);
  assert.equal(V.chainHash, EVMNET.chainHash);
  assert.equal(V.genesis, EVMNET.genesis);
  assert.equal(V.period, EVMNET.period);
});
