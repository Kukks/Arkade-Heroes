import { sha256 } from "@noble/hashes/sha2.js";
import { concatBytes, utf8ToBytes } from "@noble/hashes/utils.js";
import { ELEMENTS, GENOME_BYTES, Locus, elementOf, expressed, gen0Genome, tierOf, variantOf } from "./genome.ts";

export const MAX_REPLAY_ROUNDS = 20;

export const K = {
  LEVEL_DIV: 25, LEVEL_CAP: 98, LEVEL_SQRT_BIT: 64,
  APT_BASE: 20, APT_TIER: 8, APT_VAR_DIV: 4, GROW_BASE: 8, GROW_TIER: 2, GROW_DIV: 16,
  HP_BASE: 16, HP_MUL: 2, DEF_DIV: 2,
  CRIT_BASE: 32, CRIT_MIN: 8, CRIT_CAP: 128, CRIT_EDGE: 3, CRIT_ROLL_CAP: 255,
  DODGE_BASE: 28, DODGE_MIN: 4, DODGE_CAP: 96, DODGE_EDGE: 2,
  INIT_SPREAD: 16, TEMPER_INIT: 4,
  RING_STRONG: 112, RING_TIER: 3, RING_WEAK: 92, PERCENT: 100,
  VAR_LOW: 75, VAR_SPAN: 51, CRIT_NUM: 2, CRIT_DEN: 1, MIN_DAMAGE: 1,
  BURN_ROUNDS: 3, BURN_DIV: 16, BURN_FLOOR: 1, SHIELD_ROUNDS: 1, SHIELD_DIV: 2, DRAIN_DIV: 2,
  ART_TIER_PCT: 10, MONSTER_HP_PCT: 70, DEPTH_LEVELS: 3, DEPTH_OFFSET: 2, DEPTH_SPREAD: 3,
} as const;

export const F = { MAG: 1, BURN: 2, SHIELD: 4, DRAIN: 8, STUN: 16 } as const;
type ArtProfile = readonly [name: string, power: number, flags: number, crit: number, param: number];
const PROFILES = [
  ["Cleave", 130, 0, 0, 0],
  ["Twin Fangs", 100, 0, 96, 0],
  ["Rend", 85, F.BURN, 0, 0],
  ["Leech Strike", 95, F.DRAIN, 0, 0],
  ["Shield Bash", 85, F.STUN, 0, 128],
  ["Bulwark", 70, F.SHIELD, 0, 0],
  ["Ambush", 90, 0, 160, 0],
  ["Hamstring", 100, F.STUN, 32, 64],
] as const satisfies readonly ArtProfile[];
const MAGIC_NAMES = ["Bolt", "Radiant Lance", "Ember Lash", "Umbral Drain", "Frost Bind", "Ward", "Starfall", "Hex"];
export const ARTS: readonly ArtProfile[] = [
  ...PROFILES,
  ...PROFILES.map(([, power, flags, crit, param], i): ArtProfile => [MAGIC_NAMES[i]!, power, flags | F.MAG, crit, param]),
];
export const PATTERNS = [[1, 2, 0], [1, 0, 2], [2, 1, 0], [2, 0, 1], [0, 1, 2], [0, 2, 1]] as const;

export interface Art {
  readonly name: string;
  readonly power: number;
  readonly flags: number;
  readonly crit: number;
  readonly param: number;
}

const STRIKE: Art = { name: "Strike", power: K.PERCENT, flags: 0, crit: 0, param: 0 };
const WILD_TAG = utf8ToBytes("wild");
const DEPTH_TAG = utf8ToBytes("depth");

export interface FighterBlock {
  hp: number;
  atk: number;
  mag: number;
  def: number;
  init: number;
  grace: number;
  fortune: number;
  elem: number;
  elemTier: number;
  pattern: number;
  arts: readonly [Art, Art, Art];
}

export interface FighterState {
  hp: number;
  burn: number;
  shield: number;
  stun: number;
}

export type FightState = readonly [FighterState, FighterState];
export type Side = 0 | 1;

export interface FightEvent {
  who: Side;
  art?: string;
  stunned?: true;
  dodged?: true;
  crit?: true;
  dmg?: number;
  heal?: number;
  shielded?: true;
  shield?: true;
  burn?: true;
  stun?: true;
}

