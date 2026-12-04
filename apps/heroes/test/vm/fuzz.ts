// Random library calls with the engines' answers, for TestFuzz in fuzz_test.go to replay on the VM.
// tsx test/vm/fuzz.ts <fight|genetics|outside|levels> <cases> <seed label> <out.jsonl>
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { absorb, absorbBounded, breedsOf, childGeneration, cooldownOf, kinOf, mix, type Pedigree } from "../../src/engine/breed.ts";
import {
  block, encodeBlock, encodeState, fight, initialState, K, levelOf, monster,
  type FighterBlock, type FighterState, type FightState,
} from "../../src/engine/fight.ts";
import { COMMON, GENOME_BYTES, LOCI, Locus } from "../../src/engine/genome.ts";
import { matchupBytes } from "./fight-fixture.ts";

export type Call = { fn: string; args: Record<string, string>; packet: string; want: string };
export type FuzzCase = { id: string; contract: "fight" | "genetics"; meta: Record<string, string | number | boolean>; calls: Call[] };
export const REFUSED = "engine refuses";

const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");
const le = (value: number | bigint, width: number) => {
  const bytes = Buffer.alloc(8);
  bytes.writeBigUInt64LE(BigInt(value));
  return bytes.subarray(0, width).toString("hex");
};

export class Draw {
  #label: string;
  #counter = 0;
  #pool: Uint8Array = new Uint8Array(0);
  #at = 0;
  constructor(label: string) { this.#label = label; }
  bytes(n: number): Uint8Array {
    const out = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      if (this.#at === this.#pool.length) {
        this.#pool = createHash("sha256").update(`${this.#label}/${this.#counter++}`).digest();
        this.#at = 0;
      }
      out[i] = this.#pool[this.#at++]!;
    }
    return out;
  }
  below(n: number): number {
    let value = 0;
    for (const byte of this.bytes(6)) value = value * 256 + byte;
    return value % n;
  }
  pick<T>(items: readonly T[]): T { return items[this.below(items.length)]!; }
  u64(): bigint { return Buffer.from(this.bytes(8)).readBigUInt64LE(); }
}

const EDGE_ALLELES = [0, 1, 3, 4, 7, 8, 15, 16, 25, 26, 47, 48, 51, 52, 53, 103, 104, 127, 128, 155, 156, 159, 160, 207, 208, 209, 254, 255];
const XP_EDGES = [0, 1, 24, 25, 26, 127, 128, 255, 256, 32767, 32768, 65535, 65536, 2 ** 23 - 1, 2 ** 23, 2 ** 24,
  2 ** 31 - 1, 2 ** 31, 2 ** 31 + 1, 2 ** 32 - 26, 2 ** 32 - 25, 2 ** 32 - 2, 2 ** 32 - 1];
const GENERATIONS = [0, 1, 4, 5, 10, 11, 65534, 65535];
const CHANCES = [0, 1, 255, 256];
const SERIALS = [0n, 1n, 2n, 127n, 128n, 255n, 256n, 32767n, 32768n, 2n ** 31n, 2n ** 32n, 2n ** 32n + 7n,
  2n ** 53n + 1n, 2n ** 63n - 1n, 2n ** 63n, 2n ** 64n - 1n];

// A sweep genome takes every byte value at every position over 256 consecutive sweeps.
export function genome(r: Draw, sweep?: number): Uint8Array {
  if (sweep !== undefined) return Uint8Array.from({ length: GENOME_BYTES }, (_, j) => (sweep + 97 * j) & 255);
  const raw = r.bytes(GENOME_BYTES);
  switch (r.below(4)) {
    case 0: return raw;
    case 1: return raw.map((byte) => byte % COMMON);
    case 2: {
      const first = r.below(5) * COMMON;
      return raw.map((byte) => first + byte % Math.min(COMMON, 256 - first));
    }
    default: return raw.map(() => r.pick(EDGE_ALLELES));
  }
}

const LEVEL_DELTAS = [-26, -25, -1, 0, 1, 24, 25];

export function experience(r: Draw): number {
  switch (r.below(5)) {
    case 0: {
      const level = r.below(K.LEVEL_CAP + 2);
      return Math.max(0, K.LEVEL_DIV * level * level + r.pick(LEVEL_DELTAS));
    }
    case 1: return 2 ** 32 - 1 - r.below(4096);
    case 2: return r.pick(XP_EDGES);
    case 3: return r.below(K.LEVEL_DIV * (K.LEVEL_CAP + 1) ** 2);
    default: return r.below(2 ** 32);
  }
}

