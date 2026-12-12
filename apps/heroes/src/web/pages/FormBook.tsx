import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { ELEMENTS, GENOME_BYTES, elementOf } from "../../engine/genome.ts";
import type { Hero } from "../../world/ledger.ts";
import { formIndex, hiddenParents, rosterForms } from "../forms.ts";
import { nextAction } from "../modules.ts";
import { Creature } from "../render/Creature.tsx";
import { FRAMES, availablePieceCount, lookForGenome, pieceTier } from "../render/foundry/appearance.ts";
import { useGame, useNow, useSnapshot } from "../state.ts";
import { showcaseHref } from "../showcase.ts";
import { Icon, Sparks, chime } from "../ui/GameHud.tsx";
import { serialLabel, tierName } from "../ui/HeroCard.tsx";
import { ShareButton } from "../ui/ShareButton.tsx";
import { BookCover } from "./BookCover.tsx";
import { STARTERS, frameStyle, lookHref } from "./Gallery.tsx";
import { PairFinder } from "./PairFinder.tsx";
import "./FormBook.css";

const PREVIEW = new Uint8Array(GENOME_BYTES);
const common = availablePieceCount(0);
const chapters = [
  { title: "Common", start: 0, end: common },
  { title: "Uncommon +", start: common, end: FRAMES.length },
];
const folio = (frame: number) => String(frame + 1).padStart(2, "0");

function ShareBook({ forms, owned, selected, close }: {
  forms: Map<number, Hero[]>; owned: number[]; selected: Hero | undefined; close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => { dialog.current?.showModal(); }, []);
  const [picked, pick] = useState<number>();
  const initial = selected && lookForGenome(selected.sheet.genome as Uint8Array);
  const frame = picked !== undefined && forms.has(picked) ? picked : initial?.frame ?? owned[0]!;
  const look = initial?.frame === frame ? initial : lookForGenome(forms.get(frame)![0]!.sheet.genome as Uint8Array);
  const href = showcaseHref(owned, look);
  return <dialog ref={dialog} className="book-share" aria-labelledby="share-book-title" onClose={close}>
    <header>
      <h2 id="share-book-title">Share form book</h2>
      <button className="btn sm" type="button" onClick={() => dialog.current?.close()}>Close</button>
    </header>
    <BookCover frames={owned} look={look} featured choose={i => { chime("pick"); pick(i); }} />
    <strong>{owned.length}/{FRAMES.length} forms · {owned.length > 1 ? "Choose a cover" : "Your cover"}</strong>
    <p>The link shows your collected body types and this look. Wallet details, hero numbers and hidden genes stay private.</p>
    <div className="btn-row">
      <ShareButton href={href} title="My form book · Arkade Heroes" label="Share snapshot" className="btn primary"
        text={`${FRAMES[frame]!.name} is on my cover. Which forms do we have in common?`} />
      <a className="btn ghost" href={href}>Preview link</a>
    </div>
  </dialog>;
}

export function FormBook({ query }: { query: URLSearchParams }) {
  const snap = useSnapshot(useGame());
  if (!snap.loaded) return <p role="status">Reading your roster…</p>;
  return <Album heroes={snap.heroes} heroId={query.get("hero")} target={formIndex(query)} />;
}