export interface FightRound {
  round: number;
  events: FightEvent[];
  hp: [number, number];
  /** Hit points each side lost to burning at the end of the round, or null if it was not burning. */
  burned: [number | null, number | null];
  /** sha256(seed ‖ u32le(round)), the round's randomness. */
  rolls: Uint8Array;
}

const div = (a: number, b: number): number => Math.floor(a / b);
const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

function isqrt(n: number): number {
  let r = 0;
  for (let bit: number = K.LEVEL_SQRT_BIT; bit >= 1; bit >>= 1) {
    if ((r + bit) * (r + bit) <= n) r += bit;
  }
  return r;
}

export const levelOf = (xp: number | bigint): number =>
  isqrt(Math.min(div(Number(xp), K.LEVEL_DIV), K.LEVEL_CAP * K.LEVEL_CAP));

export function aptitude(allele: number, level: number): number {
  const tier = tierOf(allele);
  return K.APT_BASE + K.APT_TIER * tier + div(variantOf(allele), K.APT_VAR_DIV)
    + div((K.GROW_BASE + K.GROW_TIER * tier) * level, K.GROW_DIV);
}

function art(allele: number): Art {
  const [name, power, flags, crit, param] = ARTS[variantOf(allele) % ARTS.length]!;
  return { name, power: div(power * (K.PERCENT + K.ART_TIER_PCT * tierOf(allele)), K.PERCENT), flags, crit, param };
}

export function block(genome: Uint8Array, level: number): FighterBlock {
  if (genome.length !== GENOME_BYTES) throw new RangeError(`genome must be ${GENOME_BYTES} bytes`);
  const might = aptitude(expressed(genome, Locus.MIGHT), level);
  const vigor = aptitude(expressed(genome, Locus.VIGOR), level);
  const grace = aptitude(expressed(genome, Locus.GRACE), level);
  const wit = aptitude(expressed(genome, Locus.WIT), level);
  const fortune = aptitude(expressed(genome, Locus.FORTUNE), level);
  const temper = expressed(genome, Locus.TEMPER);
  return {
    hp: K.HP_BASE + K.HP_MUL * vigor, atk: might, mag: wit, def: div(vigor + wit, K.DEF_DIV),
    init: grace + K.TEMPER_INIT * tierOf(temper), grace, fortune,
    elem: elementOf(genome), elemTier: tierOf(expressed(genome, Locus.ELEMENT)),
    pattern: variantOf(temper) % PATTERNS.length,
    arts: [STRIKE, art(expressed(genome, Locus.ART_1)), art(expressed(genome, Locus.ART_2))],
  };
}

type GearStat = "atk" | "def" | "init" | "fortune";

/**
 * Kind k of the gear catalog raises one stat by `pct` percent of it plus `flat`. Initiative and fortune act
 * through a gap of fixed width, so a flat bonus weighs the same at every level; attack and defence scale.
 */
export const GEAR: readonly { readonly stat: GearStat; readonly pct: number; readonly flat: number }[] = [
  { stat: "atk", pct: 4, flat: 0 },
  { stat: "def", pct: 8, flat: 0 },
  { stat: "init", pct: 0, flat: 2 },
  { stat: "fortune", pct: 0, flat: 2 },
];

/** The fighter with item `kind` equipped; a kind outside the catalog changes nothing. */
export function equip(fighter: FighterBlock, kind: number): FighterBlock {
  const g = Number.isInteger(kind) ? GEAR[kind - 1] : undefined;
  if (!g) return fighter;
  const v = fighter[g.stat];
  return { ...fighter, [g.stat]: Math.min(0xffff, v + div(v * g.pct, K.PERCENT) + g.flat) };
}

export const BLOCK_BYTES = 25;
export const STATE_BYTES = 10;

export function encodeBlock(fighter: FighterBlock): Uint8Array {
  const { hp, atk, mag, def, init, grace, fortune, elem, elemTier, pattern, arts } = fighter;
  const bytes = new Uint8Array(BLOCK_BYTES);
  const view = new DataView(bytes.buffer);
  [hp, atk, mag, def, init, grace, fortune].forEach((value, i) => view.setUint16(2 * i, value, true));
  bytes.set([elem, elemTier, pattern], 14);
  arts.slice(1).forEach(({ power, flags, crit, param }, i) => bytes.set([power, flags, crit, param], 17 + 4 * i));
  return bytes;
}

