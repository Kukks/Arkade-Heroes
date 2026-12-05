import { test } from "node:test";
import assert from "node:assert/strict";
import { sha256 } from "@noble/hashes/sha2.js";
import { EVMNET, timeOfRound } from "@arkade/beacon";
import { DUEL_LEAD, FIRST_DUEL_ROUND_CAP, bandOf, duelRound, rating, resolveDuel } from "./duel.ts";
import { block, fight, levelOf } from "./fight.ts";
import { gen0Genome } from "./genome.ts";

const terms = (low: number, high: number, tail = 0) => {
  const t = new Uint8Array(32);
  new DataView(t.buffer).setUint32(0, low, true);
  new DataView(t.buffer).setUint32(4, high, true);
  t[31] = tail;
  return t;
};

test("the duel round is the first due at or after the start plus the lead", () => {
  const due = timeOfRound(22_936_000, EVMNET);
  for (const start of [due - DUEL_LEAD, due - DUEL_LEAD - 1, due - DUEL_LEAD - 2, due - DUEL_LEAD + 1]) {
    const r = duelRound(start);
    assert.ok(timeOfRound(r, EVMNET) >= start + DUEL_LEAD && timeOfRound(r - 1, EVMNET) < start + DUEL_LEAD, `start ${start}`);
  }
  assert.equal(duelRound(due - DUEL_LEAD), 22_936_000);
  assert.equal(duelRound(BigInt(due - DUEL_LEAD + 1)), 22_936_001);
});

test("a band is low and high little-endian with a zero tail, low at most high", () => {
  assert.deepEqual(bandOf(terms(5, 9)), { low: 5, high: 9 });
  assert.deepEqual(bandOf(terms(7, 7)), { low: 7, high: 7 });
  assert.throws(() => bandOf(terms(9, 5)), /band well-formed/);
  assert.throws(() => bandOf(terms(5, 9, 1)), /band well-formed/);
  assert.throws(() => bandOf(new Uint8Array(31)), /32 bytes/);
});

test("resolveDuel fights side a as the challenger, and an acceptor outside the band loses", () => {
  const challenger = { genome: gen0Genome(sha256(Uint8Array.of(1))), xp: 900n, sessionId: new Uint8Array(12).fill(3) };
  const acceptor = { genome: gen0Genome(sha256(Uint8Array.of(2))), xp: 0n };
  const sig = sha256(Uint8Array.of(4));
  const b = block(acceptor.genome, levelOf(acceptor.xp));
  const r = rating(b);
  assert.equal(r, b.hp + b.atk + b.mag + b.def + b.init + b.grace + b.fortune);

  const inside = resolveDuel({ ...challenger, terms: terms(r, r) }, acceptor, sig, FIRST_DUEL_ROUND_CAP);
  const expected = fight(sha256(new Uint8Array([...sig, ...challenger.sessionId])), block(challenger.genome, levelOf(900n)), b, FIRST_DUEL_ROUND_CAP);
  assert.equal(inside.inBand, true);
  assert.deepEqual(inside.fight, expected);
  assert.equal(inside.winner, expected.winner);

  const outside = resolveDuel({ ...challenger, terms: terms(r + 1, r + 10) }, acceptor, sig, FIRST_DUEL_ROUND_CAP);
  assert.equal(outside.inBand, false);
  assert.equal(outside.winner, 0);
});

test("a duel at cap 4 settles at the bell after round four", () => {
  const fighter = { genome: gen0Genome(sha256(Uint8Array.of(1))), xp: 0n };
  const challenger = { ...fighter, sessionId: new Uint8Array(12), terms: terms(0, 0xffff_ffff) };
  const sig = sha256(Uint8Array.of(4));
  const atFour = resolveDuel(challenger, fighter, sig, 4);
  assert.equal(atFour.fight.rounds, 4);
  assert.equal(atFour.fight.over, false);
  assert.equal(atFour.winner, atFour.fight.winner);
  assert.ok(resolveDuel(challenger, fighter, sig, FIRST_DUEL_ROUND_CAP).fight.rounds > 4);
});
