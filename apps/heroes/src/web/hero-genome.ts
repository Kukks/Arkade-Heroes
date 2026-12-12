import { Mode } from "@arkade/packet-state";
import type { Hero } from "../world/ledger.ts";

export const isEgg = (h: Hero) => h.state.mode === Mode.EGG;

export function genomeOf(h: Hero): Uint8Array | null {
  return isEgg(h) ? null : (h.sheet.genome as Uint8Array);
}
