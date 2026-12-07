import { Creature } from "../render/Creature.tsx";
import "./Incubation.css";

type EggPhase = "waiting" | "hatching" | "preview";

export function EggSprite({ phase = "preview" }: { phase?: EggPhase }) {
  return (
    <span className="egg-sprite" data-phase={phase} aria-hidden="true">
      <i className="egg-pedestal" />
      <i className="egg-shell" />
    </span>
  );
}

export function HatchPortrait({ genome, label, reveal = false }: { genome: Uint8Array; label: string; reveal?: boolean }) {
  return (
    <div className="hatch-portrait" data-reveal={reveal}>
      <Creature genome={genome} label={label} transparent />
      {reveal && <span className="opening-shell" aria-hidden="true"><i /><i /></span>}
    </div>
  );
}
