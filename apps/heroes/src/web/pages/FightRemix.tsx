import { useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Side } from "../../engine/fight.ts";
import { ELEMENTS } from "../../engine/genome.ts";
import { PRACTICE_ROUNDS, fightPath } from "../fight-link.ts";
import { KIT_STATS, KITS, REMIX_LEVEL, remixBout, remixHref, remixKit, type Duel, type RemixBout } from "../remix.ts";
import { Creature } from "../render/Creature.tsx";
import { FRAMES, lookForGenome } from "../render/foundry/appearance.ts";
import { chime, Icon, Sparks } from "../ui/GameHud.tsx";
import { GearGlyph } from "../ui/GearGlyph.tsx";
import { ShareButton } from "../ui/ShareButton.tsx";
import { Scout } from "../ui/Scout.tsx";
import type { BattlePlayer } from "./Fight.tsx";
import "./FightRemix.css";

const SIDES = ["A", "B"] as const;
const stats = { atk: "ATK", def: "DEF", init: "INIT", fortune: "LUCK" } as const;
const nameOf = (genome: Uint8Array) => FRAMES[lookForGenome(genome).frame]!.name;

export function FightRemix({ duel, rival, Player }: {
  duel: Duel;
  rival: RemixBout | null;
  Player: typeof BattlePlayer;
}) {
  const [side, setSide] = useState<Side>(0);
  const [kind, setKind] = useState(1);
  const [run, setRun] = useState<RemixBout | "rival">();
  const watching = run === "rival";
  const current = watching ? rival : run;
  const [played, setPlayed] = useState<Record<string, number>>({});
  const heading = useRef<HTMLHeadingElement>(null);
  const sides = [duel.a, duel.b] as const;
  const you = sides[side];
  const foe = sides[side === 0 ? 1 : 0];
  const kit = remixKit(you, kind);
  const best = Math.max(0, ...Object.values(played));
  const target = useMemo(() => Math.max(...KITS.flatMap((_, i) =>
    [remixBout(duel, 0, i + 1).score, remixBout(duel, 1, i + 1).score])), [duel]);
  const against = rival?.score ?? target;
  const delta = current ? current.score - against : 0;
  const cleared = !watching && !!current?.score && delta >= 0;
  const result = !current || !current.score ? "Defeat" : current.score === target ? "Perfect pick!"
    : !rival ? "Victory" : delta === 0 ? "Rival matched!" : delta > 0 ? "Rival beaten!" : "Victory";

  useLayoutEffect(() => {
    window.scrollTo(0, 0);
    heading.current?.focus({ preventScroll: true });
  }, [run]);

  function start() {
    chime("fight");
    setRun(remixBout(duel, side, kind));
  }
  function finish() {
    if (!current || watching) return;
    chime(current.score ? "win" : "miss");
    setPlayed(previous => ({ ...previous, [current.code]: current.score }));
  }

  return <div className="remix">
    <header className="page-head remix-heading">
      <h1 ref={heading} tabIndex={-1}>Arena remix</h1>
      <a href={`#${fightPath(duel)}`}>Original replay ›</a>
    </header>
    <div className="remix-goal">
      <span><Icon name="trials" /> {rival ? "Rival" : "Top score"} · {against} pts</span>
      {current ? <span className="remix-equipped"><GearGlyph kind={current.kind} />
        {watching ? "Rival" : "You"} · {SIDES[current.side]} · {KITS[current.kind - 1]}</span>
        : <span>{best ? `Your best · ${best} pts` : "Free practice"}</span>}
    </div>
    {current ? <Player key={watching ? "rival" : "player"} link={current.bout} autoPlay playerSide={side} spectator={watching} onFinish={finish}
      resultPanel={<div className="remix-result">
        <div>
          <strong role="status">{watching ? "Rival’s run" : result} · {current.score} pts</strong>
          <p>{current.score
            ? `100 for winning + ${current.margin} for HP percentage lead${current.speed ? ` + ${current.speed} for speed` : ""}`
            : `${nameOf(you.genome)} lost with ${KITS[kind - 1]}. Change gear or switch sides.`}</p>
          {!watching && !!current.score && (rival || delta !== 0) && <p>{delta === 0 ? "Tied with your rival." :
            `${Math.abs(delta)} ${Math.abs(delta) === 1 ? "pt" : "pts"} ${delta > 0 ? "ahead of" : "behind"} ${rival ? "your rival" : "the top score"}.`}</p>}
        </div>
        <div className="btn-row">
          <button type="button" className={cleared ? "btn" : "btn primary"} onClick={() => setRun(undefined)}>{watching ? "Back to gear" : "Change gear"}</button>
          {!watching && rival && <button type="button" className="btn sm" onClick={() => setRun("rival")}>Watch rival</button>}
          {!watching && !!current.score && <ShareButton className={cleared ? "btn primary" : "btn ghost sm"} href={remixHref(duel, current)} title="Arena remix · Arkade Heroes"
            text={`I scored ${current.score} points in this free rematch. Can you match or beat it?`} label="Challenge a friend" />}
        </div>
      </div>} />
      : <>
        <div className="remix-stage" role="group" aria-label="Choose your side">
          <Sparks />
          {sides.map(({ genome }, i) => {
            const fighter = remixKit(sides[i]!, kind).base;
            const chosen = i === side;
            return <button key={i} type="button" aria-pressed={chosen} aria-label={`Side ${SIDES[i]}, ${nameOf(genome)}`}
              onClick={() => { chime("pick"); setSide(i as Side); }}>
              <span>{SIDES[i]} · {chosen ? "Your pick" : "Rival"}</span>
              <Creature genome={genome} transparent />
              <strong>{nameOf(genome)}</strong>
              <small>{ELEMENTS[fighter.elem]} · {fighter.hp} HP</small>
            </button>;
          })}
          <b aria-hidden="true">VS</b>
        </div>
        <div className="remix-rack">
          <h2>Choose your gear</h2>
          <div className="remix-kits" role="group" aria-label="Practice gear">
            {KITS.map((name, i) => {
              const { gain, stat } = remixKit(you, i + 1);
              const score = played[SIDES[side].toLowerCase() + (i + 1)];
              return <button key={name} type="button" aria-pressed={kind === i + 1}
                onClick={() => { chime("pick"); setKind(i + 1); }}>
                <GearGlyph kind={i + 1} />
                <span><strong>{name}</strong><small>+{gain} {KIT_STATS[stat]}</small>
                  {score !== undefined && <em>{score ? `${score} pts` : "Defeat"}</em>}</span>
              </button>;
            })}
          </div>
          <div className="remix-stats" aria-live="polite">
            {(Object.keys(stats) as (keyof typeof stats)[]).map(stat =>
              <span key={stat} data-boost={kit.stat === stat}>{stats[stat]} <b>{kit.geared[stat]}</b></span>)}
          </div>
          <Scout you={{ ...you, name: nameOf(you.genome), block: kit.geared }}
            rival={{ ...foe, name: nameOf(foe.genome), block: remixKit(foe, kind).base }}
            bare={kit.base} side={side} items={KITS} selected={kind - 1} choose={i => setKind(i + 1)} />
          <button type="button" className="btn primary" onClick={start}><Icon name="arrow" /> Fight as {nameOf(you.genome)}</button>
          <p>Pick either hero. Both fight at level {REMIX_LEVEL} for up to {PRACTICE_ROUNDS} rounds. Only your side gets gear. Same rolls every try.</p>
        </div>
        <details className="fight-detail">
          <summary>How to score</summary>
          <p>Win for 100 points. Add the gap between your remaining HP percentages, rounded to the nearest point. Each round you skip with an early knockout adds 10 points.</p>
          <p>The highest score across all eight picks is {target}. Practice uses copies of both heroes. No stakes, XP or items change hands.</p>
        </details>
      </>}
  </div>;
}
