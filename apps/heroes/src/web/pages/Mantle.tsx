import { useId, useLayoutEffect, useRef, useState } from "react";
import { Creature } from "../render/Creature.tsx";
import { CHAMPIONS, mantleSkin, marksFor, RELICS } from "../trials.ts";
import { chime, Icon, Sparks } from "../ui/GameHud.tsx";
import { GearGlyph } from "../ui/GearGlyph.tsx";
import "./Mantle.css";

export function MarkReward({ hero, item, marks, inspect }: {
  hero: number; item: number; marks: boolean[]; inspect: () => void;
}) {
  const count = marks.filter(Boolean).length;
  if (count === RELICS.length) return <button type="button" className="mantle-unlock" onClick={inspect} aria-haspopup="dialog">
    <span className="mantle-reveal">
      <Creature genome={CHAMPIONS[hero]!.genome} transparent />
      <Creature genome={mantleSkin(hero)} transparent />
    </span>
    <span><b>Gilded mantle unlocked!</b><small>View {CHAMPIONS[hero]!.name} ›</small></span>
  </button>;
  return <button type="button" className="mark-won" onClick={inspect} aria-haspopup="dialog">
    <span aria-hidden="true">{marks.map((mark, i) => <i key={i} data-earned={mark} data-new={i === item} />)}</span>
    {RELICS[item]!.name} mark · {count}/{RELICS.length} ›
  </button>;
}

export function Mantle({ hero, earned, cooling, equip, dismiss }: {
  hero: number; earned: string; cooling: number; equip: ((item: number) => void) | undefined; dismiss: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  const [gilded, setGilded] = useState(true);
  const champion = CHAMPIONS[hero]!;
  const marks = marksFor(earned, hero);
  const count = marks.filter(Boolean).length;
  const unlocked = count === RELICS.length;
  useLayoutEffect(() => { dialog.current?.showModal(); }, []);

  return <dialog ref={dialog} className="mantle-dialog" aria-labelledby={title} onClose={dismiss}>
    <header>
      <h2 id={title}><Icon name="crown" /> Gilded mantle</h2>
      <button type="button" className="btn sm" onClick={() => dialog.current?.close()}>Close</button>
    </header>
    <div className="mantle-stage" data-hero={hero} data-gold={gilded}>
      <Sparks />
      <span>{champion.name}</span>
      <Creature key={String(gilded)} genome={gilded ? mantleSkin(hero) : champion.genome}
        label={`${champion.name} · ${gilded ? "Gilded" : "Base"}`} transparent />
      <div className="mantle-looks" role="group" aria-label="Compare looks">
        {["Base", "Gilded"].map((look, i) => <button key={look} type="button" aria-pressed={gilded === Boolean(i)}
          onClick={() => { chime("pick"); setGilded(Boolean(i)); }}>{look}</button>)}
      </div>
    </div>
    <div className="mantle-goal">
      <h3>{unlocked ? "Mantle unlocked" : "Mantle preview"} · {count}/{RELICS.length} marks</h3>
      <p>{unlocked ? `${champion.name} wears this look in Sky Trials. Battle stats stay the same.`
        : count === RELICS.length - 1 ? `Win with ${RELICS[marks.indexOf(false)]!.name} to unlock the mantle.`
          : `Win with each relic as ${champion.name} to unlock this look. Repeat wins give no extra marks.`}</p>
    </div>
    <div className="mantle-rack" role="group" aria-label={equip ? "Equip a relic" : "Relic marks"}>
      {RELICS.map((relic, i) => {
        const resting = equip && cooling === i;
        const body = <>
          <GearGlyph kind={i + 1} />
          <b>{relic.name}</b>
          <small>{marks[i] ? "★ Earned" : "Unclaimed"}</small>
          {equip && <span>{resting ? "Resting" : "Equip ›"}</span>}
        </>;
        return equip ? <button type="button" key={i} className="mantle-relic" data-earned={marks[i]} disabled={resting}
          aria-label={`${resting ? "Resting" : "Equip"} ${relic.name}, mark ${marks[i] ? "earned" : "unclaimed"}`}
          onClick={() => { dialog.current?.close(); equip(i); }}>{body}</button>
          : <div key={i} className="mantle-relic" data-earned={marks[i]}>{body}</div>;
      })}
    </div>
  </dialog>;
}
