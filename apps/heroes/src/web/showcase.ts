import { lookCode, readLook } from "./costume.ts";
import { FRAMES, type HeroLook } from "./render/foundry/appearance.ts";

export type Showcase = { frames: number[]; look: HeroLook };

const bit = (frame: number) => 1n << BigInt(frame);

export function showcaseHref(frames: Iterable<number>, look: HeroLook): string {
  let mask = 0n;
  for (const frame of frames) {
    if (!Number.isInteger(frame) || frame < 0 || frame >= FRAMES.length) throw new RangeError("Unknown form");
    mask |= bit(frame);
  }
  const code = lookCode(look);
  if (!readLook(code) || !(mask & bit(look.frame))) throw new RangeError("Choose a look from the form book");
  return `#/showcase?book=${mask.toString(16).padStart(12, "0")}&look=${code}`;
}

export function readShowcase(query: URLSearchParams): Showcase | undefined {
  const book = query.get("book"), code = query.get("look");
  if (query.size !== 2 || !book || !/^[0-9a-f]{12}$/.test(book)) return;
  const look = readLook(code);
  if (!look || lookCode(look) !== code) return;
  const mask = BigInt("0x" + book);
  if (!(mask & bit(look.frame))) return;
  return { frames: Array.from(FRAMES.keys()).filter(i => mask & bit(i)), look };
}
