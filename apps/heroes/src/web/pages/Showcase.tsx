import { useContext, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { wearHref } from "../costume.ts";
import { rosterForms } from "../forms.ts";
import { FRAMES, pieceTier } from "../render/foundry/appearance.ts";
import { readShowcase, type Showcase } from "../showcase.ts";
import { GameContext } from "../state.ts";
import { chime, Icon } from "../ui/GameHud.tsx";
import { tierName } from "../ui/HeroCard.tsx";
import { BookCover } from "./BookCover.tsx";
import { Wardrobe } from "./Wardrobe.tsx";
import { STARTERS, frameStyle, lookHref } from "./Gallery.tsx";
import "./Showcase.css";

const idle = () => () => {};

export default function SharedBook({ query }: { query: URLSearchParams }) {
  const book = readShowcase(query);
  if (!book) return <section role="alert">
    <h1>This book won’t open</h1>
    <p>Ask for a fresh link or build your own look in the gallery.</p>
    <a className="btn primary" href="#/gallery">Hero gallery</a>
  </section>;
  return <Collection {...book} />;
}

function Collection({ frames, look }: Showcase) {
  const game = useContext(GameContext);
  const snap = useSyncExternalStore(game?.subscribe ?? idle, () => game?.snapshot);
  const mine = snap?.loaded ? rosterForms(snap.heroes) : undefined;
  const [picked, pick] = useState(look.frame);
  const [filter, setFilter] = useState(0);
  const grid = useRef<HTMLDivElement>(null);
  const groups = [
    { label: "All", forms: frames },
    { label: "In both", forms: frames.filter(i => mine?.has(i)) },
    { label: "Missing", forms: frames.filter(i => !mine?.has(i)) },
  ];
  const tab = mine && groups[filter]!.forms.length ? filter : 0;
  const visible = groups[tab]!.forms;
  const frame = visible.includes(picked) ? picked : visible[0]!;
  const featured = frame === look.frame;
  const costume = featured ? look : STARTERS[frame]!;
  const choose = (index: number) => { chime("pick"); pick(index); };
  useLayoutEffect(() => {
    const list = grid.current;
    const stamp = list?.querySelector<HTMLButtonElement>('[aria-pressed="true"]');
    if (!list || !stamp) return;
    const reveal = () => {
      if (stamp.offsetTop < list.scrollTop) list.scrollTop = stamp.offsetTop;
      const bottom = stamp.offsetTop + stamp.offsetHeight;
      if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight;
    };
    reveal();
    const resize = new ResizeObserver(reveal);
    resize.observe(list);
    resize.observe(stamp);
    return () => resize.disconnect();
  }, [frame, tab, visible.length]);
  return <div className="showcase">
    <header className="page-head">
      <h1>Shared form book</h1>
      {mine ? <a href="#/collection">My form book ›</a> : <a href="#/gallery">Hero gallery ›</a>}
    </header>
    <div className="showcase-spread">
      <div>
        <BookCover frames={visible} look={costume} featured={featured} choose={choose} />
        <div className="btn-row">
          <a className="btn primary" href={wearHref("#/trials", costume, 1)}><Icon name="trials" />Wear in Trials</a>
          <a className="btn" href={lookHref(costume)}>Remix look</a>
          <Wardrobe look={costume} />
        </div>
        <p>Free costume. Your fighter keeps the same stats.</p>
      </div>
      <section className="showcase-index" aria-label="Shared forms">
        <h2><Icon name="book" />{frames.length}/{FRAMES.length} forms</h2>
        <div className="showcase-track" aria-hidden="true">{FRAMES.map((form, i) =>
          <i key={form.name} data-filled={frames.includes(i)} />)}</div>
        {mine && <div className="showcase-tabs" role="group" aria-label="Compare with my roster">
          {groups.map(({ label, forms }, i) => <button key={label} type="button" aria-pressed={tab === i} disabled={!forms.length}
            onClick={() => { setFilter(i); choose(forms.includes(frame) ? frame : forms[0]!); }}>{label} {forms.length}</button>)}
        </div>}
        <div className="showcase-stamps" role="group" aria-label="Choose a form" ref={grid}>
          {visible.map(i => <button key={i} type="button" aria-pressed={i === frame} onClick={() => choose(i)}
            aria-label={FRAMES[i]!.name + (i === look.frame ? ", cover" : "") + (mine?.has(i) ? ", in my roster" : "")}
            title={tierName(pieceTier(i)) + " body"}>
            <span className="gallery-piece-art" aria-hidden="true" style={frameStyle(i)} />
            {i === look.frame && <b><Icon name="crown" /></b>}
            {mine?.has(i) && <small aria-hidden="true">✓</small>}
            {FRAMES[i]!.name}
          </button>)}
        </div>
        {mine && <div className="showcase-match">
          <span role="status">{mine.has(frame) ? "In both books" : "Missing from your roster"}</span>
          <a className="btn" href={`#/collection?form=${frame + 1}`}>{mine.has(frame) ? "View in my book" : "Find this form"}</a>
        </div>}
        <p>Only the cover shows the collector’s custom look. The other forms use gallery colors. This snapshot doesn’t verify ownership.</p>
      </section>
    </div>
  </div>;
}