function decodeArt(bytes: Uint8Array, offset: number): Art {
  const [power, flags, crit, param] = bytes.subarray(offset, offset + 4);
  // The tier changes power, so the other three bytes identify the profile.
  const profile = ARTS.find(([, , f, c, p]) => f === flags && c === crit && p === param);
  if (!profile) throw new RangeError("unknown art profile");
  return { name: profile[0], power: power!, flags: flags!, crit: crit!, param: param! };
}

export function decodeBlock(bytes: Uint8Array): FighterBlock {
  if (bytes.length !== BLOCK_BYTES) throw new RangeError(`fighter block must be ${BLOCK_BYTES} bytes`);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const pattern = bytes[16]!;
  if (pattern >= PATTERNS.length) throw new RangeError("unknown temper pattern");
  return {
    hp: view.getUint16(0, true), atk: view.getUint16(2, true), mag: view.getUint16(4, true),
    def: view.getUint16(6, true), init: view.getUint16(8, true), grace: view.getUint16(10, true),
    fortune: view.getUint16(12, true), elem: bytes[14]!, elemTier: bytes[15]!, pattern,
    arts: [STRIKE, decodeArt(bytes, 17), decodeArt(bytes, 21)],
  };
}

export const initialState = (a: FighterBlock, b: FighterBlock): FightState => [
  { hp: a.hp, burn: 0, shield: 0, stun: 0 },
  { hp: b.hp, burn: 0, shield: 0, stun: 0 },
];

export function encodeState(state: FightState): Uint8Array {
  const bytes = new Uint8Array(STATE_BYTES);
  const view = new DataView(bytes.buffer);
  state.forEach(({ hp, burn, shield, stun }, i) => {
    view.setUint16(5 * i, hp, true);
    bytes.set([burn, shield, stun], 5 * i + 2);
  });
  return bytes;
}

export function decodeState(bytes: Uint8Array): FightState {
  if (bytes.length !== STATE_BYTES) throw new RangeError(`fight state must be ${STATE_BYTES} bytes`);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const side = (i: number): FighterState => ({
    hp: view.getUint16(i, true), burn: bytes[i + 2]!, shield: bytes[i + 3]!, stun: bytes[i + 4]!,
  });
  return [side(0), side(5)];
}

export const critOf = (me: FighterBlock, foe: FighterBlock): number =>
  clamp(K.CRIT_BASE + K.CRIT_EDGE * (me.fortune - foe.fortune), K.CRIT_MIN, K.CRIT_CAP);
export const dodgeOf = (me: FighterBlock, foe: FighterBlock): number =>
  clamp(K.DODGE_BASE + K.DODGE_EDGE * (me.grace - foe.grace), K.DODGE_MIN, K.DODGE_CAP);

export function ringPct(att: Pick<FighterBlock, "elem" | "elemTier">, def: Pick<FighterBlock, "elem">): number {
  if ((att.elem + 1) % ELEMENTS.length === def.elem) return K.RING_STRONG + K.RING_TIER * att.elemTier;
  if ((def.elem + 1) % ELEMENTS.length === att.elem) return K.RING_WEAK;
  return K.PERCENT;
}

/** Damage before the variance roll, critical hit, shield and minimum damage. */
export function hitPower(me: FighterBlock, foe: FighterBlock, art: Art, pct = ringPct(me, foe)): number {
  const stat = art.flags & F.MAG ? me.mag : me.atk;
  const raw = div(div(stat * art.power, K.PERCENT) * stat, stat + foe.def);
  return div(raw * pct, K.PERCENT);
}

interface Fighter extends FighterBlock {
  side: Side;
  crit: number;
  dodge: number;
}

function act(
  me: Fighter, foe: Fighter, sm: FighterState, sf: FighterState, pct: number,
  round: number, r: Uint8Array, k: number, events: FightEvent[],
): void {
  if (sm.stun) {
    sm.stun = 0;
    events.push({ who: me.side, stunned: true });
    return;
  }
  const pattern = PATTERNS[me.pattern]!;
  const a = me.arts[pattern[round % pattern.length]!];
  const ev: FightEvent = { who: me.side, art: a.name };
  if (r[k]! < foe.dodge) {
    ev.dodged = true;
    events.push(ev);
    return;
  }
  let dmg = div(hitPower(me, foe, a, pct) * (K.VAR_LOW + (r[k + 1]! % K.VAR_SPAN)), K.PERCENT);
  if (r[k + 2]! < Math.min(K.CRIT_ROLL_CAP, me.crit + a.crit)) {
    dmg = div(dmg * K.CRIT_NUM, K.CRIT_DEN);
    ev.crit = true;
  }
  if (sf.shield > 0) {
    dmg = div(dmg, K.SHIELD_DIV);
    ev.shielded = true;
  }
  dmg = Math.max(dmg, K.MIN_DAMAGE);
  sf.hp = Math.max(sf.hp - dmg, 0);
  ev.dmg = dmg;
  if (a.flags & F.DRAIN) {
    const heal = Math.min(div(dmg, K.DRAIN_DIV), me.hp - sm.hp);
    sm.hp += heal;
    ev.heal = heal;
  }
  if (a.flags & F.SHIELD) {
    sm.shield = K.SHIELD_ROUNDS + 1;
    ev.shield = true;
  }
  if (sf.hp > 0 && (a.flags & F.BURN)) {
    sf.burn = K.BURN_ROUNDS;
    ev.burn = true;
  }
  if (sf.hp > 0 && (a.flags & F.STUN) && r[k + 3]! < a.param) {
    sf.stun = 1;
    ev.stun = true;
  }
  events.push(ev);
}

