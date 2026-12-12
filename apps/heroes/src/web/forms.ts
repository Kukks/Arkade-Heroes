import { Locus, expressed, hidden } from "../engine/genome.ts";
import type { Hero } from "../world/ledger.ts";
import { isEgg } from "./hero-genome.ts";
import { FRAMES, frameForAllele } from "./render/foundry/appearance.ts";

export function formIndex(query: URLSearchParams) {
  const ids = query.getAll("form");
  if (ids.length !== 1 || !/^[1-9]\d?$/.test(ids[0]!)) return;
  const index = Number(ids[0]) - 1;
  return index < FRAMES.length ? index : undefined;
}

// A page is filled while at least one hatched hero has this visible body.
// Generation, paint and the overall rarity of the hero do not change its form.
export function rosterForms(heroes: readonly Hero[]) {
  const forms = new Map<number, Hero[]>();
  for (const hero of heroes) {
    if (isEgg(hero)) continue;
    const frame = frameForAllele(expressed(hero.sheet.genome as Uint8Array, Locus.BODY));
    const matches = forms.get(frame);
    if (matches) matches.push(hero);
    else forms.set(frame, [hero]);
  }
  return forms;
}

// Hidden alleles can be passed on, but never count as a collected body.
export function hiddenParents(heroes: readonly Hero[], ready: (hero: Hero) => boolean) {
  const parents = new Map<number, Hero>();
  for (const hero of heroes) {
    if (isEgg(hero) || (hero.state.breedsLeft as bigint) < 1n) continue;
    const frame = frameForAllele(hidden(hero.sheet.genome as Uint8Array, Locus.BODY));
    if (!parents.has(frame) && ready(hero)) parents.set(frame, hero);
  }
  return parents;
}
