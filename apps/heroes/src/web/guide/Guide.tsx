import { useLayoutEffect, useRef, useState } from "react";
import { chime, Icon } from "../ui/GameHud.tsx";
import { ShareButton } from "../ui/ShareButton.tsx";
import { chapters, guidePath, guideRoute } from "./journeys.ts";
import { Flow } from "./Flow.tsx";
import { JourneyGlyph, Pip, Stage } from "./Stage.tsx";
import { ScriptBook } from "./ScriptBook.tsx";
import { scripts } from "./sources.ts";
import "./Guide.css";

const builders: Record<string, string> = {
  start: "web/trials", summon: "world/actions", training: "world/actions", hunt: "world/wilds", forge: "world/forge",
  duel: "world/duel", death: "world/death-match", breed: "world/actions", items: "world/items",
  market: "world/actions", keep: "world/keep", inside: "world/tx",
};

function Key({ id }: { id: string }) {
  const file = builders[id]!;
  return <details className="guide-key">
    <summary>Reading the flow</summary>
    <p>These diagrams show the main game records and payments. They group related inputs and outputs and omit supporting data such as transaction anchors.</p>
    <dl>
      <dt>Input</dt><dd>A coin being spent. Its script sets the rules for spending it.</dd>
      <dt>Output</dt><dd>A new coin with its own value, assets and spending rules.</dd>
      <dt>Packet</dt><dd>Data attached to an Arkade transaction. A hero’s serial connects its sheet, state and roll records.</dd>
      <dt>Beacon</dt><dd>A public draw called drand. A script checks its signed result against the round chosen in advance.</dd>
      <dt>Module</dt><dd>A script that handles a game activity. Each session follows the version it entered.</dd>
    </dl>
    <a href={`https://github.com/Kukks/Arkade-Heroes/blob/main/apps/heroes/src/${file}.ts`} target="_blank" rel="noreferrer">Read {file}.ts on GitHub ↗</a>
  </details>;
}

interface Pocket { close(): void; navigate(href: string): void }

