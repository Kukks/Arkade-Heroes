import { useId, type CSSProperties, type ReactNode } from "react";
import { K, ringPct } from "../../engine/fight.ts";
import { ELEMENTS, Locus, elementOf, expressed, tierOf } from "../../engine/genome.ts";
import { Creature } from "../render/Creature.tsx";
import "./WildsControls.css";

export const ZONE_LIGHT = ["#f58968", "#80e6bc", "#d9b070", "#6db9f5", "#edd77a", "#a9e3ff", "#ffe4a8", "#c5a5ff"] as const;

const RUNES = [
  "M7 0h2v3h2v3h2v3h2v4h-2v2H3v-2H1V8h2V5h2v4h2ZM7 10v2H6v3h4v-3H9v-2Z",
  "M1 4h7V2h2V0h4v2h2v4h-2v2H0V6h12V5h2V3h-3v2H1ZM0 9h12v2h2v3h-2v2H8v-2H7v-2h3v2h2v-3H0Z",
  "M7 1h2v3h2v3h2v3h2v3h1v2H0v-2h1v-3h2V7h2V4h2ZM7 6v2H5v3h2v2h2v-2h2V8H9V6Z",
  "M7 0h2v3h2v3h2v3h2v4h-2v2h-2v1H5v-1H3v-2H1V9h2V6h2V3h2ZM4 9v4h4v-2H6V9Z",
  "M8 0h6l-4 6h5L3 16l3-7H1Z",
  "M7 0h2v3h2v2H9v2h2V5h2V3h2v3h-2v1h3v2h-3v1h2v3h-2v-2h-2V9H9v2h2v2H9v3H7v-3H5v-2h2V9H5v2H3v2H1v-3h2V9H0V7h3V6H1V3h2v2h2v2h2V5H5V3h2Z",
  "M7 0h2l1 5 4-3-3 4 5 1v2l-5 1 3 4-4-3-1 5H7l-1-5-4 3 3-4-5-1V7l5-1-3-4 4 3ZM7 6v1H6v2h1v1h2V9h1V7H9V6Z",
  "M6 0h4v2H7v2H5v5h2v2h5V9h2V6h2v5h-2v2h-2v2H5v-1H3v-2H1V5h2V3h3ZM11 1h2v2h2v2h-2v2h-2V5H9V3h2Z",
];

export function Rune({ element }: { element: number }) {
  return <svg viewBox="0 0 16 16" className="wilds-rune" aria-hidden="true"><path fill="currentColor" fillRule="evenodd" d={RUNES[element]} /></svg>;
}

export function WildsSite({ genome, element, depth, title, lore }: {
  genome: Uint8Array; element: number; depth: number; title: string; lore?: string | undefined;
}) {
  const first = K.DEPTH_LEVELS * depth - K.DEPTH_OFFSET;
  const min = Math.max(0, Math.min(first, K.LEVEL_CAP));
  const max = Math.max(0, Math.min(first + K.DEPTH_SPREAD - 1, K.LEVEL_CAP));
  return (
    <div className="scouting-field" style={{ "--wild-zone": ZONE_LIGHT[element] } as CSSProperties}>
      <div className="scouting-portrait"><Creature genome={genome} transparent /></div>
      <div key={element} className="scouting-zone">
        <p><Rune element={element} /> Depth {depth}</p>
        <h2>{title}</h2>
        <span>Creature level {min}{min !== max && `–${max}`}</span>
        {lore && <div>{lore}</div>}
      </div>
    </div>
  );
}

type Props = {
  genome: Uint8Array;
  element: number;
  depth: number;
  maxDepth: number;
  level: number;
  disabled?: boolean;
  onElement: (value: number) => void;
  onDepth: (value: number) => void;
  renderStops?: (presets: ReactNode) => ReactNode;
};

const modifier = new Intl.NumberFormat("en", { style: "percent", signDisplay: "exceptZero" });

export function WildsControls({ genome, element, depth, maxDepth, level, disabled, onElement, onDepth, renderStops }: Props) {
  const group = useId();
  const hero = { elem: elementOf(genome), elemTier: tierOf(expressed(genome, Locus.ELEMENT)) };
  const creature = { elem: element, elemTier: 0 };
  const heroDamage = ringPct(hero, creature);
  const creatureDamage = ringPct(creature, hero);
  const edge = heroDamage === creatureDamage ? "even" : heroDamage > creatureDamage ? "hero" : "creature";
  const near = Math.ceil(level / K.DEPTH_LEVELS);
  const steps = [
    { name: "Foothills", at: 0 },
    ...(near > 0 && near < maxDepth ? [{ name: "Your level", at: near }] : []),
    ...(near + 5 < maxDepth ? [{ name: "Beyond", at: near + 5 }] : []),
    { name: "Abyss", at: maxDepth },
  ];
  const stops = <div className="wilds-stops">
    {steps.map(({ name, at }) => <button key={at} type="button" aria-pressed={depth === at} onClick={() => onDepth(at)}>{name}<b>{at}</b></button>)}
  </div>;

  return (
    <div className="wilds-controls" style={{ "--wild-zone": ZONE_LIGHT[element] } as CSSProperties}>
      <fieldset className="wilds-zones" disabled={disabled}>
        <legend className="hud">Creature element</legend>
        <div className="wilds-zone-grid">
          {ELEMENTS.map((name, i) => (
            <label key={name} style={{ "--zone": ZONE_LIGHT[i] } as CSSProperties}>
              <input type="radio" name={group} value={i} checked={element === i} onChange={() => onElement(i)} />
              <span><Rune element={i} />{name}</span>
            </label>
          ))}
        </div>
      </fieldset>
      <div className="wilds-matchup" data-edge={edge} role="status">
        <p><strong style={{ color: ZONE_LIGHT[hero.elem] }}>{ELEMENTS[hero.elem]} hero</strong>
          {" vs. "}<strong style={{ color: ZONE_LIGHT[element] }}>{ELEMENTS[element]} creature</strong></p>
        {edge === "even" ? <span>Neutral element matchup</span> : (
          <dl>
            <div className="wilds-matchup-hero"><dt>Your damage</dt><dd>{modifier.format((heroDamage - K.PERCENT) / K.PERCENT)}</dd></div>
            <div className="wilds-matchup-creature"><dt>Their damage</dt><dd>{modifier.format((creatureDamage - K.PERCENT) / K.PERCENT)}</dd></div>
          </dl>
        )}
      </div>
      <fieldset className="wilds-depth" disabled={disabled}>
        <legend className={renderStops ? "sr-only" : "hud"}>Depth {!renderStops && <b aria-hidden="true">{depth} / {maxDepth}</b>}</legend>
        {renderStops ? renderStops(stops) : stops}
        <input type="range" min={0} max={maxDepth} value={depth} aria-label="Depth" aria-valuetext={`${depth} of ${maxDepth}`}
          aria-describedby={`${group}-depth`} onChange={(e) => onDepth(e.currentTarget.valueAsNumber)} />
        <p className={renderStops ? "sr-only" : "wilds-depth-note muted"} id={`${group}-depth`}>Go deeper to face stronger creatures.</p>
      </fieldset>
    </div>
  );
}
