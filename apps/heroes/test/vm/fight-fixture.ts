import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import {
  block, critOf, dodgeOf, encodeBlock, encodeState, fight, initialState, K, levelOf,
  monster, PATTERNS, ringPct, type FighterBlock, type FightState,
} from "../../src/engine/fight.ts";
import { COMMON, ELEMENTS, expressed, Locus, tierOf } from "../../src/engine/genome.ts";

const out = new URL("./testdata/fight.json", import.meta.url);
const REQUIRED = 3;
const DEEPEST_DEPTH = 32;
const SATURATING_DEPTH = Math.ceil((K.LEVEL_CAP + K.DEPTH_OFFSET) / K.DEPTH_LEVELS);
const TIERS = ["tier0", "tier1", "tier2", "tier3", "tier4"] as const;
const sha = (label: string) => createHash("sha256").update(label).digest();
const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");

const branches = [
  "dodge", "crit", "burn", "shield", "drain", "stun", "drainCapped", "burnFloor", "shieldedHit",
  "sameRoundStun", "nextRoundStun", "secondActorKnockedOut", "bellA", "bellB", "bellTie",
  "critFloor", "critCap", "dodgeFloor", "dodgeCap", "levelCap", "artTierBonus",
  "ringStrong", "ringWeak", "ringNeutral", "wildDepthZero", "wildDepthDeepest", "wildLevelCap",
  "xpUint32", "roundUint32", ...TIERS,
] as const;
type Branch = typeof branches[number];

function genome(id: number, side: string, tier: number): Uint8Array {
  const first = tier * COMMON;
  const width = Math.min(COMMON, 256 - first);
  return Uint8Array.from(sha(`vm-fixture/fight/${id}/${side}`), (byte) => first + byte % width);
}

function expected(from: number, state: FightState, result: ReturnType<typeof fight>) {
  return { from, state: hex(encodeState(state)), expected: hex(encodeState(result.state)), over: result.over, winner: result.winner };
}

export const matchupBytes = (a: FighterBlock, b: FighterBlock) =>
  Uint8Array.of(critOf(a, b), dodgeOf(b, a), ringPct(a, b), critOf(b, a), dodgeOf(a, b), ringPct(b, a));

function countRound(
  seed: Uint8Array,
  fighters: readonly [FighterBlock, FighterBlock],
  genomes: readonly [Uint8Array, Uint8Array],
  before: FightState,
  result: ReturnType<typeof fight>,
  seen: Set<Branch>,
) {
  const { round, events } = result.log[0]!;
  const counter = Buffer.alloc(4);
  counter.writeUInt32LE(round);
  const rolls = createHash("sha256").update(seed).update(counter).digest();
  const hp = before.map((side) => side.hp);
  const burn = before.map((side) => side.burn);
  if (events.length === 1) seen.add("secondActorKnockedOut");
  for (const [index, event] of events.entries()) {
    const side = event.who;
    const foe = side === 0 ? 1 : 0;
    const me = fighters[side];
    const other = fighters[foe];
    const k = 2 + 4 * index;
    if (event.stunned) {
      seen.add(before[side].stun ? "nextRoundStun" : "sameRoundStun");
      continue;
    }
    const dodgeRoll = rolls[k]!;
    const rawDodge = K.DODGE_BASE + K.DODGE_EDGE * (other.grace - me.grace);
    if ((dodgeRoll < rawDodge) !== (dodgeRoll < dodgeOf(other, me))) {
      seen.add(rawDodge < K.DODGE_MIN ? "dodgeFloor" : "dodgeCap");
    }
    if (event.dodged) seen.add("dodge");
    if (event.dmg === undefined) continue;
    const action = PATTERNS[me.pattern]![round % 3]!;
    const art = me.arts[action]!;
    const critRoll = rolls[k + 2]!;
    const rawCrit = K.CRIT_BASE + K.CRIT_EDGE * (me.fortune - other.fortune);
    if ((critRoll < Math.min(255, rawCrit + art.crit)) !== (critRoll < Math.min(255, critOf(me, other) + art.crit))) {
      seen.add(rawCrit < K.CRIT_MIN ? "critFloor" : "critCap");
    }
    if (event.crit) seen.add("crit");
    if (event.shielded) seen.add("shieldedHit");
    if (event.shield) seen.add("shield");
    if (event.stun) seen.add("stun");
    if (event.burn) {
      seen.add("burn");
      burn[foe] = K.BURN_ROUNDS;
    }
    hp[foe] = Math.max(0, hp[foe]! - event.dmg);
    if (event.heal !== undefined) {
      hp[side] = hp[side]! + event.heal;
      if (event.heal > 0) seen.add("drain");
      if (hp[side] === me.hp && event.heal < Math.floor(event.dmg / 2)) seen.add("drainCapped");
    }
    const ring = ringPct(me, other);
    seen.add(ring > 100 ? "ringStrong" : ring < 100 ? "ringWeak" : "ringNeutral");
    if (action > 0 && tierOf(expressed(genomes[side], action === 1 ? Locus.ART_1 : Locus.ART_2)) > 0) {
      seen.add("artTierBonus");
    }
  }
  for (const side of [0, 1] as const) {
    const after = result.state[side];
    const hpBeforeTick = hp[side]!;
    const tick = Math.max(1, Math.floor(fighters[side].hp / K.BURN_DIV));
    if (hpBeforeTick > 0 && hpBeforeTick <= tick && after.hp === 1 && after.burn === burn[side]! - 1) {
      seen.add("burnFloor");
    }
  }
}

