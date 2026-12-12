import { COMMON, Locus } from "../engine/genome.ts";
import {
  BODY_PAINTS, CRESTS, CREST_FINISHES, FRAMES, MANTLE_PAINTS, MANTLES, pieceTier, type HeroLook,
} from "./render/foundry/appearance.ts";
import { CHAMPIONS } from "./trials.ts";

const layers = [
  { part: "frame", parts: FRAMES, locus: Locus.BODY, paint: "bodyPaint", finishes: BODY_PAINTS, tint: Locus.PALETTE },
  { part: "mantle", parts: MANTLES, locus: Locus.PATTERN, paint: "mantlePaint", finishes: MANTLE_PAINTS, tint: Locus.EYES },
  { part: "crest", parts: CRESTS, locus: Locus.CREST, paint: "crestFinish", finishes: CREST_FINISHES, tint: Locus.AURA },
] as const;

export const lookCode = (look: HeroLook) => layers.flatMap(({ part, paint }) => [look[part], look[paint]]).join("-");

export function readLook(code?: string | null): HeroLook | undefined {
  if (!code || !/^\d{1,2}(?:-\d{1,2}){5}$/.test(code)) return;
  const ids = code.split("-").map(Number);
  const look = { frame: 0, bodyPaint: 0, mantle: 0, mantlePaint: 0, crest: 0, crestFinish: 0 };
  for (const [i, { part, parts, paint, finishes }] of layers.entries()) {
    const shape = ids[2 * i]!, finish = ids[2 * i + 1]!;
    if (shape >= parts.length || finish >= finishes.length) return;
    look[part] = shape;
    look[paint] = finish;
  }
  return look;
}

export function trialLook(query: URLSearchParams) {
  const codes = query.getAll("look");
  return codes.length === 1 ? readLook(codes[0]) : undefined;
}

export function costumeSkin(base: Uint8Array, look: HeroLook) {
  const skin = new Uint8Array(base);
  for (const { part, locus, paint, tint } of layers) {
    skin[2 * locus] = pieceTier(look[part]) * COMMON + look[part];
    skin[2 * tint] = look[paint];
  }
  return skin;
}

export function wearHref(trialsUrl: string, look: HeroLook, hero: number) {
  if (!Number.isInteger(hero) || hero < 0 || hero >= CHAMPIONS.length) throw new RangeError("Unknown champion");
  const params = new URLSearchParams(trialsUrl.split("?")[1]);
  const query = new URLSearchParams();
  for (const key of ["day", "rival"]) if (params.has(key)) query.set(key, params.get(key)!);
  query.set("hero", String(hero));
  query.set("look", lookCode(look));
  return `#/trials?${query}`;
}
