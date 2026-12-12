import { useLayoutEffect, useRef, useState } from "react";
import { chime, Icon } from "../ui/GameHud.tsx";
import { ShareButton } from "../ui/ShareButton.tsx";
import { guidePath } from "./journeys.ts";
import type { scenesFor } from "./scenes.ts";
import { Explanation, JourneyGlyph, Pip, Stage, Transfer } from "./Stage.tsx";
import "./ScriptScenes.css";

export type SceneContext = { chapterId: string; at: number; hero: number; paused: boolean; pause: () => void };
type Props = {
  script: string; fallback: boolean; context: SceneContext; matches: ReturnType<typeof scenesFor>;
  navigate: (target: string) => void; dismiss: () => void;
};

export function ScriptScenes({ script, fallback, context, matches, navigate, dismiss }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const picker = useRef<HTMLButtonElement>(null);
  const [index, select] = useState(matches.index);
  const [technical, setTechnical] = useState(false);
  const [listing, list] = useState(false);
  const { scenes } = matches;
  const { chapter, step, at, targets } = scenes[index]!;
  const label = (ref: string) => `${script}.${ref.split(".")[1]}`;
  const href = guidePath(chapter.id, at, technical);
  useLayoutEffect(() => { dialog.current?.showModal(); }, []);
  useLayoutEffect(() => {
    dialog.current?.scrollTo(0, 0);
    if (listing) dialog.current?.querySelector<HTMLButtonElement>("[aria-current]")?.focus();
  }, [listing, index, technical]);

  function turn(i: number) {
    chime("pick");
    select(i);
    if (listing) {
      list(false);
      picker.current?.focus({ preventScroll: true });
    }
  }
  return <dialog className="script-scenes" ref={dialog} aria-label="Script scenes" onClose={dismiss}
    onCancel={e => { if (listing) { e.preventDefault(); turn(index); } }}>
    <header>
      <strong>{matches.exact ? label(targets[0]!) : script}</strong>
      <button type="button" className="btn sm" onClick={() => dialog.current?.close()}>Back to code</button>
    </header>
    {fallback && <p className="scene-fallback">No scene cites this function. Showing scenes for {script}.</p>}
    {scenes.length > 1 && <div className="scene-steps">
      <button type="button" aria-label="Previous scene" disabled={listing || !index} onClick={() => turn(index - 1)}>‹</button>
      <button type="button" className="scene-pick" ref={picker} aria-expanded={listing} onClick={() => list(!listing)}>
        {listing ? "Close scene list" : `Scene ${index + 1} of ${scenes.length}`}<b aria-hidden="true">{listing ? "▴" : "▾"}</b>
      </button>
      <button type="button" aria-label="Next scene" disabled={listing || index === scenes.length - 1} onClick={() => turn(index + 1)}>›</button>
    </div>}
    {listing ? <div className="scene-list" role="group" aria-label="Choose a scene">
      {scenes.map((scene, i) => <button type="button" key={i} aria-current={index === i ? "step" : undefined} onClick={() => turn(i)}>
        <span><JourneyGlyph id={scene.chapter.id} /></span>
        <span><small>{scene.chapter.name} · Step {scene.at + 1}</small>{scene.step.title}</span>
        <Icon name="arrow" />
      </button>)}
    </div> : <>
      <div className="scene-toolbar">
        <div className="guide-lens" role="group" aria-label="Scene view">
          <button type="button" aria-pressed={!technical} onClick={() => setTechnical(false)}>Story</button>
          <button type="button" aria-pressed={technical} onClick={() => setTechnical(true)}>Transactions</button>
        </div>
        <button type="button" className="guide-pause" aria-pressed={context.paused} onClick={context.pause}>
          {context.paused ? "▶ Resume" : "Ⅱ Pause"}
        </button>
      </div>
      <section className="guide-leaf" key={index}>
        <div className="guide-scene" data-tech={technical} key={String(technical)}>
          <div className="guide-banner" aria-live="polite">
            <small>{chapter.name} · Step {at + 1}</small>
            <h2>{step.title}</h2>
          </div>
          {technical ? <Transfer step={step} /> : <Stage id={chapter.id} step={step} hero={context.hero} />}
        </div>
        {technical ? <div className="guide-proof"><Explanation step={step} /></div>
          : <div className="guide-words"><Pip /><p>{step.story}</p></div>}
      </section>
      {(technical || chapter.id === "death") && <p className="guide-note" data-risk={chapter.id === "death"}>
        <Icon name="star" />{chapter.caution}
      </p>}
      {!matches.exact && <div className="scene-source">
        <span>Source</span>
        {targets.map(ref => <button type="button" key={ref}
          onClick={() => { dialog.current?.close(); navigate(ref); }}>{label(ref)} ↗</button>)}
      </div>}
      <footer>
        <ShareButton href={href} title={`Arkade Heroes · ${step.title}`} label="Copy scene" copyOnly />
        <a className="btn primary sm" href={href} onClick={() => chime("pick")}>
          Open chapter <Icon name="arrow" />
        </a>
      </footer>
    </>}
  </dialog>;
}
