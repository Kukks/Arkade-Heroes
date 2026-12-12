import { GENOME_BYTES } from "../../engine/genome.ts";
import { Creature } from "../render/Creature.tsx";
import { FRAMES, pieceTier, type HeroLook } from "../render/foundry/appearance.ts";
import { Icon, Sparks } from "../ui/GameHud.tsx";
import { tierName } from "../ui/HeroCard.tsx";
import "./BookCover.css";

const preview = new Uint8Array(GENOME_BYTES);

export function BookCover({ frames, look, featured, choose }: {
  frames: number[]; look: HeroLook; featured: boolean; choose: (frame: number) => void;
}) {
  const i = frames.indexOf(look.frame);
  const step = (delta: number) => choose(frames[(i + delta + frames.length) % frames.length]!);
  const form = FRAMES[look.frame]!;
  return <section className="book-cover" aria-label="Form preview">
    <Sparks />
    <div className="cover-ribbon"><Icon name={featured ? "crown" : "book"} />{featured ? "Cover look" : "Body preview"}</div>
    <div className="cover-hero" key={look.frame}>
      <Creature genome={preview} look={look} label={form.name} transparent />
    </div>
    {frames.length > 1 && <>
      <button type="button" aria-label="Previous cover" onClick={() => step(-1)}>‹</button>
      <button type="button" aria-label="Next cover" onClick={() => step(1)}>›</button>
    </>}
    <div className="cover-name" aria-live="polite" aria-atomic="true">
      <h2>{form.name}</h2>
      <span>№ {String(look.frame + 1).padStart(2, "0")} · {tierName(pieceTier(look.frame))} body</span>
    </div>
  </section>;
}
