import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { impact } from "../audio/sound.ts";
import { Creature } from "../render/Creature.tsx";
import { percent } from "../scout.ts";
import { training } from "../training.ts";
import { CHAMPIONS, GATES, RELICS, gateFor, trialUrl } from "../trials.ts";
import { chime, Icon, SoundToggle, Sparks } from "./GameHud.tsx";
import { GearGlyph } from "./GearGlyph.tsx";
import { TrainingDummy } from "./TrainingDummy.tsx";
import "./TrainingYard.css";

type Props = {
  day: string;
  index: number;
  hero: number;
  item: number;
  cooling: number;
  skins: Uint8Array[];
  gate?: ReturnType<typeof gateFor>;
  apply?: (hero: number, item: number) => void;
  dismiss: () => void;
};

export function TrainingYard({ day, index, hero, item, cooling, skins, gate, apply, dismiss }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const [champ, choose] = useState(hero);
  const [gear, equip] = useState(item);
  const [slot, select] = useState(0);
  const [take, replay] = useState(0);
  const field = useMemo(() => gate ?? gateFor(day, index), [gate, day, index]);
  const stats = training(field, champ, gear);
  const move = stats.moves[slot]!;
  const name = CHAMPIONS[champ]!.name;
  const relic = RELICS[gear]!;
  const { incoming } = stats;
  const boosts = stats.moves.filter(m => m.damage > m.baseDamage);
  const hint = relic.mag && !stats.moves.some(m => m.magic) ? "No spells on this hero. Try another relic."
    : relic.init && relic.init > 0 && stats.first === stats.before ? "No change to turn order. Try another relic."
    : boosts.length && move.damage === move.baseDamage ? `Boosts ${boosts.map(m => m.name).join(" and ")}.`
    : undefined;
  useLayoutEffect(() => { ref.current?.showModal(); }, []);
  useEffect(() => {
    if (!take) return;
    const cue = move.effect === "strike" || move.effect === "crit" ? "hit" : move.effect;
    return impact(cue, matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 240);
  }, [take, move.effect]);
  function swap(step: number) {
    choose((champ + step + CHAMPIONS.length) % CHAMPIONS.length);
    select(0);
    replay(0);
    chime("pick");
  }
  function cast(i: number) {
    select(i);
    replay(n => n + 1);
  }
  return <dialog className="training-yard" ref={ref} aria-label="Practice yard" onClose={dismiss}>
    <header>
      <h2>Practice yard</h2>
      <SoundToggle />
      <button type="button" className="btn sm" onClick={() => ref.current?.close()}>Close</button>
    </header>
    <div className="yard-stage" data-effect={move.effect} data-magic={move.magic}>
      <Sparks />
      <div className="yard-cast" key={`${champ}.${take}`} data-fired={take > 0} aria-hidden="true">
        <div className="yard-actor"><Creature genome={skins[champ]!} transparent /></div>
        <div className="yard-target"><TrainingDummy effect={take ? move.effect : undefined} /></div>
        {take > 0 && <>
          <i className="yard-bolt" /><i className="yard-flare" /><i className="yard-effect" />
          <b className="yard-hit">−{move.damage}</b>
        </>}
      </div>
      <div className="yard-select">
        <button type="button" aria-label="Previous hero" onClick={() => swap(-1)}>‹</button>
        <strong aria-live="polite">{name}</strong>
        <button type="button" aria-label="Next hero" onClick={() => swap(1)}>›</button>
      </div>
      <b className="yard-foe">Gate {index + 1} · {field.opponent.name}</b>
    </div>
    <div className="yard-drill">
      <p>Moves repeat in order. Tap one to try it.</p>
      <div role="group" aria-label="Try a move" className="yard-moves">
        {stats.moves.map((m, i) => <button key={i} type="button" aria-label={`Try ${m.name}`}
          aria-pressed={i === slot} onClick={() => cast(i)}>
          <span>{i + 1}</span> {m.name}
        </button>)}
      </div>
      <div className="yard-report" role="status" aria-atomic="true">
        <strong><span className="sr-only">{move.name} · </span>{move.magic ? "Magic" : "Physical"} · {move.damage !== move.baseDamage && <>
          <s>{move.baseDamage}</s> → </>}{move.damage} damage · {percent(move.crit)} crit</strong>
        <span>{move.detail}</span>
      </div>
      <div role="group" aria-label="Try a relic" className="yard-gear">
        {RELICS.map((r, i) => <button key={i} type="button" aria-pressed={gear === i} disabled={i === cooling}
          onClick={() => { equip(i); replay(0); chime("pick"); }}>
          <GearGlyph kind={i + 1} />{r.name}
          {i === cooling && <small>Resting</small>}
        </button>)}
      </div>
      <div role="status" className="yard-stats">
        <p className="yard-cost"><b>{relic.gain}</b> {relic.cost}</p>
        <p>Lv {stats.level} · {stats.hp} HP · {percent(stats.first)} to move first</p>
        {hint ? <span className="yard-tip">{hint}</span> : <span>Incoming {incoming.name} {incoming.baseDamage !== incoming.damage &&
          <><s>{incoming.baseDamage}</s> → </>}{incoming.damage} dmg</span>}
      </div>
      <small>Normal hits at {GATES[index]}. Rolls and shields can change damage. No points earned.</small>
    </div>
    <footer>
      {apply ? <button className="btn primary" type="button" onClick={() => {
        apply(champ, gear); chime("pick"); ref.current?.close();
      }}>Use loadout <Icon name="arrow" /></button>
        : <a className="btn primary" href={`${trialUrl(day)}&hero=${champ}&relic=${gear}`} onClick={() => chime("pick")}>
          Take to gate {index + 1} <Icon name="arrow" /></a>}
    </footer>
  </dialog>;
}
