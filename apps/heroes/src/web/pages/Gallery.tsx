import { useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { GENOME_BYTES } from "../../engine/genome.ts";
import { Creature } from "../render/Creature.tsx";
import { TIERS } from "../ui/HeroCard.tsx";
import {
  BODY_PAINTS, CRESTS, CREST_FINISHES, FRAMES, MANTLE_PAINTS, MANTLES, PORTRAIT_COMBINATIONS,
  availablePieceCount, pieceTier, type HeroLook,
} from "../render/foundry/appearance.ts";
import crestAtlas from "../render/foundry/crests.png";
import frameAtlas from "../render/foundry/frames.png";
import mantleAtlas from "../render/foundry/mantles.png";
import "./Gallery.css";

const LAYERS = [
  { part: "frame", paint: "bodyPaint", label: "Body", parts: FRAMES, finishes: BODY_PAINTS, atlas: frameAtlas },
  { part: "mantle", paint: "mantlePaint", label: "Mantle", parts: MANTLES, finishes: MANTLE_PAINTS, atlas: mantleAtlas },
  { part: "crest", paint: "crestFinish", label: "Crest", parts: CRESTS, finishes: CREST_FINISHES, atlas: crestAtlas },
] as const;
const PREVIEW_GENOME = new Uint8Array(GENOME_BYTES);
const STARTERS = FRAMES.map((_, index): HeroLook => ({
  frame: index, mantle: index, crest: index, bodyPaint: 0, mantlePaint: 0, crestFinish: 0,
}));

const randomIndex = (size: number) => Math.floor(Math.random() * size);

function pieceStyle(layer: typeof LAYERS[number], index: number): CSSProperties {
  const rows = Math.ceil(layer.parts.length / 3);
  return {
    backgroundImage: `url("${layer.atlas}")`,
    backgroundSize: `300% ${rows * 100}%`,
    backgroundPosition: `${(index % 3) * 50}% ${Math.floor(index / 3) / (rows - 1) * 100}%`,
  };
}

export function Gallery() {
  const [look, setLook] = useState<HeroLook>(STARTERS[0]!);
  const [active, setActive] = useState<number>(0);
  const [tier, setTier] = useState(0);
  const preview = useRef<HTMLElement>(null);
  const pieces = useRef<HTMLDivElement>(null);
  const layer = LAYERS[active]!;
  const partIndex = look[layer.part];
  const partName = layer.parts[partIndex]!.name;
  const paintName = layer.finishes[look[layer.paint]]!.name;
  const appearance = FRAMES[look.frame]!;
  const available = availablePieceCount(tier);
  const tierStart = tier === 0 ? 0 : availablePieceCount(tier - 1);

  useLayoutEffect(() => {
    const list = pieces.current;
    const tile = list?.querySelector<HTMLButtonElement>('[aria-pressed="true"]');
    if (!list || !tile) return;
    if (tile.offsetLeft < list.scrollLeft) list.scrollLeft = tile.offsetLeft;
    const right = tile.offsetLeft + tile.offsetWidth;
    if (right > list.scrollLeft + list.clientWidth) list.scrollLeft = right - list.clientWidth;
    if (tile.offsetTop < list.scrollTop) list.scrollTop = tile.offsetTop;
    const bottom = tile.offsetTop + tile.offsetHeight;
    if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight;
  }, [active, partIndex, tier]);

  function shuffle() {
    const next = { ...look };
    for (const { part, paint, finishes } of LAYERS) {
      next[part] = randomIndex(available);
      next[paint] = randomIndex(finishes.length);
    }
    setLook(next);
  }

  function exploreStarter(index: number) {
    setLook(STARTERS[index]!);
    preview.current?.focus({ preventScroll: true });
    preview.current?.scrollIntoView({ block: "start" });
  }

  function previewTier(next: number) {
    if (next === tier) return;
    setTier(next);
    const first = next === 0 ? 0 : availablePieceCount(next - 1);
    setLook((current) => ({ ...current, frame: first, mantle: first, crest: first }));
  }

  return (
    <div className="hero-gallery">
      <header className="page-head gallery-head">
        <h1>Hero gallery</h1>
        <p>{PORTRAIT_COMBINATIONS.toLocaleString("en-US")} portrait combinations</p>
      </header>

      <section className="gallery-workbench" ref={preview} tabIndex={-1} aria-labelledby="gallery-preview-heading" data-gallery-tier={TIERS[tier]?.toLowerCase()}>
        <figure className="gallery-preview">
          <div className="gallery-stage">
            <Creature genome={PREVIEW_GENOME} look={look} label={appearance.name} transparent />
          </div>
          <figcaption className="gallery-caption">
            <strong>{appearance.name}</strong>
            <span>{appearance.role}</span>
            <span className="gallery-art-tier" data-piece-tier={TIERS[pieceTier(look.frame)]?.toLowerCase()}>{TIERS[pieceTier(look.frame)]} body</span>
          </figcaption>
        </figure>

        <div className="gallery-controls">
          <div className="gallery-explore-head">
            <h2 id="gallery-preview-heading">Explore looks</h2>
            <button type="button" className="btn primary" onClick={shuffle}>Shuffle look</button>
          </div>
          <div className="gallery-tiers" role="group" aria-label="Rarity preview">
            {TIERS.map((name, index) => (
              <button key={name} type="button" className="btn" aria-pressed={tier === index}
                data-piece-tier={name.toLowerCase()} onClick={() => previewTier(index)}>{name}</button>
            ))}
          </div>
          <p className="gallery-tier-note"><strong>{available} shapes per layer.</strong> Each part unlocks through its own gene.</p>
          <div className="gallery-layers" role="group" aria-label="Portrait layer">
            {LAYERS.map(({ label, part }, index) => (
              <button key={part} type="button" className="btn" aria-pressed={active === index} onClick={() => setActive(index)}>{label}</button>
            ))}
          </div>
          <fieldset className="gallery-options">
            <legend>Shape <span>{partName}</span></legend>
            <div className="gallery-pieces" ref={pieces} key={layer.part}>
              {layer.parts.slice(0, available).map(({ name }, index) => (
                <button key={name} type="button" className="gallery-piece" aria-pressed={look[layer.part] === index}
                  data-piece-tier={TIERS[pieceTier(index)]?.toLowerCase()}
                  onClick={() => setLook((current) => ({ ...current, [layer.part]: index }))}>
                  <span className="gallery-piece-art" aria-hidden="true" style={pieceStyle(layer, index)} />
                  <span>{name}</span>
                </button>
              ))}
            </div>
          </fieldset>
          <fieldset className="gallery-options">
            <legend>Finish <span>{paintName}</span></legend>
            <div className="gallery-paints">
              {layer.finishes.map(({ name, color }, index) => (
                <button key={name} type="button" className="gallery-paint" aria-label={name} title={name}
                  aria-pressed={look[layer.paint] === index} onClick={() => setLook((current) => ({ ...current, [layer.paint]: index }))}>
                  <span aria-hidden="true" style={{ backgroundColor: color }} />
                </button>
              ))}
            </div>
          </fieldset>
        </div>
      </section>

      <section className="gallery-roster" aria-labelledby="gallery-roster-heading">
        <h2 id="gallery-roster-heading">{TIERS[tier]} hero forms</h2>
        <div className="gallery-archetypes">
          {FRAMES.slice(tierStart, available).map(({ name, role }, index) => (
            <button key={name} type="button" className="gallery-archetype" data-piece-tier={TIERS[tier]?.toLowerCase()} onClick={() => exploreStarter(tierStart + index)}>
              <Creature genome={PREVIEW_GENOME} look={STARTERS[tierStart + index]!} transparent />
              <strong>{name}</strong>
              <span>{role}</span>
            </button>
          ))}
        </div>
      </section>
    </div>
  );
}
