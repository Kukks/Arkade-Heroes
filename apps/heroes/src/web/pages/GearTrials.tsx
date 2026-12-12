import { hex } from "@scure/base";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { GEAR, block, equip, levelOf, type Side } from "../../engine/fight.ts";
import type { Hero } from "../../world/ledger.ts";
import type { GearSection } from "../../world/manifest.ts";
import { Creature } from "../render/Creature.tsx";
import { scout } from "../scout.ts";
import { chime, Sparks } from "../ui/GameHud.tsx";
import { GearGlyph } from "../ui/GearGlyph.tsx";
import { serialLabel } from "../ui/HeroCard.tsx";
import { BattlePlayer } from "./Fight.tsx";
import { gearTrials, TRIAL_COUNT, trialReplay, type TrialRow, type TrialSetup } from "./gearTrials.ts";
import "./GearTrials.css";

type Props = {
  hero: Hero; party: readonly Hero[]; gear: GearSection; rounds: number; selected: number;
  choose: (kind: number) => void; dismiss: () => void;
};
type Clip = { setup: TrialSetup; kind: number; name: string; draws: number[]; gained: boolean };
const sign = (n: number) => n > 0 ? "+" + n : String(n);

function useResults(setup: TrialSetup) {
  const [results, setResults] = useState<{ setup: TrialSetup; rows: TrialRow[] }>();
  useEffect(() => {
    const trials = gearTrials(setup);
    let task: number;
    function run() {
      const until = performance.now() + 6;
      do {
        const step = trials.next();
        if (step.done) return setResults({ setup, rows: step.value });
      } while (performance.now() < until);
      task = requestAnimationFrame(run);
    }
    task = requestAnimationFrame(run);
    return () => cancelAnimationFrame(task);
  }, [setup]);
  return results?.setup === setup ? results.rows : undefined;
}

function Example({ clip }: { clip: Clip }) {
  const [geared, wear] = useState(true);
  const [index, select] = useState(0);
  const { setup, draws, name, kind, gained } = clip;
  const draw = draws[index]!;
  const replay = useMemo(() => trialReplay(setup, draw, geared ? kind : 0), [setup, draw, kind, geared]);
  return <>
    <div className="gear-draw">
      <strong>Trial {draw + 1} · {gained ? "Win gained" : "Win lost"}</strong>
      {draws.length > 1 && <button className="btn sm" type="button" onClick={() => select((index + 1) % draws.length)}>
        Next example ›
      </button>}
    </div>
    <div className="gear-switch" role="group" aria-label="Replay the same draw">
      <button type="button" aria-pressed={!geared} onClick={() => wear(false)}>No gear</button>
      <button type="button" aria-pressed={geared} onClick={() => wear(true)}><GearGlyph kind={kind} />With {name}</button>
    </div>
    <p className="gear-trial-note">Same fighters and rolls. Only your item changes.</p>
    <BattlePlayer key={`${draw}/${geared}`} link={replay} autoPlay playerSide={setup.side} />
  </>;
}

function gearHint(setup: TrialSetup, kind: number) {
  const { you, rival, side } = setup;
  const bare = block(you.genome, you.level), player = equip(bare, kind);
  const stat = GEAR[kind - 1]!.stat;
  if (bare[stat] === player[stat]) return "The bonus rounds down to zero at this level.";
  return scout(bare, player, block(rival.genome, rival.level), side).hint;
}

