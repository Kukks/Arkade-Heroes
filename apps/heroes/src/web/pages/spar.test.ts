import assert from "node:assert/strict";
import { test } from "node:test";
import { hex } from "@scure/base";
import vectors from "../../engine/fight-vectors.json" with { type: "json" };
import { block, equip } from "../../engine/fight.ts";
import { fightPath, parseFightLink, PRACTICE_ROUNDS } from "../fight-link.ts";
import { replay } from "../fight-replay.ts";
import { winChance } from "../odds.ts";
import { matchupPath, sparKit, sparSide, sparStats, sparWins, SPAR_SAMPLE } from "./spar.ts";

const v = vectors[0]!;
const left = { sheet: { genome: hex.decode(v.a.genome) }, state: { xp: 10_000n } };
const right = { sheet: { genome: hex.decode(v.b.genome!) }, state: { xp: 0n } };

test("old matchup links stay unchanged and loan gear preserves both seats", () => {
  const path = "/compare/4294967303?with=4294967308";
  assert.equal(matchupPath(4294967303n, 4294967308n, false, sparKit()), path);
  assert.equal(matchupPath(4294967303n, 4294967308n, true, [0, 0]), path + "&level=10");
  assert.equal(matchupPath(4294967303n, 4294967308n, true, [3, 4]), path + "&level=10&gear=34");
  assert.equal(matchupPath(4294967303n, 4294967308n, false, [0, 1]), path + "&gear=01");
  assert.deepEqual(sparKit("04"), [0, 4]);
  assert.deepEqual(sparKit("30"), [3, 0]);
  assert.deepEqual(sparKit("12"), [1, 2]);
});

test("incomplete or unknown gear leaves both heroes unequipped", () => {
  for (const code of [undefined, null, "", "2", "100", "50", "15", "-1", "3e", "1.2", " 12", "34\n"]) {
    assert.deepEqual(sparKit(code), [0, 0]);
  }
});

test("loan gear and practice levels survive replay sharing without changing the original fighters", () => {
  const a = sparSide(left, 10, 4), b = sparSide(right, 10, 2);
  const link = { seed: hex.decode(v.seed), a, b, rounds: PRACTICE_ROUNDS };
  const parsed = parseFightLink(fightPath(link));
  assert.ok("seed" in parsed);
  assert.deepEqual(parsed, link);
  const { corners } = replay(parsed);
  for (const [seat, side] of [a, b].entries()) {
    assert.deepEqual(sparStats(side), equip(block(side.genome, 10), side.item!));
    assert.deepEqual(corners[seat]!.block, sparStats(side));
  }
  assert.deepEqual(sparSide(left, undefined, 0), { genome: left.sheet.genome, level: 20 });
  assert.deepEqual(sparSide(right, undefined, 0), { genome: right.sheet.genome, level: 0 });
});

test("the first hero’s win count agrees with replaying the same 256 fights for each kit", () => {
  assert.equal(SPAR_SAMPLE, 256);
  for (const [first, second, wins] of [[0, 0, 207], [4, 0, 214], [4, 2, 203]] as const) {
    const a = sparSide(left, 10, first), b = sparSide(right, 10, second);
    const rival = winChance(seed => replay({ seed, a, b, rounds: PRACTICE_ROUNDS }).winner === 1);
    assert.equal(sparWins(a, b), wins);
    assert.equal(wins, SPAR_SAMPLE * (1 - rival));
  }
});
