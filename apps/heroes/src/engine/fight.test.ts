import { test } from "node:test";
import assert from "node:assert/strict";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils.js";
import { winChance } from "../web/odds.ts";
import { FIRST_DUEL_ROUND_CAP } from "./duel.ts";
import { COMMON, GENOME_BYTES, Locus, gen0Genome } from "./genome.ts";
import { GEAR, K, block, decodeBlock, decodeState, encodeBlock, encodeState, equip, fight, levelOf, monster, type FighterBlock } from "./fight.ts";
import vectors from "./fight-vectors.json" with { type: "json" };
import gearVectors from "./gear-vectors.json" with { type: "json" };

const outcome = ({ state, rounds, over, winner }: ReturnType<typeof fight>) => ({ state, rounds, over, winner });

test("forty fights reproduce the recorded six-round and continued outcomes", () => {
  assert.equal(vectors.length, 40);
  for (const [i, v] of vectors.entries()) {
    const seed = hexToBytes(v.seed);
    const a = block(hexToBytes(v.a.genome), v.a.level);
    const wild = "element" in v.b ? monster(seed, v.b.element!, v.b.depth!) : undefined;
    if (wild) {
      assert.equal(bytesToHex(wild.genome), v.b.genome, `fight ${i} wild genome`);
      assert.equal(wild.level, v.b.level, `fight ${i} wild level`);
      assert.equal(wild.hp, v.b.hp, `fight ${i} wild health`);
    }
    const b = wild ?? block(hexToBytes(v.b.genome), v.b.level);
    const after6 = fight(seed, a, b, 6);
    assert.deepEqual(outcome(after6), v.after6, `fight ${i} after six rounds`);
    const after10 = fight(
      seed, decodeBlock(encodeBlock(a)), decodeBlock(encodeBlock(b)), 4,
      decodeState(encodeState(after6.state)), after6.rounds,
    );
    assert.deepEqual(outcome(after10), v.after10, `fight ${i} after continuation`);
    assert.equal(after10.played, v.after10.rounds - v.after6.rounds, `fight ${i} continuation length`);
    const full = fight(seed, a, b, 10);
    assert.deepEqual([...after6.log, ...after10.log], full.log, `fight ${i} replay`);
  }
});

test("fighter blocks and round states use fixed-width little-endian fields", () => {
  const genome = new Uint8Array(GENOME_BYTES).fill(255);
  genome[2 * Locus.ART_2] = 2 * COMMON + 6;
  const fighter = block(genome, K.LEVEL_CAP);
  const bytes = encodeBlock(fighter);
  assert.equal(bytesToHex(bytes), "5201a100a100a100b100a100a1000704058c1120406c00a000");
  assert.deepEqual(decodeBlock(Uint8Array.of(0xff, ...bytes).subarray(1)), fighter);
  assert.throws(() => decodeBlock(bytes.subarray(1)), RangeError);

  const state = [{ hp: 312, burn: 3, shield: 0, stun: 1 }, { hp: 275, burn: 0, shield: 1, stun: 0 }] as const;
  const encoded = encodeState(state);
  assert.equal(bytesToHex(encoded), "38010300011301000100");
  assert.deepEqual(decodeState(Uint8Array.of(0xff, ...encoded).subarray(1)), state);
  assert.throws(() => decodeState(encoded.subarray(1)), RangeError);
});

test("experience converts to whole levels and stops at level 98", () => {
  for (const [xp, level] of [[0, 0], [24, 0], [25, 1], [99, 1], [100, 2], [240099, 97], [240100, 98], [4294967295, 98]] as const) {
    assert.equal(levelOf(xp), level);
    assert.equal(levelOf(BigInt(xp)), level);
  }
});

test("a monster's element must fit in a byte", () => {
  const seed = new Uint8Array(GENOME_BYTES);
  for (const element of [-1, 256, 1.5]) assert.throws(() => monster(seed, element, 1), /element must fit in a byte/);
  assert.equal(monster(seed, 255, 1).genome[2 * Locus.ELEMENT], 255);
});

test("equip reproduces the shared gear vectors, raising only its kind's stat and leaving the block it is given", () => {
  assert.equal(gearVectors.length, 91);
  for (const [i, v] of gearVectors.entries()) {
    const before = decodeBlock(hexToBytes(v.block));
    const after = equip(before, v.kind);
    assert.equal(bytesToHex(encodeBlock(after)), v.equipped, `vector ${i}, kind ${v.kind}`);
    assert.equal(bytesToHex(encodeBlock(before)), v.block, `vector ${i}: the block given changed`);
    const changed = (Object.keys(before) as (keyof FighterBlock)[]).filter((k) => before[k] !== after[k]);
    assert.ok(changed.every((k) => k === GEAR[v.kind - 1]?.stat), `vector ${i} changed ${changed.join()}`);
  }
});

test("a kind outside the catalog, or not a whole number, changes nothing", () => {
  const b = block(gen0Genome(new Uint8Array(GENOME_BYTES).fill(7)), 40);
  for (const kind of [0, 5, 255, -1, 1.5, Number.NaN]) assert.deepEqual(equip(b, kind), b);
});

test("an equipped hero beats its own unequipped copy more than half the time and at most 55%, both seats averaged", () => {
  const genomes = Array.from({ length: 64 }, (_, g) => gen0Genome(sha256(Uint8Array.of(g, 0xfe))));
  for (let kind = 1; kind <= GEAR.length; kind++) {
    for (const level of [0, 10, 40, 98]) {
      let won = 0;
      for (const genome of genomes) {
        const a = block(genome, level), e = equip(a, kind);
        won += winChance((seed) => fight(seed, e, a, FIRST_DUEL_ROUND_CAP).winner === 0) + winChance((seed) => fight(seed, a, e, FIRST_DUEL_ROUND_CAP).winner === 1);
      }
      const chance = won / (2 * genomes.length);
      assert.ok(chance > 0.5 && chance <= 0.55, `kind ${kind} at level ${level}: ${chance}`);
    }
  }
});