export function GearTrials({ hero, party, gear, rounds, selected, choose, dismiss }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const [clip, watch] = useState<Clip>();
  const [side, setSide] = useState<Side>(1);
  const [other, pick] = useState<bigint>();
  const [equal, match] = useState(false);
  const rivals = party.filter(h => h.serial !== hero.serial);
  const rival = rivals.find(h => h.serial === other);
  const me = hex.encode(hero.sheet.genome as Uint8Array);
  const foe = rival ? hex.encode(rival.sheet.genome as Uint8Array) : me;
  const level = rival && equal ? 10 : levelOf(hero.state.xp as bigint);
  const theirLevel = rival && !equal ? levelOf(rival.state.xp as bigint) : level;
  const setup = useMemo<TrialSetup>(() => ({
    side, rounds, you: { genome: hex.decode(me), level }, rival: { genome: hex.decode(foe), level: theirLevel },
  }), [side, rounds, me, level, foe, theirLevel]);
  const rows = useResults(setup);
  const row = rows?.[selected];
  const itemName = gear.kinds[selected - 1]!.name;
  const bare = rows?.[0]?.wins ?? 0;
  const delta = row ? row.wins - bare : 0;
  useLayoutEffect(() => { dialog.current?.showModal(); }, []);
  useLayoutEffect(() => {
    if (clip) {
      dialog.current?.scrollTo(0, 0);
      back.current?.focus();
    } else trigger.current?.focus();
  }, [clip]);
  function show(button: HTMLButtonElement, draws: number[], gained: boolean) {
    trigger.current = button;
    chime("fight");
    watch({ setup, kind: selected, name: itemName, draws, gained });
  }
  const player = <div className="trial-fighter" data-player="true">
    <Creature genome={setup.you.genome} transparent />
    <b>You {serialLabel(hero.serial)} · Lv {level}</b>
  </div>;
  const enemy = <div className="trial-fighter" data-player="false">
    <Creature genome={setup.rival.genome} transparent />
    <b>{rival ? serialLabel(rival.serial) : "Mirror"} · Lv {theirLevel}</b>
  </div>;
  return <dialog className="gear-trials" ref={dialog} onClose={dismiss} aria-label="Gear trials">
    <header>
      {clip ? <button className="btn sm" aria-label="Back to results" ref={back} type="button" onClick={() => watch(undefined)}>‹ Back to results</button>
        : <h2>Gear trials</h2>}
      <button className="btn sm" type="button" onClick={() => dialog.current?.close()}>Close trial</button>
    </header>
    {clip && <Example clip={clip} />}
    <div hidden={!!clip}>
      <div className="gear-ring">
        <Sparks />
        {side === 0 ? player : enemy}
        <div className="gear-score" role="status">
          <span>Practice wins</span>
          <strong key={row?.wins}>{row ? `${row.wins}/${TRIAL_COUNT}` : "…"}</strong>
          <small>{row ? `${sign(delta)} vs no gear` : "Testing gear…"}</small>
        </div>
        {side === 0 ? enemy : player}
      </div>
      <div className="gear-trial-body">
        {!!rivals.length && <div className="gear-rivals" role="group" aria-label="Practice rival">
          <span>Rival</span>
          <button type="button" aria-pressed={!rival} onClick={() => pick(undefined)}>Mirror</button>
          {rivals.map(h => <button key={String(h.serial)} type="button" aria-label={`Hero ${serialLabel(h.serial)}`}
            aria-pressed={rival === h} onClick={() => pick(h.serial)}>
            <Creature genome={h.sheet.genome as Uint8Array} transparent />{serialLabel(h.serial)}
          </button>)}
        </div>}
        <div className="gear-switch">
          <div className="gear-side" role="group" aria-label="Practice as">
            <button type="button" aria-pressed={side === 0} onClick={() => setSide(0)}>Challenge</button>
            <button type="button" aria-pressed={side === 1} onClick={() => setSide(1)}>Accept</button>
          </div>
          {rival && <button className="gear-level" type="button" title="Try both heroes at level 10"
            aria-pressed={equal} onClick={() => match(!equal)}>Equal levels</button>}
        </div>
        <p className="gear-trial-note">{side === 0 ? "You win" : "Your rival wins"} initiative and health percentage ties. Up to {rounds} rounds.</p>
        {rows && row ? <section className="forge-trial" aria-label={rival ? "Roster trial" : "Mirror trial"}>
          {rows.map(({ wins }, kind) => {
            const name = kind === 0 ? "No gear" : gear.kinds[kind - 1]!.name;
            const change = wins - bare;
            const score = <>
              <span>{kind > 0 && <GearGlyph kind={kind} />}{name}</span>
              <meter min={0} max={TRIAL_COUNT} value={wins} aria-label={`${name} wins`} />
              <b>{wins}</b><small data-change={Math.sign(change)}>{kind ? sign(change) : "Base"}</small>
            </>;
            return kind === 0 ? <div key={kind} className="gear-result">{score}</div>
              : <button key={kind} type="button" className="gear-result" aria-pressed={kind === selected}
                aria-label={`Test ${name}`} aria-description={`${wins} wins, ${sign(change)} vs no gear`}
                onClick={() => { chime("pick"); choose(kind); }}>{score}</button>;
          })}
          <p className="gear-insight" role="status"><strong>{itemName}</strong> · {gearHint(setup, selected)}</p>
          <div className="gear-flips">
            {row.gained.length > 0 && <button className="btn" type="button" aria-label="Watch a win gained"
              aria-description={`${row.gained.length} losses became wins`} onClick={e => show(e.currentTarget, row.gained, true)}>
              <span aria-hidden="true">▶</span>{row.gained.length} {row.gained.length === 1 ? "win" : "wins"} gained
            </button>}
            {row.lost.length > 0 && <button className="btn" type="button" aria-label="Watch a win lost"
              aria-description={`${row.lost.length} wins became losses`} onClick={e => show(e.currentTarget, row.lost, false)}>
              <span aria-hidden="true">▶</span>{row.lost.length} {row.lost.length === 1 ? "win" : "wins"} lost
            </button>}
            {!row.gained.length && !row.lost.length && <span>No outcomes changed with this item.</span>}
          </div>
        </section> : <div className="gear-pending" aria-hidden="true"><GearGlyph kind={selected} /></div>}
        <p className="gear-trial-note">Same {TRIAL_COUNT} draws against an unequipped rival. Free practice, no stakes or rewards.</p>
      </div>
    </div>
  </dialog>;
}