// Every round from the start to the last one stays within four bytes, as the engine requires.
function roundFrom(r: Draw, count: number): number {
  const last = 2 ** 32 - count;
  switch (r.below(6)) {
    case 0: return 0;
    case 1: return r.below(1000);
    case 2: return last - r.below(8);
    case 3: return 2 ** 31 - 6 + r.below(12);
    case 4: return Math.max(0, r.pick([128, 256, 32768, 65536, 2 ** 23, 2 ** 24]) - r.below(count + 1));
    default: return r.below(last + 1);
  }
}

function startState(r: Draw, a: FighterBlock, b: FighterBlock): [string, FightState] {
  const plausible = (f: FighterBlock): FighterState =>
    ({ hp: r.pick([0, 1, f.hp, r.below(f.hp + 1)]), burn: r.below(4), shield: r.below(3), stun: r.below(2) });
  const extreme = (): FighterState => ({
    hp: r.pick([0, 1, 127, 128, 255, 256, 32767, 32768, 65535, r.below(65536)]),
    burn: r.pick([0, 1, 127, 128, 255, r.below(256)]),
    shield: r.pick([0, 1, 127, 128, 255, r.below(256)]),
    stun: r.pick([0, 1, 127, 128, 255, r.below(256)]),
  });
  const start = initialState(a, b);
  switch (r.below(8)) {
    case 5: return ["plausible", [plausible(a), plausible(b)]];
    case 6: return ["unreachable", [extreme(), extreme()]];
    case 7: {
      const side = r.below(2);
      return ["over", [{ ...start[0], hp: side === 0 ? 0 : start[0].hp }, { ...start[1], hp: side === 1 ? 0 : start[1].hp }]];
    }
    default: return ["initial", start];
  }
}

const outcome = (result: ReturnType<typeof fight>) =>
  hex(encodeState(result.state)) + (result.over ? "01" : "00") + (result.winner === 1 ? "01" : "00");

export function fightCase(label: string, n: number): FuzzCase {
  const r = new Draw(`${label}/fight/${n}`);
  const sweep = n % 4 === 3 ? n >> 2 : undefined;
  const seed = r.bytes(32);
  const genomeA = genome(r, sweep);
  const xpA = experience(r);
  const a = block(genomeA, levelOf(xpA));
  const monsterSeed = r.bytes(32);
  const element = r.below(4) === 0 ? r.below(256) : r.below(8);
  const depth = r.below(4) === 0 ? r.pick([0, 1, 33, 34, 35, 40]) : r.below(41);
  const wild = monster(monsterSeed, element, depth);
  const kind = r.pick(["wild", "wild", "hero", "hero", "mirror"] as const);
  const genomeB = genome(r, sweep === undefined ? undefined : sweep + 41);
  const xpB = experience(r);
  const b = kind === "wild" ? wild : kind === "mirror" ? a : block(genomeB, levelOf(xpB));
  const count = 1 + r.below(12);
  const from = roundFrom(r, count);
  const [stateKind, start] = startState(r, a, b);

  const derive = (g: Uint8Array, xp: number, own: FighterBlock): Call => ({
    fn: "derive", args: { genome: hex(g), xp: String(xp), seed: hex(monsterSeed), element: String(element), depth: String(depth) },
    packet: hex(encodeBlock(own)) + hex(encodeBlock(wild)), want: "",
  });
  const level = (xp: number): Call => ({ fn: "level", args: { xp: String(xp) }, packet: le(levelOf(xp), 1), want: "" });
  const [aHex, bHex] = [hex(encodeBlock(a)), hex(encodeBlock(b))];
  const step = (fn: string, round: number, state: FightState, extra: Record<string, string>, result: ReturnType<typeof fight>): Call => ({
    fn, args: { seed: hex(seed), from: String(round), ...extra, a: aHex, b: bHex, state: hex(encodeState(state)) }, packet: outcome(result), want: "",
  });

  const calls = [derive(genomeA, xpA, a), level(xpA)];
  if (kind === "hero") calls.push(derive(genomeB, xpB, b), level(xpB));
  calls.push({ fn: "odds", args: { a: aHex, b: bHex }, packet: hex(matchupBytes(a, b)), want: "" });
  let state = start;
  for (let round = from; round < from + count; round++) {
    const result = fight(seed, a, b, 1, state, round);
    calls.push(step("one", round, state, {}, result));
    state = result.state;
    if (result.over) break;
  }
  state = start;
  for (let done = 0; done < count; done += 6) {
    const rounds = Math.min(6, count - done);
    const result = fight(seed, a, b, rounds, state, from + done);
    calls.push(step("many", from + done, state, { count: String(rounds) }, result));
    state = result.state;
  }
  const final = fight(seed, a, b, count, start, from);
  return {
    id: `fight/${n}`, contract: "fight", calls,
    meta: { kind, xpA, xpB: kind === "hero" ? xpB : -1, element, depth, from, count, stateKind, played: final.played, over: final.over, winner: final.winner },
  };
}