export default function Guide({ query, pocket }: { query: URLSearchParams; pocket?: Pocket }) {
  const { index, chapter, at, technical, script } = guideRoute(query);
  const [hero, setHero] = useState(1);
  const [paused, setPaused] = useState(false);
  const nav = useRef<HTMLDialogElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const dismiss = useRef<HTMLButtonElement>(null);
  const step = chapter.steps[at]!;
  const next = chapters[index + 1];
  const last = at === chapter.steps.length - 1;
  const chapterHref = (i: number) => guidePath(chapters[i]!.id, 0, technical);
  const pageHref = (i: number) => guidePath(chapter.id, i, technical);
  const current = guidePath(chapter.id, at, technical, script);
  const source = (target: string) => guidePath(chapter.id, at, technical, target);
  const book = !!script;

  useLayoutEffect(() => {
    nav.current?.close();
    if (!pocket) window.scrollTo(0, 0);
  }, [index, book]);
  useLayoutEffect(() => {
    if (!pocket && stage.current && stage.current.getBoundingClientRect().top < 0) window.scrollTo(0, 0);
  }, [at, technical]);
  useLayoutEffect(() => {
    if (document.activeElement === document.body) dismiss.current?.focus({ preventScroll: true });
  }, [index, at, technical, script]);

  const contents = <nav aria-label="Guide chapters" className="guide-index">
    {chapters.map((c, i) => <a href={chapterHref(i)} key={c.id}
      aria-current={index === i ? "page" : undefined} onClick={() => { chime("pick"); nav.current?.close(); }}>
      <span><JourneyGlyph id={c.id} /></span>{c.name}
    </a>)}
  </nav>;

  const banner = <div className="guide-banner">
    <h2>{chapter.title}</h2>
    <p>{chapter.teaser}</p>
  </div>;
  return <div className="field-guide" data-paused={paused}>
    <header className="guide-head">
      {pocket && <button ref={dismiss} className="btn sm guide-dismiss" type="button" onClick={pocket.close} aria-label="Back to game">
        <span aria-hidden="true">‹</span> Back to game
      </button>}
      <h1>{book ? "Script library" : "Field guide"}</h1>
      <div>
        <ShareButton href={current} title="Arkade Heroes · Field guide" copyOnly />
        <a className="btn sm" href={book ? pageHref(at) : source(step.scripts[0] ?? "hero")}>
          <Icon name="book" />{book ? "Back to story" : "Browse scripts"}
        </a>
      </div>
    </header>
    {book ? <>
      <p className="guide-sources">Arkade Script source from this game build. A live session may use an earlier module version.</p>
      <ScriptBook target={script} navigate={target => {
        if (pocket) pocket.navigate(source(target));
        else location.hash = source(target);
      }}
        context={{ chapterId: chapter.id, at, hero, paused, pause: () => setPaused(!paused) }} />
      <a className="guide-return" href={pageHref(at)}>‹ Back to {chapter.name} · {step.title}</a>
    </> : <>
      <div className="guide-layout">
        <aside className="guide-sidebar"><h2>Chapters</h2>{contents}</aside>
        <div className="guide-stage" ref={stage}>
          <div className="guide-tools">
            <button type="button" className="guide-select" onClick={() => nav.current?.showModal()}>
              <Icon name="book" /> Chapters ▾
            </button>
            <b>Chapter {String(index + 1).padStart(2, "0")}</b>
            <div className="guide-lens" role="group" aria-label="Guide view">
              <a href={guidePath(chapter.id, at)} aria-current={!technical ? "page" : undefined}>Story</a>
              <a href={guidePath(chapter.id, at, true)} aria-current={technical ? "page" : undefined}>Transactions</a>
            </div>
          </div>
          <section className="guide-leaf" key={chapter.id} aria-label={chapter.name}>
            {technical ? <Flow key={at} id={chapter.id} at={at} step={step} banner={banner}>
              {!!step.scripts.length && <nav aria-label="Read the source for this step">
                {step.scripts.map(target => <a key={target} href={source(target)}>
                  {scripts.find(s => s.id === target.split(".")[0])?.name}.{target.split(".")[1]} <span aria-hidden="true">↗</span>
                </a>)}
              </nav>}
            </Flow> : <>
              <div className="guide-scene" key={at}>
                {banner}
                <Stage id={chapter.id} step={step} hero={hero} choose={i => { setHero(i); chime("pick"); }} />
              </div>
              <div className="guide-words">
                <Pip />
                <div aria-live="polite" aria-atomic="true">
                  <h3>{step.title}</h3>
                  <p>{step.story}</p>
                </div>
              </div>
            </>}
            <nav className="guide-turn" aria-label="Journey steps">
              {at || index ? <a className="btn guide-back" aria-label="Previous step" href={at ? pageHref(at - 1)
                : guidePath(chapters[index - 1]!.id, chapters[index - 1]!.steps.length - 1, technical)} onClick={() => chime("pick")}>‹</a>
                : <button className="btn guide-back" disabled aria-label="Previous step">‹</button>}
              <div>{chapter.steps.map((s, i) => <a key={i} href={pageHref(i)} aria-current={at === i ? "step" : undefined}
                title={s.title} aria-label={`Step ${i + 1} · ${s.title}`} data-past={at > i} onClick={() => chime("pick")}>
                <span>{i + 1}</span>
              </a>)}</div>
              {pocket && last && !next ? <button className="btn primary" type="button" onClick={pocket.close}>Done</button>
                : <a href={!last ? pageHref(at + 1) : next ? chapterHref(index + 1) : `#/trials?hero=${hero}`}
                className="btn primary" onClick={() => chime(last ? "win" : "pick")}>
                {!last ? "Next" : next ? next.name : "Play Trials"} <Icon name="arrow" />
              </a>}
            </nav>
          </section>
          <p className="guide-note" data-risk={chapter.id === "death"}><Icon name="star" />{chapter.caution}</p>
          {technical && <Key id={chapter.id} />}
          <div className="guide-actions">
            <button type="button" aria-pressed={paused} className="guide-pause" onClick={() => setPaused(!paused)}>
              {paused ? "▶ Resume animation" : "Ⅱ Pause animation"}
            </button>
            {!pocket && <a href={`#/trials?hero=${hero}`}>Play free trials ›</a>}
          </div>
        </div>
      </div>
      <dialog ref={nav} className="guide-drawer" aria-label="Choose a chapter">
        <header><h2>Chapters</h2><button className="btn sm" type="button" onClick={() => nav.current?.close()}>Close</button></header>
        {contents}
      </dialog>
    </>}
  </div>;
}
