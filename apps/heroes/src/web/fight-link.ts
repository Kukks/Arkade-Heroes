import { hex } from "@scure/base";
import { GEAR, K, MAX_REPLAY_ROUNDS, levelOf } from "../engine/fight.ts";
import { ELEMENTS } from "../engine/genome.ts";

export const MAX_ROUNDS = MAX_REPLAY_ROUNDS;
export const MAX_DEPTH = 40;
export const PRACTICE_ROUNDS = 4;

export interface HeroSide { readonly genome: Uint8Array; readonly level: number; readonly item?: number }
export interface WildSide { readonly element: number; readonly depth: number }
export interface FightLink { readonly seed: Uint8Array; readonly a: HeroSide; readonly b: HeroSide | WildSide; readonly rounds: number }
export type Field = "seed" | "a" | "b" | "rounds";
export interface LinkError { readonly field: Field; readonly error: string }

const NUM = "(0|[1-9][0-9]*)";
const SEED = /^[0-9a-f]{64}$/;
const HERO = new RegExp(`^([0-9a-f]{64})\\.${NUM}(?:\\.${NUM})?$`);
const WILD = new RegExp(`^wild\\.${NUM}\\.${NUM}$`);
const COUNT = new RegExp(`^${NUM}$`);

const HERO_FORM = `a hero: 64 lowercase hex characters, a dot and a level from 0 to ${K.LEVEL_CAP}, then optionally a dot and an item from 1 to ${GEAR.length}`;
const RULES: Record<Field, string> = {
  seed: "64 lowercase hex characters",
  a: HERO_FORM,
  b: `${HERO_FORM}, or wild.<element 0 to ${ELEMENTS.length - 1}>.<depth 0 to ${MAX_DEPTH}>`,
  rounds: `a whole number from 1 to ${MAX_ROUNDS}`,
};

function hero(text: string): HeroSide | null {
  const m = HERO.exec(text);
  const item = m?.[3] === undefined ? 0 : Number(m[3]);
  if (!m || Number(m[2]) > K.LEVEL_CAP || (m[3] !== undefined && (item < 1 || item > GEAR.length))) return null;
  return { genome: hex.decode(m[1]!), level: Number(m[2]), ...(item ? { item } : {}) };
}

function wild(text: string): WildSide | null {
  const m = WILD.exec(text);
  return m && Number(m[1]) < ELEMENTS.length && Number(m[2]) <= MAX_DEPTH ? { element: Number(m[1]), depth: Number(m[2]) } : null;
}

/** Reads `/fight?seed=…&a=…&b=…&rounds=…`; the first wrong field is named in plain words. */
export function parseFightLink(route: string): FightLink | LinkError {
  const at = route.indexOf("?");
  const params = new URLSearchParams(at < 0 ? "" : route.slice(at + 1));
  const read = {} as Record<Field, string>;
  for (const field of ["seed", "a", "b", "rounds"] as const) {
    const values = params.getAll(field);
    if (values.length !== 1) {
      return { field, error: values.length ? `The link gives the field "${field}" more than once.` : `The link has no field "${field}".` };
    }
    read[field] = values[0]!;
  }
  const wrong = (field: Field): LinkError => ({ field, error: `The field "${field}" must be ${RULES[field]}.` });
  if (!SEED.test(read.seed)) return wrong("seed");
  const a = hero(read.a);
  if (!a) return wrong("a");
  const b = hero(read.b) ?? wild(read.b);
  if (!b) return wrong("b");
  const rounds = COUNT.test(read.rounds) ? Number(read.rounds) : 0;
  if (rounds < 1 || rounds > MAX_ROUNDS) return wrong("rounds");
  return { seed: hex.decode(read.seed), a, b, rounds };
}

const side = (s: HeroSide | WildSide) => ("genome" in s ? `${hex.encode(s.genome)}.${s.level}${s.item ? `.${s.item}` : ""}` : `wild.${s.element}.${s.depth}`);

export const fightPath = ({ seed, a, b, rounds }: FightLink): string =>
  `/fight?seed=${hex.encode(seed)}&a=${side(a)}&b=${side(b)}&rounds=${rounds}`;

export function readMove(params: URLSearchParams, total: number) {
  const values = params.getAll("move");
  if (values.length !== 1 || !/^[1-9]\d*$/.test(values[0]!)) return null;
  const move = Number(values[0]);
  return move <= total ? move : null;
}

export const momentHref = (link: FightLink, move: number) => `#${fightPath(link)}&move=${move}`;

export const practicePath = (genome: Uint8Array, xp: bigint, element: number, depth: number, seed: Uint8Array): string =>
  fightPath({ seed, a: { genome, level: levelOf(xp) }, b: { element, depth }, rounds: PRACTICE_ROUNDS });
