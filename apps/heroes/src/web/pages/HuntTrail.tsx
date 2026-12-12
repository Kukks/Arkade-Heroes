import { useState, type ReactNode } from "react";
import { K, levelOf } from "../../engine/fight.ts";
import { ELEMENTS } from "../../engine/genome.ts";
import type { Hero } from "../../world/ledger.ts";
import { huntDepths, huntProgress } from "../mastery.ts";
import { useGame } from "../state.ts";
import { Icon, chime } from "../ui/GameHud.tsx";
import { useMastery } from "../ui/Mastery.tsx";
import { Rune } from "../ui/WildsControls.tsx";
import { huntGrowth } from "./hunt-growth.ts";
import "./HuntTrail.css";

export function HuntXp({ genome, xp, gain }: { genome: Uint8Array; xp: bigint; gain: bigint }) {
  const level = levelOf(xp);
  const after = xp + gain;
  const next = levelOf(after);
  const cap = next === K.LEVEL_CAP;
  const floor = next ** 2 * K.LEVEL_DIV;
  const target = (next + 1) ** 2 * K.LEVEL_DIV;
  const growth = huntGrowth(genome, xp, gain);
  const percent = (v: bigint) => cap ? "100%" : `${100 * Math.max(0, Number(v) - floor) / (target - floor)}%`;
  const readout = <small>{level < next ? <strong>Level up on entry · {level} → {next}</strong> : "After entry"}
    <span>{cap ? "Max level" : `${(target - Number(after)).toLocaleString("en-US")} XP to level ${next + 1}`}</span>
  </small>;
  return <section className="hunt-xp" aria-label="XP after entry">
    <div aria-hidden="true">
      <i style={{ width: percent(after) }} /><i style={{ width: percent(xp) }} />
    </div>
    {!growth ? readout : <details>
      <summary>{readout}<span className="sr-only">Preview stat gains</span></summary>
      <h3>Base stats · Level {level} → {growth.target}</h3>
      {growth.target > Math.max(level + 1, next) && <p>Level {growth.target} is the next one that changes your stats.</p>}
      <dl>{growth.gains.map(({ stat, label, from, to }) => <div key={stat}>
        <dt>{label}</dt><dd>{from} → <b>{to}</b></dd>
      </div>)}</dl>
    </details>}
  </section>;
}

export function HuntTrail({ hero, element, depth, level, choose, children }: {
  hero: Hero; element: number; depth: number; level: number; choose: (value: number) => void; children: ReactNode;
}) {
  const { world } = useGame();
  const { value: m, busy, error, retry } = useMastery(world, hero.serial, hero);
  const [presets, setPresets] = useState(false);
  const depths = m?.depths ?? huntDepths(!!world.manifest.gear);
  const zone = m?.zones[element];
  const name = ELEMENTS[element];
  const forecast = m && !m.older && !error ? huntProgress(m, element, depth, level) : null;
  const rank = forecast?.nextRank;
  return <div className="hunt-trail">
    <div className="hunt-trail-head">
      <span><Rune element={element} /> {presets ? "Presets" : `${name} marks`}
        <small>Depth {depth}</small>
      </span>
      <button className="hunt-switch" type="button" onClick={() => { chime("pick"); setPresets(!presets); }}>
        {presets ? "Show marks" : "Presets"} ⇄
      </button>
    </div>
    {presets ? children : <div className="hunt-path" role="group" aria-label={`${name} mastery depths`}>
      {depths.map((at, i) => {
        const earned = i < (zone?.points ?? 0);
        const state = earned ? "earned" : !forecast ? "unknown" : at <= depth ? "on win" : "unclaimed";
        return <button type="button" className="hunt-post" key={at} data-mark={state} aria-pressed={depth === at}
          aria-label={`Depth ${at}, mark ${state}`} onClick={() => { chime("pick"); choose(at); }}>
          <span><b>{at}</b>{earned ? <Icon name="star" /> : <i />}</span>
        </button>;
      })}
    </div>}
    <div className="hunt-forecast" role="status" aria-atomic="true">
      {forecast && m && zone ? <>
        <div>
          <strong key={forecast.zoneGain}>{forecast.zoneGain ? `+${forecast.zoneGain} mastery on win`
            : zone.next ? `Next mark at depth ${zone.next}` : `${name} complete`}</strong>
          <b>{m.score}{forecast.scoreOnWin > m.score && ` → ${forecast.scoreOnWin}`} / 100</b>
        </div>
        <div>
          <span>{forecast.trainingGain ? `+${forecast.trainingGain} training on entry`
            : forecast.zoneGain ? (presets ? "Deeper wins include lower marks" : "Win to claim the gold marks") : "No new zone marks here"}</span>
          <span>{forecast.rankOnWin !== m.rank ? `Reach ${forecast.rankOnWin}`
            : rank ? `${rank.at - forecast.scoreOnWin} to ${rank.name}` : forecast.rankOnWin}</span>
        </div>
      </> : <div>
        <span>{busy ? "Checking mastery…" : error ? "Mastery unavailable" : "Partial battle record"}</span>
        {!busy && <button type="button" onClick={retry}>{error ? "Try again" : "Check older fights"}</button>}
      </div>}
    </div>
  </div>;
}