const generation = (r: Draw) => r.below(3) === 0 ? r.pick(GENERATIONS) : r.below(2) === 0 ? r.below(41) : r.below(65536);
function serial(r: Draw): bigint {
  switch (r.below(3)) {
    case 0: return r.pick(SERIALS);
    case 1: return (1n << 32n) * BigInt(1 + r.below(8)) + BigInt(r.below(4));
    default: return r.u64();
  }
}

function candidate(r: Draw, before: Uint8Array, dead: Uint8Array): [string, Uint8Array] {
  const after = before.slice();
  const locus = r.below(LOCI);
  switch (r.below(6)) {
    case 0: return ["unchanged", after];
    case 1: after[2 * locus] = (after[2 * locus]! + 1 + r.below(255)) & 255; return ["expressed", after];
    case 2:
      for (let i = 0; i < LOCI; i++) if (r.below(2)) after[2 * i + 1] = dead[2 * i]!;
      return ["donors", after];
    case 3: after[2 * locus + 1] = dead[2 * locus]!; return ["donor", after];
    case 4: after[2 * locus + 1] = r.below(256); return ["arbitrary", after];
    default: return ["absorbed", absorb(r.bytes(32), before, dead, r.below(257))];
  }
}

export function geneticsCase(label: string, n: number): FuzzCase {
  const r = new Draw(`${label}/genetics/${n}`);
  const sweep = n % 4 === 3 ? n >> 2 : undefined;
  const g = (role: number) => genome(r, sweep === undefined ? undefined : sweep + 41 * role);
  const calls: Call[] = [];

  const seed = r.bytes(32), sire = g(0), dam = g(1), childGen = generation(r), kin = r.below(2);
  const child = mix(seed, sire, dam, childGen, kin).genome;
  const vitality = child[2 * Locus.VITALITY]!;
  calls.push({
    fn: "checkChild", args: { seed: hex(seed), sire: hex(sire), dam: hex(dam), generation: String(childGen), kin: String(kin) },
    packet: hex(child) + le(breedsOf(vitality, childGen), 1) + le(cooldownOf(vitality, childGen), 4), want: "",
  });

  const pool = [0n, ...Array.from({ length: 1 + r.below(4) }, () => serial(r))];
  const hero = (): Pedigree => ({ serial: r.pick(pool), sire: r.pick(pool), dam: r.pick(pool) });
  const ha = hero(), hb = hero(), aGeneration = generation(r), bGeneration = generation(r);
  const kinship = kinOf(ha, hb);
  calls.push({
    fn: "checkKinship",
    args: {
      aSerial: String(ha.serial), aSire: String(ha.sire), aDam: String(ha.dam),
      bSerial: String(hb.serial), bSire: String(hb.sire), bDam: String(hb.dam),
      aGeneration: String(aGeneration), bGeneration: String(bGeneration),
    },
    packet: le(kinship, 1) + le(childGeneration(aGeneration, bGeneration), 2), want: "",
  });

  const absorbSeed = r.bytes(32), survivor = g(2), dead = g(3);
  const chance = r.below(2) === 0 ? r.pick(CHANCES) : r.below(257);
  const absorbed = absorb(absorbSeed, survivor, dead, chance);
  calls.push({
    fn: "checkAbsorb", args: { seed: hex(absorbSeed), survivor: hex(survivor), dead: hex(dead), chance: String(chance) },
    packet: hex(absorbed) + le(absorbBounded(survivor, absorbed, dead) ? 1 : 0, 1), want: "",
  });

  const before = g(4), boundDead = g(5);
  const [change, after] = candidate(r, before, boundDead);
  const bounded = absorbBounded(before, after, boundDead);
  calls.push({ fn: "checkBound", args: { before: hex(before), dead: hex(boundDead) }, packet: hex(after), want: bounded ? "" : "candidate bound" });

  return {
    id: `genetics/${n}`, contract: "genetics", calls,
    meta: { generation: childGen, kin, kinship, aGeneration, bGeneration, chance, taken: hex(absorbed) !== hex(survivor), change, bounded },
  };
}

