import assert from "node:assert/strict";
import { test } from "node:test";
import { F, type Art } from "../../engine/fight.ts";
import type { Line } from "../fight-replay.ts";
import { combatCue } from "./combat.ts";

const arts: Art[] = [
  { name: "Frost Bind", flags: F.MAG | F.STUN, param: 128, power: 85, crit: 0 },
  { name: "Cleave", flags: 0, param: 0, power: 130, crit: 0 },
];
const cue = (event: Partial<Line>) => combatCue({ kind: "hit", who: 0, text: "", hp: [4, 6], ...event }, arts);

test("battle sounds follow the resolved move, even when a spell fails to stun or heal", () => {
  assert.equal(cue({ art: "Frost Bind", stun: true }), "stun");
  assert.equal(cue({ art: "Frost Bind" }), "magic");
  assert.equal(cue({ art: "Cleave" }), "power");
  assert.equal(cue({ art: "Strike" }), "hit");
  assert.equal(cue({ burn: true }), "burn");
  assert.equal(cue({ shield: true }), "shield");
  assert.equal(cue({ shielded: true }), "shield");
  assert.equal(cue({ heal: 5 }), "drain");
  assert.equal(cue({ heal: 0 }), "hit");
});

test("critical hits, dodges, burning and lost turns take priority over a move’s usual sound", () => {
  for (const kind of ["crit", "dodge", "burn", "stunned"] as const) {
    assert.equal(cue({ kind, art: "Frost Bind" }), kind);
  }
});
