import assert from "node:assert/strict";
import { test } from "node:test";
import { K, PATTERNS, block, critOf, hitPower } from "../engine/fight.ts";
import { CHAMPIONS, GATES, RELICS, choice, gateFor } from "./trials.ts";
import { training } from "./training.ts";

const day = "2026-03-15";

test("the yard demonstrates each champion’s automatic move order and effects", () => {
  const gate = gateFor(day, 0);
  const sequence = (hero: number) => training(gate, hero, 0).moves.map(m => [m.name, m.effect, m.magic]);
  assert.deepEqual(sequence(0), [["Ambush", "crit", false], ["Rend", "burn", false], ["Strike", "strike", false]]);
  assert.deepEqual(sequence(1), [["Cleave", "power", false], ["Bulwark", "shield", false], ["Strike", "strike", false]]);
  assert.deepEqual(sequence(2), [["Frost Bind", "stun", true], ["Umbral Drain", "drain", true], ["Strike", "strike", false]]);
  assert.equal(training(gate, 0, 0).moves[0]!.crit, 204 / 256);
  assert.match(training(gate, 2, 0).moves[0]!.detail, /50% chance/);
});

test("Nightglass boosts the mage’s spells and healing but leaves physical moves unchanged", () => {
  const gate = gateFor(day, 0);
  for (const hero of [0, 1]) assert.ok(training(gate, hero, 3).moves.every(m => m.damage === m.baseDamage));
  const mage = training(gate, 2, 3);
  assert.deepEqual(mage.moves.map(m => [m.baseDamage, m.damage]), [[15, 22], [17, 25], [11, 11]]);
  assert.match(mage.moves[1]!.detail, /up to 12 missing HP/);
  assert.match(training(gate, 2, 0).moves[1]!.detail, /up to 8 missing HP/);
});

test("all five gates preview each relic from public stats alone without changing builds", () => {
  for (const index of GATES.keys()) {
    const { builds, opponent } = gateFor(day, index);
    const gate = { builds, opponent }, before = structuredClone(gate);
    const foe = opponent.block;
    for (const [hero, champion] of CHAMPIONS.entries()) {
      for (const item of RELICS.keys()) {
        const preview = training(gate, hero, item);
        const { block: equipped, level } = builds[choice(hero, item)]!;
        const bare = block(champion.genome, level);
        const opening = foe.arts[PATTERNS[foe.pattern]![0]];
        assert.deepEqual(preview.incoming, {
          name: opening.name,
          damage: Math.max(K.MIN_DAMAGE, hitPower(foe, equipped, opening)),
          baseDamage: Math.max(K.MIN_DAMAGE, hitPower(foe, bare, opening)),
        });
        assert.equal(preview.level, level);
        assert.equal(preview.hp, bare.hp - (item === 2 ? 10 : 0));
        let first = 0;
        for (let a = 0; a < K.INIT_SPREAD; a++) {
          for (let b = 0; b < K.INIT_SPREAD; b++) if (equipped.init + a >= foe.init + b) first++;
        }
        assert.equal(preview.first, first / K.INIT_SPREAD ** 2);
        for (const [i, slot] of PATTERNS[equipped.pattern]!.entries()) {
          const art = equipped.arts[slot], move = preview.moves[i]!;
          assert.equal(move.damage, Math.max(K.MIN_DAMAGE, hitPower(equipped, foe, art)));
          assert.equal(move.baseDamage, Math.max(K.MIN_DAMAGE, hitPower(bare, foe, art)));
          assert.equal(move.crit, Math.min(K.CRIT_ROLL_CAP, critOf(equipped, foe) + art.crit) / 256);
        }
      }
    }
    assert.deepEqual(gate, before);
  }
});