function candidate(id: number) {
  const seed = sha(`vm-fixture/fight/${id}/seed`);
  const tier = id % TIERS.length;
  const ga = genome(id, "a", tier);
  const mirrored = id % 4 === 0;
  if (mirrored) {
    ga[2 * Locus.MIGHT] = 0;
    ga[2 * Locus.WIT] = 0;
  }
  const level = seed[0]! % (K.LEVEL_CAP + 1);
  const xp = id % 7 === 5 ? 0xffffffff : K.LEVEL_DIV * level ** 2 + seed[1]! % K.LEVEL_DIV;
  const a = block(ga, levelOf(xp));
  const element = seed[2]! % ELEMENTS.length;
  const depths = [0, DEEPEST_DEPTH, 0, SATURATING_DEPTH] as const;
  const depth = depths[Math.floor(id / 2) % depths.length]!;
  const creature = monster(seed, element, depth);
  const wild = id % 2 === 1;
  const gb = wild ? creature.genome : mirrored ? ga : genome(id, "b", seed[3]! % TIERS.length);
  const b = wild ? creature : mirrored ? a : block(gb, seed[4]! % (K.LEVEL_CAP + 1));
  const start = initialState(a, b);
  const from = id % 11 === 10 ? 0x81020304 : 0;
  const final = fight(seed, a, b, 6, start, from);
  const seen = new Set<Branch>([TIERS[tier]!]);
  if (levelOf(xp) === K.LEVEL_CAP && Math.floor(xp / K.LEVEL_DIV) > K.LEVEL_CAP ** 2) seen.add("levelCap");
  if (xp === 0xffffffff) seen.add("xpUint32");
  if (from > 0x7fffffff) seen.add("roundUint32");
  if (wild && depth === 0) seen.add("wildDepthZero");
  if (wild && depth === DEEPEST_DEPTH) seen.add("wildDepthDeepest");
  if (wild && depth === SATURATING_DEPTH && creature.level === K.LEVEL_CAP) seen.add("wildLevelCap");
  if (!final.over) {
    const [sa, sb] = final.state;
    const lead = sa.hp * b.hp - sb.hp * a.hp;
    seen.add(lead === 0 ? "bellTie" : final.winner === 0 ? "bellA" : "bellB");
  }

  const one: ReturnType<typeof expected>[] = [];
  let state = start;
  for (let round = from; round < final.rounds; round++) {
    const step = fight(seed, a, b, 1, state, round);
    countRound(seed, [a, b], [ga, gb], state, step, seen);
    one.push(expected(round, state, step));
    state = step.state;
  }
  const aBytes = hex(encodeBlock(a));
  return {
    seen,
    row: {
      id, seed: hex(seed), genome: hex(ga), xp, level: levelOf(xp), element, depth, wild,
      heroBlock: aBytes, monsterBlock: hex(encodeBlock(creature)), a: aBytes, b: hex(encodeBlock(b)),
      matchup: hex(matchupBytes(a, b)), one, six: expected(from, start, final),
    },
  };
}

type Edge = {
  name: string; genome: Uint8Array; xp: number; element: number; depth: number; from: number;
  b?: "mirror" | FighterBlock; start?: FightState;
};

const fill = (value: number) => new Uint8Array(32).fill(value);
const withElement = (g: Uint8Array, allele: number) => g.map((byte, i) => i === 2 * Locus.ELEMENT ? allele : byte);
const standing = (hp: number, burn: number, shield: number, stun: number) => ({ hp, burn, shield, stun });

