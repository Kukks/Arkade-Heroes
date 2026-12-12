import { lookCode, readLook } from "./costume.ts";
import type { HeroLook } from "./render/foundry/appearance.ts";

export const WARDROBE_LIMIT = 12;
export const WARDROBE_KEY = "heroes.wardrobe.v1";
type Store = Pick<Storage, "getItem" | "setItem">;

function decode(raw: string | null): HeroLook[] {
  if (!raw) return [];
  let codes: unknown;
  try { codes = JSON.parse(raw); } catch { return []; }
  if (!Array.isArray(codes)) return [];
  const looks = new Map<string, HeroLook>();
  for (const code of codes) {
    if (typeof code !== "string" || looks.has(code)) continue;
    const look = readLook(code);
    if (look && lookCode(look) === code) looks.set(code, look);
    if (looks.size === WARDROBE_LIMIT) break;
  }
  return [...looks.values()];
}

export function readWardrobe(store?: Store) {
  try {
    return { looks: decode((store ?? localStorage).getItem(WARDROBE_KEY)), available: true };
  } catch {
    return { looks: [], available: false };
  }
}

export function updateWardrobe(look: HeroLook, save: boolean, store?: Store) {
  const current = readWardrobe(store);
  const code = lookCode(look);
  const clean = readLook(code);
  const present = current.looks.some(item => lookCode(item) === code);
  if (!current.available || !clean || present === save) return { ...current, full: false };
  if (save && current.looks.length >= WARDROBE_LIMIT) return { ...current, full: true };
  const looks = save ? [clean, ...current.looks] : current.looks.filter(item => lookCode(item) !== code);
  try {
    (store ?? localStorage).setItem(WARDROBE_KEY, JSON.stringify(looks.map(lookCode)));
    return { looks, available: true, full: false };
  } catch {
    return { looks: current.looks, available: false, full: false };
  }
}
