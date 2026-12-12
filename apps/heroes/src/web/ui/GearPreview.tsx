import type { Hero } from "../../world/ledger.ts";
import { rivalFloor } from "../mastery.ts";
import { gearPreview } from "../pages/forge.ts";
import "./GearPreview.css";

export function GearPreview({ hero, kind }: { hero: Hero; kind: number }) {
  const view = gearPreview(hero.sheet.genome as Uint8Array, hero.state.xp as bigint, kind);
  const noGain = view.before === view.after;
  return (
    <div className="gear-preview" aria-live="polite">
      <dl>
        <div><dt>{view.stat}</dt><dd>{view.before} → <b>{view.after}</b></dd></div>
        <div><dt>Rating</dt><dd>{view.rating} → <b>{view.equipped}</b></dd></div>
      </dl>
      <p>{noGain ? <strong>The bonus rounds down to zero at this level.</strong> : view.tactic}{" "}
        {view.next && <span>+{view.next.bonus} {view.stat} at level {view.next.level}.</span>}
      </p>
      <p><a href={`#/hero/${hero.serial}?panel=record`}>Mastery</a> · Win a full duel against a new rival rated {rivalFloor(view.equipped)} or higher.</p>
    </div>
  );
}
