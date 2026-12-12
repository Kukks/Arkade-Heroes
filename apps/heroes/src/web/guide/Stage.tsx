import { CHAMPIONS, trialSkin } from "../trials.ts";
import { Creature } from "../render/Creature.tsx";
import { Icon, Sparks } from "../ui/GameHud.tsx";
import { GearGlyph } from "../ui/GearGlyph.tsx";
import { EggSprite } from "../ui/Incubation.tsx";
import type { Step } from "./types.ts";

/** Pip keeps the field guide and peeks over the top of the book. */
export function Pip() {
  return <svg className="guide-pip" viewBox="0 0 42 39" shapeRendering="crispEdges" aria-hidden="true">
    <path fill="#09132b" d="M6 2h3v2h5v2h4V4h6v2h4V4h5V2h3v10h2v12h-2v8h-4v3H10v-3H6v-8H4V12h2z" />
    <path fill="#1e6a84" d="M8 6h3v2h20V6h3v8h2v9h-3v7H9v-7H6v-9h2z" />
    <path fill="#44dbc5" d="M8 6h3v2h6v2h3v3h-4v-2H8zm26 0h-3v2h-6v2h-3v3h4v-2h8z" />
    <path fill="#f3a342" d="M18 5h2V1h2v4h2v3h-6zM8 13h9v2h3v8h-3v3h-7v-2H7v-9h1zm26 0h-9v2h-3v8h3v3h7v-2h3v-9h-1z" />
    <path fill="#fff1ba" d="M9 14h7v2h3v6h-3v2h-6v-2H8v-6h1zm24 0h-7v2h-3v6h3v2h6v-2h2v-6h-1z" />
    <g className="pip-eyes"><path fill="#16213f" d="M12 16h5v6h-5zm13 0h5v6h-5z"/><path fill="white" d="M12 16h2v2h-2zm13 0h2v2h-2z"/></g>
    <path fill="#ffce55" d="M19 21h4v3h-1v2h-2v-2h-1z" />
    <path fill="#301e37" d="M3 24h10v1h6v2h4v-2h6v-1h10v11H29v2h-6v2h-4v-2h-6v-2H3z" />
    <path fill="#cb4b34" d="M4 26h8v1h6v2h6v-2h6v-1h8v8h-9v1h-6v2h-4v-2h-6v-1H4z" />
    <path fill="#ffdc74" d="M4 25h9v1h5v1h2v2h-3v-1h-5v-1H4zm34 0h-9v1h-5v1h-2v2h3v-1h5v-1h8zm-18 4h2v7h-2z" />
    <path fill="#40c9bc" d="M1 27h5v2h2v3H3v-2H1zm40 0h-5v2h-2v3h5v-2h2z" />
  </svg>;
}

export function JourneyGlyph({ id }: { id: string }) {
  if (id === "summon" || id === "breed") return <i className="guide-egg" />;
  const gear: Record<string, number> = { hunt: 0, forge: 3, duel: 1, items: 4, keep: 2 };
  if (gear[id] !== undefined) return <GearGlyph kind={gear[id]} />;
  if (id === "start") return <Pip />;
  if (id === "death") return <Creature genome={CHAMPIONS[2]!.genome} transparent />;
  return <Icon name={id === "training" ? "star" : id === "market" ? "wallet" : "book"} />;
}

const kind = {
  record: "Record check", local: "Browser only", alternative: "Alternative path",
  calculation: "Calculation", signature: "Signed message", batch: "Renewal batch",
};

function Tokens({ labels, title }: { labels: string[]; title: string }) {
  return <div className="guide-tokens"><h4>{title}</h4>
    {labels.map((s, i) => <span key={i}>{s}</span>)}
  </div>;
}

export function Transfer({ step }: { step: Step }) {
  const tx = !step.kind || step.kind === "batch" || step.kind === "alternative";
  return <div className="guide-transfer">
    <div className="guide-op">{step.kind ? kind[step.kind] : "Arkade transaction"}</div>
    <div className="guide-flow">
      <Tokens title={tx ? "Inputs" : "From"} labels={step.inputs} />
      <div className="guide-relay" aria-hidden="true">
        <i /><span><Icon name={tx ? "roster" : step.kind === "local" ? "play" : "book"} /></span><i />
      </div>
      <Tokens title={tx ? "Outputs" : "Result"} labels={step.outputs} />
    </div>
  </div>;
}

export function Explanation({ step }: { step: Step }) {
  return <>
    <p><b>Approval</b> {step.auth}</p>
    <p><b>Execution</b> {step.detail}</p>
  </>;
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