// Not random: both sides of every level boundary, levels 0 to 99.
export function levelCase(_label: string, n: number): FuzzCase {
  const level = Math.floor(n / LEVEL_DELTAS.length);
  const xp = Math.max(0, K.LEVEL_DIV * level * level + LEVEL_DELTAS[n % LEVEL_DELTAS.length]!);
  return { id: `levels/${n}`, contract: "fight", meta: { level, xp }, calls: [{ fn: "level", args: { xp: String(xp) }, packet: le(levelOf(xp), 1), want: "" }] };
}

// Inputs outside the engines' domain: the engine's answer, or REFUSED where it throws.
export function outsideCase(label: string, n: number): FuzzCase {
  const r = new Draw(`${label}/outside/${n}`);
  const seed = r.bytes(32);
  const a = block(genome(r), levelOf(experience(r)));
  const b = block(genome(r), levelOf(experience(r)));
  const [aHex, bHex] = [hex(encodeBlock(a)), hex(encodeBlock(b))];
  const start = initialState(a, b);
  const attempt = (rounds: number, from: number) => {
    try { return outcome(fight(seed, a, b, rounds, start, from)); } catch { return undefined; }
  };
  const round = (fn: string, from: number, extra: Record<string, string>, rounds: number): Call => {
    const packet = attempt(rounds, from);
    return { fn, args: { seed: hex(seed), from: String(from), ...extra, a: aHex, b: bHex, state: hex(encodeState(start)) }, packet: packet ?? "00", want: packet ? "" : REFUSED };
  };
  const outside = ["roundPast32", "roundNegative", "windowAcross32", "xpPast32", "elementPastByte"][n % 5]!;
  let call: Call;
  switch (outside) {
    case "roundPast32": call = round("one", 2 ** 32 + r.below(8), {}, 1); break;
    case "roundNegative": call = round("one", -1 - r.below(8), {}, 1); break;
    case "windowAcross32": call = round("many", 2 ** 32 - 1 - r.below(5), { count: "6" }, 6); break;
    case "xpPast32": {
      const xp = r.pick([2 ** 32, 2 ** 32 + 24, 2 ** 32 + 25, 2 ** 40, 2 ** 53 - 1]) + r.below(2);
      call = { fn: "level", args: { xp: String(xp) }, packet: le(levelOf(xp), 1), want: "" };
      break;
    }
    default: {
      const g = genome(r), monsterSeed = r.bytes(32), element = r.pick([256, 257, 300, 311, 312, 1000, -1]), depth = r.below(41);
      call = {
        fn: "derive", args: { genome: hex(g), xp: "0", seed: hex(monsterSeed), element: String(element), depth: String(depth) },
        packet: hex(encodeBlock(block(g, 0))) + hex(encodeBlock(monster(monsterSeed, element, depth))), want: "",
      };
    }
  }
  return { id: `outside/${n}`, contract: "fight", calls: [call], meta: { outside } };
}

function main() {
  const [kind, cases, label, out] = process.argv.slice(2);
  const build = { fight: fightCase, genetics: geneticsCase, outside: outsideCase, levels: levelCase }[kind ?? ""];
  if (!build || !cases || !label || !out) throw new Error("usage: tsx test/vm/fuzz.ts <fight|genetics|outside|levels> <cases> <seed label> <out.jsonl>");
  const lines: string[] = [];
  let calls = 0;
  for (let n = 0; n < Number(cases); n++) {
    const c = build(label, n);
    calls += c.calls.length;
    lines.push(JSON.stringify(c));
  }
  writeFileSync(out, lines.join("\n") + "\n");
  console.log(`${kind}: ${cases} cases, ${calls} calls, seed label ${JSON.stringify(label)} -> ${out}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
