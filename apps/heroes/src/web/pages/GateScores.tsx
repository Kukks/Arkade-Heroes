import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Creature } from "../render/Creature.tsx";
import { CHAMPIONS, GATES, RELICS, gateFor, heroOf, itemOf, scoreAt, scoreBreakdown, trialBattle, type TrialRun } from "../trials.ts";
import { chime, Icon, Sparks } from "../ui/GameHud.tsx";
import { GearGlyph } from "../ui/GearGlyph.tsx";
import { BattlePlayer } from "./Fight.tsx";
import "./GateScores.css";

type Props = {
  day: string; run: TrialRun; target: TrialRun | null; personal: boolean; skins: Uint8Array[]; dismiss: () => void;
  choice: ReactNode; share: ReactNode;
};

function split(run: TrialRun, target: TrialRun | null, i: number) {
  if (i >= run.picks.length) return target && i < target.picks.length
    ? { value: scoreAt(target, i), hint: "Target" } : { value: "—", hint: "Unplayed" };
  if (!target || i >= target.picks.length) return { value: scoreAt(run, i), hint: "Your score" };
  const delta = scoreAt(run, i) - scoreAt(target, i);
  return { value: delta > 0 ? `+${delta}` : delta || "Tie", hint: "Gate difference" };
}

export function GateScores({ day, run, target, personal, skins, dismiss, choice, share }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const [index, select] = useState(Math.max(0, run.picks.length - 1));
  const [watch, replay] = useState<{ battle: ReturnType<typeof trialBattle>; other: boolean; score: number }>();
  const gate = useMemo(() => gateFor(day, index), [day, index]);
  const cleared = index < run.picks.length;
  const shared = target && index < target.picks.length;
  const otherName = !personal ? "Rival" : target && run.score > target.score ? "Old best" : "Best run";
  const title = target ? "Compare runs" : "Gate scores";
  const entries = cleared ? [run, ...(shared ? [target] : [])].map((record, i) => {
    const pick = record.picks[index]!;
    const hero = heroOf(pick), relic = itemOf(pick);
    return {
      pick, hero, relic, score: scoreBreakdown(gate, pick), name: i ? otherName : "You",
      genome: i ? CHAMPIONS[hero]!.genome : skins[hero]!,
    };
  }) : [];
  useLayoutEffect(() => { dialog.current?.showModal(); }, []);
  useLayoutEffect(() => {
    if (watch) {
      dialog.current?.scrollTo(0, 0);
      back.current?.focus();
    } else trigger.current?.focus();
  }, [watch]);
  function show(pick: number, score: number, other: boolean, button: HTMLButtonElement) {
    trigger.current = button;
    chime("fight");
    replay({ battle: trialBattle(gate, pick, other ? undefined : skins), other, score });
  }
  return <dialog ref={dialog} className="trial-watch gate-scores" aria-label={title} onClose={dismiss}>
    <header>
      {watch ? <button className="btn sm" type="button" ref={back} onClick={() => replay(undefined)}>Back to scores</button>
        : <strong><Icon name="trials" /> {title}</strong>}
      <button className="btn sm" type="button" onClick={() => dialog.current?.close()}>Close</button>
    </header>
    {watch && <div className="trial-battle" data-zone={index}>
      <div className="gate-watching">{watch.other ? otherName : "You"} · {GATES[index]} · {watch.score} pts</div>
      <BattlePlayer link={watch.battle} autoPlay spectator={watch.other} />
    </div>}
    <div hidden={!!watch}>
      {choice}
      <div className="gate-splits" role="group" aria-label="Choose a gate">
        {GATES.map((name, i) => {
          const { value, hint } = split(run, target, i);
          return <button key={i} type="button" aria-label={`Gate ${i + 1} · ${name}`}
            aria-description={`${hint} · ${value}`} title={`${name} · ${hint} · ${value}`}
            aria-pressed={i === index} data-cleared={i < run.picks.length} data-behind={Number(value) < 0}
            onClick={() => { chime("pick"); select(i); }}>
            <span>{i + 1}</span><b>{value}</b>
          </button>;
        })}
      </div>
      <div className="gate-sheet" key={`${index}-${personal}`} aria-live="polite">
        <div className="trial-scene gate-panorama" data-zone={index}>
          <Sparks />
          <h2>{GATES[index]}</h2>
          {cleared ? <div className="gate-pair">
            {entries.map(({ name, genome, hero, relic, score }, i) => <div key={name}>
              <span>{shared && score.total > entries[1 - i]!.score.total && <Icon name="crown" />}{name} · {score.total} pts</span>
              <Creature genome={genome} transparent />
              <strong>{CHAMPIONS[hero]!.name}</strong>
              <small><GearGlyph kind={relic + 1} />{RELICS[relic]!.name}</small>
            </div>)}
          </div> : <div className="gate-guardian">
            <Creature genome={gate.opponent.genome} transparent />
            <strong>{shared ? `${otherName} · ${scoreAt(target, index)} pts` : `Gate ${index + 1} · ${gate.opponent.name}`}</strong>
          </div>}
        </div>
        {cleared ? <>
          <div className="gate-pair">
            {entries.map(({ pick, name, score }, i) => <div className="gate-tally" key={name}>
              <div><span>Victory</span><b>+{score.base}</b></div>
              <div><span>{score.hp}/{score.maxHp} HP</span><b>+{score.health}</b></div>
              <i aria-hidden="true"><i style={{ width: `${score.health}%` }} /></i>
              <div><span>Round {score.rounds}</span><b>+{score.speed}</b></div>
              <button type="button" className="btn"
                onClick={e => show(pick, score.total, !!i, e.currentTarget)}><Icon name="arrow" />{i ? personal ? "Replay best" : "Replay rival" : "Replay mine"}</button>
            </div>)}
          </div>
          {target && !shared && <p>{otherName} ended at gate {target.picks.length}. You went further!</p>}
        </> : <p>{shared ? `Clear this gate to reveal ${personal ? "your best" : "your rival’s"} build and replay.`
          : target ? `${otherName} ended at gate ${target.picks.length}. Clear this gate to post your own score.`
            : "Clear this gate to unlock your score and replay."}</p>}
        <p className="gate-formula">100 per win · 1 per full % of HP left · 10 per round saved</p>
      </div>
      {share}
    </div>
  </dialog>;
}
