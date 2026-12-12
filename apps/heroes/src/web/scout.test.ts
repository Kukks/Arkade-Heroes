import assert from "node:assert/strict";
import { test } from "node:test";
import { hex } from "@scure/base";
import { K, block, equip, fight } from "../engine/fight.ts";
import vectors from "../engine/fight-vectors.json" with { type: "json" };
import { firstChance, scout, scoutFighter } from "./scout.ts";
import { CHAMPIONS, choice, gateFor } from "./trials.ts";

test("first move odds count every initiative roll and award a tie only to side A", () => {
  for (let gap = -18; gap <= 18; gap++) {
    let a = 0;
    for (let i = 0; i < K.INIT_SPREAD; i++) {
      for (let j = 0; j < K.INIT_SPREAD; j++) if (gap + i >= j) a++;
    }
    assert.equal(firstChance(40 + gap, 40, 0), a / 256);
    assert.equal(firstChance(40, 40 + gap, 1), 1 - a / 256);
  }
  assert.equal(firstChance(40, 40, 0), 136 / 256);
});

test("scouting warns about wasted speed and distinguishes a capped crit rate from an ineffective charm", () => {
  const fighter = (index: number, seat: "a" | "b") => block(hex.decode(vectors[index]![seat].genome!), 10);
  const a = fighter(0, "a"), b = fighter(0, "b");
  assert.match(scout(a, equip(a, 3), b, 0).hint, /Already first/);
  assert.match(scout(b, equip(b, 3), a, 1).hint, /Still second/);
  const charm = scout(a, equip(a, 4), b, 0);
  assert.equal(charm.you.moves[0]!.crit, 17 / 256);
  assert.equal(charm.oldYou.moves[0]!.crit, 11 / 256);
  assert.equal(charm.them.moves[2]!.crit, 47 / 256);
  assert.equal(charm.oldThem.moves[2]!.crit, 53 / 256);
  const hero = fighter(32, "a");
  assert.match(scout(hero, equip(hero, 4), fighter(32, "b"), 0).hint, /Rival base crit/);
  const lucky = { ...a, fortune: 1000 };
  assert.match(scout(lucky, equip(lucky, 4), b, 0).hint, /capped/);
});

test("scout shows the trial tradeoffs for both heroes and follows their actual attack order", () => {
  const gate = gateFor("2026-03-15", 0);
  const read = (hero: number, item: number) => {
    const build = gate.builds[choice(hero, item)]!;
    return scout(block(CHAMPIONS[hero]!.genome, build.level), build.block, gate.opponent.block, 0);
  };
  const sun = read(1, 0);
  assert.deepEqual(sun.you.moves.map(m => m.name), ["Cleave", "Bulwark", "Strike"]);
  assert.equal(sun.you.moves[0]!.damage, 33);
  assert.equal(sun.oldYou.moves[0]!.damage, 22);
  assert.ok(sun.them.moves[0]!.damage > sun.oldThem.moves[0]!.damage);
  assert.match(read(1, 3).hint, /No magic/);
  assert.match(read(2, 0).hint, /Strike/);
  assert.match(read(1, 1).hint, /Incoming/);
  assert.match(read(1, 2).hint, /25.8% → 85.9%/);
});

test("the move previews agree with the engine after applying rolls and shields", () => {
  const seen = new Set<string>();
  for (const v of vectors) {
    if (!v.b.genome) continue;
    const a = block(hex.decode(v.a.genome), v.a.level), b = block(hex.decode(v.b.genome), v.b.level!);
    const reads = [scoutFighter(a, b), scoutFighter(b, a)] as const;
    for (const round of fight(hex.decode(v.seed), a, b, 6).log) {
      round.events.forEach((event, index) => {
        if (event.stunned || event.dodged) return;
        const move = reads[event.who].moves[round.round % 3]!;
        assert.equal(move.name, event.art);
        const variance = K.VAR_LOW + round.rolls[3 + index * 4]! % K.VAR_SPAN;
        const critical = round.rolls[4 + index * 4]! / 256 < move.crit;
        assert.equal(critical, !!event.crit);
        let expected = Math.floor(move.damage * variance / K.PERCENT);
        if (critical) expected = Math.floor(expected * K.CRIT_NUM / K.CRIT_DEN);
        if (event.shielded) expected = Math.floor(expected / K.SHIELD_DIV);
        assert.equal(Math.max(K.MIN_DAMAGE, expected), event.dmg);
        seen.add(move.magic ? "magic" : "physical");
        if (critical) seen.add("critical");
        if (event.shielded) seen.add("shielded");
      });
    }
  }
  assert.deepEqual(seen, new Set(["magic", "physical", "critical", "shielded"]));
});