const EDGES: readonly Edge[] = [
  { name: "all-top", genome: fill(255), xp: 0xffffffff, element: 255, depth: 40, from: 2 ** 32 - 6 },
  { name: "mirror-top", genome: fill(255), xp: 0xffffffff, element: 0, depth: 0, from: 2 ** 32 - 6, b: "mirror" },
  { name: "all-bottom", genome: fill(0), xp: 0, element: 0, depth: 0, from: 0 },
  { name: "level-1-below", genome: genome(10_001, "edge", 1), xp: 24, element: 3, depth: 1, from: 0 },
  { name: "level-1-at", genome: genome(10_001, "edge", 1), xp: 25, element: 3, depth: 1, from: 0 },
  { name: "level-98-below", genome: genome(10_002, "edge", 2), xp: 25 * 98 ** 2 - 1, element: 6, depth: 33, from: 7 },
  { name: "level-98-at", genome: genome(10_002, "edge", 2), xp: 25 * 98 ** 2, element: 6, depth: 34, from: 7 },
  { name: "round-sign-bit", genome: genome(10_003, "edge", 3), xp: 60_000, element: 1, depth: 20, from: 2 ** 31 - 3,
    b: block(genome(10_003, "edge-b", 3), 49) },
  { name: "monster-element-255-strong", genome: withElement(genome(10_004, "edge", 0), 0), xp: 1_000, element: 255, depth: 12, from: 0 },
  { name: "hero-element-215-strong", genome: withElement(genome(10_005, "edge", 4), 215), xp: 1_000, element: 0, depth: 12, from: 0 },
  { name: "state-bytes-past-sign", genome: genome(10_006, "edge", 2), xp: 90_000, element: 4, depth: 30, from: 2 ** 32 - 6,
    start: [standing(65535, 255, 255, 0), standing(32768, 128, 128, 128)] },
  { name: "both-down", genome: genome(10_007, "edge", 1), xp: 5_000, element: 5, depth: 8, from: 3, start: [standing(0, 2, 1, 1), standing(0, 0, 0, 0)] },
];

function edgeRow(id: number, edge: Edge) {
  const seed = sha(`vm-fixture/fight/edge/${edge.name}`);
  const a = block(edge.genome, levelOf(edge.xp));
  const creature = monster(seed, edge.element, edge.depth);
  const b = edge.b === "mirror" ? a : edge.b ?? creature;
  const start = edge.start ?? initialState(a, b);
  const final = fight(seed, a, b, 6, start, edge.from);
  const one: ReturnType<typeof expected>[] = [];
  let state = start;
  for (let round = edge.from; round === edge.from || round < final.rounds; round++) {
    const step = fight(seed, a, b, 1, state, round);
    one.push(expected(round, state, step));
    state = step.state;
  }
  const aBytes = hex(encodeBlock(a));
  return {
    id, name: edge.name, seed: hex(seed), genome: hex(edge.genome), xp: edge.xp, level: levelOf(edge.xp),
    element: edge.element, depth: edge.depth, wild: edge.b === undefined,
    heroBlock: aBytes, monsterBlock: hex(encodeBlock(creature)), a: aBytes, b: hex(encodeBlock(b)),
    matchup: hex(matchupBytes(a, b)), one, six: expected(edge.from, start, final),
  };
}

// Rounds the engine refuses: the script must refuse them too, not reuse another round's roll.
function refusals() {
  const seed = sha("vm-fixture/fight/refusal");
  const a = block(genome(10_100, "refusal-a", 1), 30);
  const b = block(genome(10_100, "refusal-b", 2), 30);
  const start = initialState(a, b);
  const row = (name: string, fn: "one" | "six", from: number, alias?: number) => {
    assert.throws(() => fight(seed, a, b, fn === "one" ? 1 : 6, start, from), /four bytes/);
    const aliased = alias === undefined ? undefined : fight(seed, a, b, 1, start, alias);
    const packet = aliased ? Uint8Array.of(...encodeState(aliased.state), aliased.over ? 1 : 0, aliased.winner) : new Uint8Array(12);
    return {
      name, fn, seed: hex(seed), from, a: hex(encodeBlock(a)), b: hex(encodeBlock(b)), state: hex(encodeState(start)),
      packet: hex(packet),
    };
  };
  return [
    row("round-3x2^32-aliases-round-0", "one", 3 * 2 ** 32, 0),
    row("round-minus-3-aliases-round-3", "one", -3, 3),
    row("first-round-past-four-bytes", "one", 2 ** 32),
    row("six-rounds-across-four-bytes", "six", 2 ** 32 - 3),
  ];
}

export function writeFightFixture(check: boolean) {
  const coverage = Object.fromEntries(branches.map((branch) => [branch, 0])) as Record<Branch, number>;
  const missing = () => branches.filter((branch) => coverage[branch] < REQUIRED);
  const fights: ReturnType<typeof candidate>["row"][] = [];
  // ponytail: cap the deterministic search at 10,000 candidates so lost coverage fails the gate.
  for (let id = 0; id < 10_000 && missing().length > 0; id++) {
    const { seen, row } = candidate(id);
    if (![...seen].some((branch) => coverage[branch] < REQUIRED)) continue;
    for (const branch of seen) coverage[branch]++;
    fights.push(row);
  }
  if (missing().length > 0) throw new Error(`Missing fight fixture coverage: ${missing().join(", ")}`);
  const edges = EDGES.map((edge, i) => edgeRow(10_000 + i, edge));
  const text = JSON.stringify({ coverage, fights: [...fights, ...edges], refusals: refusals() }, null, 2) + "\n";
  if (check) {
    if (readFileSync(out, "utf8") !== text) throw new Error("DRIFT testdata/fight.json: run `pnpm --filter @heroes/app fixture`");
    console.log("ok    testdata/fight.json");
  } else {
    writeFileSync(out, text);
    console.log("wrote testdata/fight.json");
  }
  console.log(`Fight coverage (${fights.length} fights): ${JSON.stringify(coverage)}`);
}
