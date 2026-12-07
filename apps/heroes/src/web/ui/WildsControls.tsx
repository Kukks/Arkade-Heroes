import { useId, type CSSProperties } from "react";
import { K, ringPct } from "../../engine/fight.ts";
import { ELEMENTS, Locus, elementOf, expressed, tierOf } from "../../engine/genome.ts";
import "./WildsControls.css";

export const ZONE_LIGHT = ["#f58968", "#80e6bc", "#d9b070", "#6db9f5", "#edd77a", "#a9e3ff", "#ffe4a8", "#c5a5ff"] as const;

type Props = {
  genome: Uint8Array;
  element: number;
  depth: number;
  maxDepth: number;
  disabled?: boolean;
  onElement: (value: number) => void;
  onDepth: (value: number) => void;
};

const modifier = new Intl.NumberFormat("en", { style: "percent", signDisplay: "exceptZero" });

export function WildsControls({ genome, element, depth, maxDepth, disabled, onElement, onDepth }: Props) {
  const group = useId();
  const hero = { elem: elementOf(genome), elemTier: tierOf(expressed(genome, Locus.ELEMENT)) };
  const creature = { elem: element, elemTier: 0 };
  const heroDamage = ringPct(hero, creature);
  const creatureDamage = ringPct(creature, hero);
  const edge = heroDamage === creatureDamage ? "even" : heroDamage > creatureDamage ? "hero" : "creature";

  return (
    <div className="wilds-controls">
      <fieldset className="wilds-zones" disabled={disabled}>
        <legend className="hud">Creature element</legend>
        <div className="wilds-zone-grid">
          {ELEMENTS.map((name, i) => (
            <label key={name} style={{ "--zone": ZONE_LIGHT[i] } as CSSProperties}>
              <input type="radio" name={group} value={i} checked={element === i} onChange={() => onElement(i)} />
              <span>{name}</span>
            </label>
          ))}
        </div>
      </fieldset>
      <div className="wilds-matchup" data-edge={edge} role="status">
        <p><strong style={{ color: ZONE_LIGHT[hero.elem] }}>{ELEMENTS[hero.elem]} hero</strong>
          {" vs. "}<strong style={{ color: ZONE_LIGHT[element] }}>{ELEMENTS[element]} creature</strong></p>
        {edge === "even" ? <span>Neutral element matchup</span> : (
          <dl>
            <div className="wilds-matchup-hero"><dt>Your attack damage</dt><dd>{modifier.format((heroDamage - K.PERCENT) / K.PERCENT)}</dd></div>
            <div className="wilds-matchup-creature"><dt>Creature attack damage</dt><dd>{modifier.format((creatureDamage - K.PERCENT) / K.PERCENT)}</dd></div>
          </dl>
        )}
      </div>
      <label className="wilds-depth">
        <span className="hud">Depth <b aria-hidden="true">{depth} / {maxDepth}</b></span>
        <input type="range" min={0} max={maxDepth} value={depth} aria-valuetext={`${depth} of ${maxDepth}`} disabled={disabled}
          aria-describedby={`${group}-depth`} style={{ accentColor: ZONE_LIGHT[element] }} onChange={(e) => onDepth(e.currentTarget.valueAsNumber)} />
      </label>
      <p className="wilds-depth-note muted" id={`${group}-depth`}>Higher depth raises the creature’s level.</p>
    </div>
  );
}
