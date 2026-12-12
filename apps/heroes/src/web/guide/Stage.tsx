import { CHAMPIONS, trialSkin } from "../trials.ts";
import { Creature } from "../render/Creature.tsx";
import { Icon, Sparks } from "../ui/GameHud.tsx";
import { GearGlyph } from "../ui/GearGlyph.tsx";
import { EggSprite } from "../ui/Incubation.tsx";
import { Pip } from "../ui/Pip.tsx";
import type { Step } from "./types.ts";

export { Pip };

export function JourneyGlyph({ id }: { id: string }) {
  if (id === "summon" || id === "breed") return <i className="guide-egg" />;
  const gear: Record<string, number> = { hunt: 0, forge: 3, duel: 1, items: 4, keep: 2 };
  if (gear[id] !== undefined) return <GearGlyph kind={gear[id]} />;
  if (id === "start") return <Pip />;
  if (id === "death") return <Creature genome={CHAMPIONS[2]!.genome} transparent />;
  return <Icon name={id === "training" ? "star" : id === "market" ? "wallet" : "book"} />;
}

export function Stage({ id, step, hero, choose }: { id: string; step: Step; hero: number; choose?: (i: number) => void }) {
  const tour = id === "start" && step.scene === "map" && choose;
  const scene = step.scene;
  const duel = scene === "duo" || scene === "fight" || scene === "fallen";
  const artwork = id === "hunt" || id === "breed" ? "wilds" : id === "forge" || id === "items" ? "forge"
    : id === "death" || id === "duel" || scene === "fight" ? "arena" : scene === "map" ? "map" : "realm";
  const champion = CHAMPIONS[hero]!;
  const rival = CHAMPIONS[(hero + 1) % CHAMPIONS.length]!;
  return <div className="guide-theatre" data-land={artwork} data-scene={scene}>
    <Sparks />
    {tour ? <div className="guide-party" role="group" aria-label="Choose a guide companion">
      {CHAMPIONS.map((c, i) => <button key={i} type="button" aria-pressed={i === hero} onClick={() => tour(i)}>
        <Creature genome={c.genome} transparent /><b>{c.name}</b>
      </button>)}
    </div> : <div className="guide-cast" aria-hidden="true">
      {scene === "egg" ? <EggSprite phase="hatching" /> : <>
        <div className="guide-actor">
          <Creature genome={scene === "reward" && id === "start" ? trialSkin("0123456789ab", hero) : champion.genome} transparent />
          {scene === "shield" && <span className="guide-bubble" />}
        </div>
        {duel && <div className="guide-actor guide-other"><Creature genome={rival.genome} transparent /></div>}
        {scene === "fight" && <span className="guide-impact"><Icon name="star" /></span>}
        {scene === "duo" && <span className="guide-pair">{id === "breed" ? "♥" : "✦"}</span>}
        {scene === "beacon" && <span className="guide-beacon"><Icon name="star" /></span>}
        {scene === "trade" && <span className="guide-purse"><Icon name="wallet" /></span>}
        {(scene === "reward" || scene === "gear" || scene === "shield") &&
          <GearGlyph kind={scene === "shield" ? 2 : scene === "reward" ? 0 : id === "forge" ? 3 : 4} />}
      </>}
    </div>}
    {!tour && <span className="guide-name">{scene === "egg" ? "Mystery egg" : champion.name}</span>}
  </div>;
}
