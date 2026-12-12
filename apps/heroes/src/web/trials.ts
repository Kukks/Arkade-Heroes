import { sha256 } from "@noble/hashes/sha2.js";
import { utf8ToBytes } from "@noble/hashes/utils.js";
import { F, K, block, fight, type FighterBlock } from "../engine/fight.ts";
import { COMMON, Locus, gen0Genome } from "../engine/genome.ts";
import { battle, type Corner, type FightReplay } from "./fight-replay.ts";

const digest = (s: string) => sha256(utf8ToBytes("sky-trials/1/" + s));
export const today = () => new Date().toISOString().slice(0, 10);
export function trialDay(day: string | null) {
  if (day && /^20\d\d-\d\d-\d\d$/.test(day) && Number.isFinite(Date.parse(day)) &&
    new Date(day).toISOString().slice(0, 10) === day && day <= today()) return day;
  return today();
}

function champion(name: string, look: number, element: number, arts: [number, number], stats: number[], pattern: number) {
  const genome = gen0Genome(digest(name));
  for (const locus of [Locus.BODY, Locus.PATTERN, Locus.CREST]) genome[2 * locus] = look;
  for (const locus of [Locus.EYES, Locus.AURA, Locus.PALETTE]) genome[2 * locus] = 0;
  [...stats, element, pattern, ...arts].forEach((value, i) => { genome[2 * (Locus.MIGHT + i)] = value; });
  return { name, genome };
}

export const CHAMPIONS = [
  champion("Grove Ranger", 4, 1, [6, 2], [36, 16, 48, 12, 44], 0),
  champion("Ember Guard", 0, 0, [0, 5], [46, 48, 16, 20, 20], 0),
  champion("Rift Mage", 9, 7, [11, 12], [12, 24, 24, 51, 36], 2),
];

export const CHAMPION_STYLES = ["Fast ambush · Burns foes", "Heavy hits · Raises a shield", "Can stun · Drains health"];

export const RELICS = [
  { name: "Sunblade", gain: "+10 attack", cost: "−6 defence", atk: 10, def: -6 },
  { name: "Aegis", gain: "+12 defence", cost: "−7 initiative", def: 12, init: -7 },
  { name: "Windstep", gain: "+12 initiative", cost: "−10 HP", init: 12, hp: -10 },
  { name: "Nightglass", gain: "+10 magic", cost: "−5 defence", mag: 10, def: -5 },
];
export const GATES = ["Greenway", "Moonwell", "Cinder Pass", "Storm Peak", "Sky Throne"];
const ROUNDS = 5;
const HEROES = CHAMPIONS.length;
const ITEMS = RELICS.length;
const PLAYS = HEROES * ITEMS;

function build(hero: number, item: number, level: number): Corner {
  const { name, genome } = CHAMPIONS[hero]!;
  const relic = RELICS[item]!;
  const stats = block(genome, level);
  for (const key of ["hp", "atk", "def", "init", "mag"] as const) stats[key] += relic[key] ?? 0;
  return { name, genome, level, title: relic.name, block: stats };
}

export const choice = (hero: number, item: number) => hero * ITEMS + item;
export const heroOf = (pick: number) => Math.floor(pick / ITEMS);
export const itemOf = (pick: number) => pick % ITEMS;
export const encodeRun = (run: readonly number[]) => run.map(n => n.toString(16)).join("");

interface Gate { seed: Uint8Array; opponent: Corner; builds: Corner[] }

function wins(seed: Uint8Array, player: FighterBlock, opponent: FighterBlock) {
  return fight(seed, player, opponent, ROUNDS).winner === 0;
}

export function gateFor(day: string, index: number): Gate {
  const level = 4 + index * 6;
  const builds = Array.from({ length: PLAYS }, (_, i) => build(heroOf(i), itemOf(i), level));
  // Every gate must have solutions with multiple relics, even with one on cooldown.
  for (let roll = 0; roll < 96; roll++) {
    const seed = digest(`${day}/${index}/${roll}`);
    const genome = gen0Genome(digest(`foe/${day}/${index}/${roll}`));
    const foeLevel = level + index * 2;
    const opponent = { name: ["Scout", "Seer", "Sentinel", "Warden", "Sky King"][index]!, genome,
      level: foeLevel, title: GATES[index]!, block: block(genome, foeLevel) };
    const solutions = builds.map((b, i) => wins(seed, b.block, opponent.block) ? i : -1).filter(i => i >= 0);
    if (new Set(solutions.map(itemOf)).size < 2) continue;
    if (roll < 88 && (solutions.length > 10 - index || solutions.length < 6 - index)) continue;
    return { seed, opponent, builds };
  }
  // The reference course has a tested solution at every gate.
  if (day === "2026-03-15") throw new Error("Unplayable reference course");
  return gateFor("2026-03-15", index);
}

export function trialBattle(gate: Gate, pick: number, skins?: Uint8Array[]): FightReplay {
  const result = battle(gate.seed, [gate.builds[pick]!, gate.opponent], ROUNDS);
  if (!skins) return result;
  return { ...result, corners: [{ ...result.corners[0], genome: skins[heroOf(pick)]! }, result.corners[1]] };
}

const victory = 100;
const timeBonus = (round: number) => (ROUNDS - round) * 10;

function winScore(hp: number, maxHp: number, rounds: number) {
  const health = Math.floor(100 * hp / maxHp);
  const speed = timeBonus(rounds);
  return { base: victory, health, speed, total: victory + health + speed, hp, maxHp, rounds };
}