export function fight(seed: Uint8Array, a: FighterBlock, b: FighterBlock, rounds: number, state = initialState(a, b), from = 0) {
  if (seed.length !== GENOME_BYTES) throw new RangeError(`seed must be ${GENOME_BYTES} bytes`);
  const active: readonly [Fighter, Fighter] = [
    { ...a, side: 0, crit: critOf(a, b), dodge: dodgeOf(a, b) },
    { ...b, side: 1, crit: critOf(b, a), dodge: dodgeOf(b, a) },
  ];
  const current: FightState = [{ ...state[0] }, { ...state[1] }];
  const pct = [ringPct(a, b), ringPct(b, a)] as const;
  const roundBytes = new Uint8Array(4);
  const roundView = new DataView(roundBytes.buffer);
  const log: FightRound[] = [];
  let i = from;
  for (; i < from + rounds && current[0].hp > 0 && current[1].hp > 0; i++) {
    if (i < 0 || i > 0xffff_ffff) throw new RangeError("round must fit in four bytes");
    roundView.setUint32(0, i, true);
    const r = sha256(concatBytes(seed, roundBytes));
    const events: FightEvent[] = [];
    const first = a.init + (r[0]! % K.INIT_SPREAD) >= b.init + (r[1]! % K.INIT_SPREAD) ? 0 : 1;
    const second = first === 0 ? 1 : 0;
    act(active[first], active[second], current[first], current[second], pct[first], i, r, 2, events);
    if (current[second].hp > 0) {
      act(active[second], active[first], current[second], current[first], pct[second], i, r, 6, events);
    }
    const burned: FightRound["burned"] = [null, null];
    for (const side of [0, 1] as const) {
      const s = current[side];
      if (s.hp > 0 && s.burn > 0) {
        const before = s.hp;
        s.hp = Math.max(s.hp - Math.max(div(active[side].hp, K.BURN_DIV), 1), K.BURN_FLOOR);
        burned[side] = before - s.hp;
        s.burn--;
      }
      if (s.shield > 0) s.shield--;
    }
    log.push({ round: i, events, hp: [current[0].hp, current[1].hp], burned, rolls: r });
  }
  const [sa, sb] = current;
  const over = sa.hp === 0 || sb.hp === 0;
  const winner: Side = sb.hp === 0 ? 0 : sa.hp === 0 ? 1 : sa.hp * b.hp >= sb.hp * a.hp ? 0 : 1;
  return { state: current, rounds: i, played: i - from, over, winner, log };
}

export function monster(seed: Uint8Array, element: number, depth: number): FighterBlock & { genome: Uint8Array; level: number } {
  if (seed.length !== GENOME_BYTES) throw new RangeError(`seed must be ${GENOME_BYTES} bytes`);
  if (!Number.isInteger(element) || element < 0 || element > 255) throw new RangeError("element must fit in a byte");
  const genome = gen0Genome(sha256(concatBytes(seed, WILD_TAG)));
  genome[2 * Locus.ELEMENT] = element;
  const depthRoll = sha256(concatBytes(seed, DEPTH_TAG))[0]! % K.DEPTH_SPREAD;
  const level = clamp(K.DEPTH_LEVELS * depth - K.DEPTH_OFFSET + depthRoll, 0, K.LEVEL_CAP);
  const fighter = block(genome, level);
  return { ...fighter, hp: div(fighter.hp * K.MONSTER_HP_PCT, K.PERCENT), genome, level };
}