function Album({ heroes, heroId, target }: { heroes: readonly Hero[]; heroId: string | null; target: number | undefined }) {
  const game = useGame();
  const now = useNow();
  const forms = useMemo(() => rosterForms(heroes), [heroes]);
  const parents = hiddenParents(heroes, h => nextAction(game.world, h, now).tone === "ok");
  const owned = Array.from(forms.keys()).sort((a, b) => a - b);
  const [frame, setFrame] = useState(() =>
    owned.find(i => forms.get(i)!.some(h => String(h.serial) === heroId)) ?? target ?? forms.keys().next().value ?? 0);
  const [serial, setSerial] = useState(heroId);
  const [finding, setFinding] = useState(false);
  const [sharing, setSharing] = useState(false);
  const chapter = chapters[frame < common ? 0 : 1]!;
  const matches = forms.get(frame) ?? [];
  const hero = matches.find(h => String(h.serial) === serial) ?? matches[0];
  const parent = parents.get(frame);
  const genome = hero?.sheet.genome as Uint8Array | undefined;
  const look = useMemo(() => genome ? lookForGenome(genome) : STARTERS[frame]!, [genome, frame]);
  const form = FRAMES[frame]!;
  const tier = tierName(pieceTier(frame));
  const next = owned.find(i => i > frame) ?? owned[0];
  const choose = (index: number) => {
    chime("pick");
    setFrame(index);
    setSerial(null);
  };

  return <div className="form-book">
    <header className="page-head book-head">
      <a href="#/">‹ Roster</a>
      <h1>Form book</h1>
      {owned.length ? <button className="btn sm open-book-share" type="button" aria-haspopup="dialog"
        onClick={() => { chime("pick"); setSharing(true); }}><Icon name="book" />Share book</button>
        : <a href="#/gallery">Hero gallery ›</a>}
    </header>
    <div className="book-spread">
      <section className="book-entry" aria-label="Selected form">
        <div className="book-scene" data-rare={frame >= common}>
          <Sparks />
          <div className="book-portrait" key={hero ? String(hero.serial) : form.name}>
            <Creature genome={genome ?? PREVIEW} look={look} transparent />
          </div>
          <span className="book-number">№ {folio(frame)}</span>
          <span className={`book-grade tag-${tier.toLowerCase()}`}>{tier} body</span>
          <div className="book-caption" aria-live="polite" aria-atomic="true">
            <h2>{form.name}</h2>
            <p>{form.role} · {hero && genome
              ? `${serialLabel(hero.serial)} · ${ELEMENTS[elementOf(genome)]}`
              : "Missing from roster"}</p>
          </div>
        </div>
        {matches.length > 1 && <div className="book-matches" role="group" aria-label={`Your ${form.name} heroes`}>
          {matches.map(h => <button key={String(h.serial)} type="button" className="btn"
            aria-pressed={hero === h} onClick={() => { chime("pick"); setSerial(String(h.serial)); }}>
            <Creature genome={h.sheet.genome as Uint8Array} size={36} transparent />{serialLabel(h.serial)}
          </button>)}
        </div>}
        <p className="book-lore">{hero ? form.description : parent
          ? <><strong>◆ {serialLabel(parent.serial)}</strong> carries this hidden gene. Its offspring could take this form.</>
          : frame < common
          ? "A summoned egg can hatch with this body. Each draw is random."
          : `Breed for a chance at this form. Minimum body gene rarity is ${tier.toLowerCase()}.`}</p>
        <div className="btn-row">
          {hero ? <>
            <a className="btn primary" href={`#/hero/${hero.serial}`}>View {serialLabel(hero.serial)}</a>
            <a className="btn" href={`#/compare/${hero.serial}`}>Compare</a>
          </> : parent
            ? <a className="btn primary" href={`#/breed?hero=${parent.serial}&form=${frame + 1}`}>Preview pair with {serialLabel(parent.serial)}</a>
            : frame < common
            ? <a className="btn primary" href="#/summon">Visit hatchery</a>
            : <a className="btn primary" href={`#/breed?form=${frame + 1}`}>Explore breeding</a>}
          {!hero && !parent && frame < common && <a className="btn" href={`#/breed?form=${frame + 1}`}>Explore breeding</a>}
          <a className="btn ghost" href={lookHref(look)}>Remix look</a>
        </div>
      </section>
      <section className="book-index" aria-label="Forms in your roster">
        <div className="book-total">
          <h2 aria-label={`${forms.size}/${FRAMES.length} in roster`}><Icon name="book" /> {forms.size}/{FRAMES.length}<span> in roster</span></h2>
          {next !== undefined && next !== frame && <button className="btn ghost" type="button" onClick={() => choose(next)}>Next owned ›</button>}
          {forms.size > 0 && forms.size < FRAMES.length && (game.lane || game.busyLane) &&
            <button type="button" aria-haspopup="dialog" className="btn book-find" onClick={() => { chime("pick"); setFinding(true); }}>
              Find a pair
            </button>}
        </div>
        <div className="book-tabs" role="group" aria-label="Body rarity">
          {chapters.map(c => {
            const filled = owned.filter(i => i >= c.start && i < c.end);
            return <button key={c.start} type="button" aria-pressed={chapter === c}
              onClick={() => { if (chapter !== c) choose(filled[0] ?? c.start); }}>
              {c.title} <small>{filled.length}/{c.end - c.start}</small>
            </button>;
          })}
        </div>
        <div className="book-grid" key={chapter.start}>
          {FRAMES.slice(chapter.start, chapter.end).map(({ name }, offset) => {
            const i = chapter.start + offset;
            const inRoster = forms.has(i);
            const carried = !inRoster && parents.has(i);
            return <button key={name} type="button" title={name} aria-pressed={i === frame} data-owned={inRoster}
              aria-label={`${folio(i)} ${name}, ${tierName(pieceTier(i))} body, ${inRoster ? "in roster" : carried ? "missing, hidden gene" : "missing"}`}
              onClick={() => { if (i !== frame) choose(i); }}>
              <span className="gallery-piece-art" aria-hidden="true" style={frameStyle(i)} />
              <small aria-hidden="true">{inRoster ? "✓" : folio(i)}</small>
              {carried && <b aria-hidden="true">◆</b>}
            </button>;
          })}
        </div>
        <p>Each body in your roster fills one spot. Tap a shadow to see the full form.
          {Array.from(parents.keys()).some(i => !forms.has(i)) && <> <strong>◆</strong> A ready parent carries this hidden gene.</>}</p>
        {owned.length > 0 && <a className="book-gallery" href="#/gallery">Hero gallery ›</a>}
      </section>
    </div>
    {finding && <PairFinder heroes={heroes} owned={new Set(owned)} frame={frame} now={now} dismiss={() => setFinding(false)} />}
    {sharing && owned.length > 0 && <ShareBook forms={forms} owned={owned} selected={hero} close={() => setSharing(false)} />}
  </div>;
}
