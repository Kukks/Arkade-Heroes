import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { hex } from "@scure/base";
import { EVMNET, timeOfRound } from "@arkade/beacon";
import { Roll, Sheet, State, decode, encode } from "@arkade/packet-state";
import { HUNT_LEAD, MAX_DEPTH, huntRound, huntTerms, resolveHunt } from "./wilds.ts";

const f = JSON.parse(readFileSync(new URL("../../test/vm/testdata/wilds.json", import.meta.url), "utf8"));

test("resolveHunt writes the outcome record the VM rows accept, for a won, a lost and a bell-decided hunt", () => {
  for (const h of [f.won, f.lost, f.bell]) {
    const hunter = { sheet: decode(Sheet, hex.decode(f.sheet)), state: decode(State, hex.decode(h.state)), terms: huntTerms(h.element, h.depth) };
    const r = resolveHunt(hunter, hex.decode(f.signatures.hunt));
    assert.equal(hex.encode(encode(Roll, r.outcome)), h.outcome);
    assert.equal(hex.encode(r.seed), h.seed);
    assert.deepEqual([r.won, r.reward, r.round, r.fight.over], [h.won, BigInt(h.reward), f.round, h.over]);
  }
});

test("a hunt's round is the first one due at or after its start plus HUNT_LEAD", () => {
  const due = timeOfRound(f.round, EVMNET);
  assert.equal(huntRound(due - HUNT_LEAD), f.round);
  assert.equal(huntRound(due - HUNT_LEAD - 1), f.round);
  assert.equal(huntRound(due - HUNT_LEAD + 1), f.round + 1);
  assert.equal(huntRound(f.start), f.round);
});

test("hunt terms hold an element below 8 and a depth up to MAX_DEPTH, the rest zero", () => {
  assert.deepEqual(huntTerms(7, MAX_DEPTH), Uint8Array.of(7, MAX_DEPTH, ...new Uint8Array(30)));
  assert.throws(() => huntTerms(8, 0), RangeError);
  assert.throws(() => huntTerms(0, MAX_DEPTH + 1), RangeError);
});
