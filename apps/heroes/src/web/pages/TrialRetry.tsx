import { useLayoutEffect, useRef, useState } from "react";
import type { FightReplay, Corner } from "../fight-replay.ts";
import { relicChanges } from "../scout.ts";
import { choice, heroOf, itemOf, RELICS, retryAdvice } from "../trials.ts";
import { chime } from "../ui/GameHud.tsx";
import { GearGlyph } from "../ui/GearGlyph.tsx";

type Props = {
  bout: FightReplay; builds: readonly Corner[]; pick: number; cooling: number; losses: readonly number[];
  change: (item?: number) => void;
};

export function TrialRetry({ bout, builds, pick, cooling, losses, change }: Props) {
  const { headline, detail, items, finalArt } = retryAdvice(bout, pick, cooling, losses);
  const [at, preview] = useState(0);
  const item = items[at];
  const result = useRef<HTMLDivElement>(null);
  const [me, foe] = bout.corners;
  const changes = item === undefined ? [] :
    relicChanges(me.block, builds[choice(heroOf(pick), item)]!.block, foe.block, finalArt);
  useLayoutEffect(() => {
    const panel = result.current;
    if (panel && panel.getBoundingClientRect().bottom > innerHeight) panel.scrollIntoView({ block: "nearest" });
  }, [item]);
  function turn(direction: number) {
    chime("pick");
    preview(i => (i + direction + items.length) % items.length);
  }
  return <div className="trial-reward trial-retry" ref={result}>
    <div role="status" className="retry-result">
      <strong>{headline}</strong>
      <p>{detail}</p>
    </div>
    {item === undefined ? <p>Switch heroes to try a different pair of arts.</p> :
      <div className="retry-preview" role="group" aria-label="Preview relic swaps">
        <div className="retry-relics">
          {items.length > 1 && <button type="button" aria-label="Previous relic" onClick={() => turn(-1)}>‹</button>}
          <div aria-live="polite" aria-atomic="true">
            <GearGlyph kind={itemOf(pick) + 1} />{me.title}
            <span>→</span>
            <GearGlyph key={item} kind={item + 1} /><b>{RELICS[item]!.name}</b>
          </div>
          {items.length > 1 && <button type="button" aria-label="Next relic" onClick={() => turn(1)}>›</button>}
        </div>
        <div className="retry-changes" key={item} aria-live="polite">
          {changes.map(({ label, from, to, better }) => <div key={label}>
            <span>{label}</span>
            <span>{from} → <b data-better={better}>{to}</b></span>
          </div>)}
        </div>
        <small>Normal hits shown · Battle rolls stay fixed</small>
      </div>}
    <div className="trial-retry-actions">
      {item !== undefined && <button type="button" className="btn primary" onClick={() => { chime("pick"); change(item); }}>
        Equip {RELICS[item]!.name}
      </button>}
      <button type="button" className={item === undefined ? "btn primary" : "btn"} onClick={() => change()}>Change loadout</button>
    </div>
  </div>;
}