// Only public split totals and the player's draft enter a plan. The fight rolls stay hidden.
export function chasePlan(score: number, target: number, maxHp: number) {
  const needed = target + 1 - score;
  const examples = Array.from({ length: ROUNDS }, (_, index) => {
    const round = index + 1;
    const percent = needed - victory - timeBonus(round);
    const hp = Math.min(maxHp, Math.max(1, Math.ceil(percent * maxHp / 100)));
    const win = winScore(hp, maxHp, round);
    return { ...win, margin: score + win.total - target };
  });
  return { needed, examples, anyWin: winScore(1, maxHp, ROUNDS).total >= needed };
}

export function scoreBreakdown(gate: Gate, pick: number) {
  const hero = gate.builds[pick]!.block;
  const { winner, state, rounds } = fight(gate.seed, hero, gate.opponent.block, ROUNDS);
  const hp = state[0].hp, maxHp = hero.hp;
  return winner === 0 ? winScore(hp, maxHp, rounds)
    : { base: 0, health: 0, speed: 0, total: 0, hp, maxHp, rounds };
}

export const points = (gate: Gate, pick: number) => scoreBreakdown(gate, pick).total;

// Losses are notes about a single gate. They never enter a run, a cooldown or a challenge link.
export function readLosses(gate: Gate, code: string) {
  if (!/^[0-9ab]{1,12}$/.test(code)) return [];
  return [...new Set([...code].map(c => parseInt(c, 16)))].filter(pick => points(gate, pick) === 0);
}

// Coach from the finished fight only. Don't run the other builds to find a winning answer.
export function retryAdvice(bout: FightReplay, pick: number, cooling: number, losses: readonly number[]) {
  const [me, foe] = bout.corners;
  const last = bout.rounds.at(-1)!;
  const hp = last.state[1].hp;
  const first = bout.rounds.filter(r => r.first === 1).length;
  const magic = me.block.arts.some(a => a.flags & F.MAG);
  const relic = (stat: "mag" | "atk" | "init" | "def") => RELICS.findIndex(r => r[stat] && r[stat] > 0);
  const power = relic(magic ? "mag" : "atk"), speed = relic("init"), guard = relic("def");
  const close = hp * 4 <= foe.block.hp;
  const early = bout.over && bout.rounds.length < ROUNDS;
  const order = close ? [power, speed, guard] : early ? [guard, speed, power] : [speed, power, guard];
  const items = order.filter(i => {
    if (i === cooling || i === itemOf(pick) || losses.includes(choice(heroOf(pick), i))) return false;
    if (i !== speed) return true;
    const init = me.block.init - (RELICS[itemOf(pick)]!.init ?? 0) + RELICS[i]!.init!;
    return first > 0 && init + K.INIT_SPREAD - 1 >= foe.block.init;
  });
  const headline = bout.over ? `${foe.name} survived with ${hp} HP` : "Lost on HP percentage";
  const blow = last.lines.find(line => line.who === 1 && line.art && line.hp[0] === 0);
  const shares = bout.corners.map(({ block }, i) => 100 * last.state[i]!.hp / block.hp);
  const digits = shares[0]!.toFixed(1) === shares[1]!.toFixed(1) ? 2 : 1;
  const left = (i: 0 | 1) => `${last.state[i].hp}/${bout.corners[i].block.hp} (${shares[i]!.toFixed(digits)}%)`;
  const detail = blow ? `Round ${last.round + 1} · ${blow.art}${blow.kind === "crit" ? " crit" : ""} knocked you out.`
    : `You ${left(0)} · ${foe.name} ${left(1)}`;
  return { headline, detail, items, finalArt: blow?.art };
}

export function readRun(day: string, code: string) {
  if (!/^[0-9ab]{1,5}$/.test(code)) return null;
  const picks = [...code].map(c => parseInt(c, 16));
  let score = 0;
  const splits: number[] = [];
  for (const [i, pick] of picks.entries()) {
    if (i && itemOf(pick) === itemOf(picks[i - 1]!)) return null;
    const value = points(gateFor(day, i), pick);
    if (!value) return null;
    score += value;
    splits.push(score);
  }
  return { picks, score, splits };
}

export type TrialRun = NonNullable<ReturnType<typeof readRun>>;
export const scoreAt = (run: TrialRun, index: number) => run.splits[index]! - (run.splits[index - 1] ?? 0);

export function marksFor(earned: string, hero: number) {
  return RELICS.map((_, i) => earned.includes(encodeRun([choice(hero, i)])));
}

export function winMark(earned: string, pick: number) {
  return Array.from(new Set(earned + encodeRun([pick]))).sort().join("");
}

export function trialSkin(earned: string, hero: number) {
  return marksFor(earned, hero).every(Boolean) ? mantleSkin(hero) : CHAMPIONS[hero]!.genome;
}

export function mantleSkin(hero: number) {
  const skin = CHAMPIONS[hero]!.genome.slice();
  skin[2 * Locus.PATTERN] = 4 * COMMON + [45, 42, 44][hero]!;
  skin[2 * Locus.AURA] = 2;
  skin[2 * Locus.EYES] = 0;
  return skin;
}

export const trialUrl = (day: string, run: readonly number[] = []) =>
  `#/trials?day=${day}${run.length ? "&rival=" + encodeRun(run) : ""}`;
