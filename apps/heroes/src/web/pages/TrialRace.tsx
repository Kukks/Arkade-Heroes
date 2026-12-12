import { useState } from "react";
import { wearHref, type trialLook } from "../costume.ts";
import { chasePlan, encodeRun, GATES, trialUrl, type TrialRun } from "../trials.ts";
import { chime, Icon } from "../ui/GameHud.tsx";
import { ShareButton } from "../ui/ShareButton.tsx";
import "./TrialRace.css";

type Plan = { run: TrialRun; target: TrialRun; maxHp: number };

export function ChasePlan({ run, target, maxHp }: Plan) {
  const [selected, select] = useState(2);
  const gate = run.picks.length;
  const split = target.splits[gate];
  if (split === undefined) return gate === target.picks.length
    ? <p className="chase-further">Clear gate {gate + 1} to go further than your rival.</p> : null;
  const { needed, examples, anyWin } = chasePlan(run.score, split, maxHp);
  const current = examples[selected]!;
  const ahead = run.score > (target.splits[gate - 1] ?? 0);
  const goal = ahead ? "stay ahead" : "take the lead";
  const limit = examples[0]!.margin <= 0;
  const { hp, rounds, total, margin } = current;
  return <details className="chase-plan">
    <summary onClick={() => chime("pick")}>
      <svg width="22" height="22" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true" shapeRendering="crispEdges">
        <path d="M2 1h2v18H2zM5 2h13v10H5z" />
        <path fill="#172341" d="M5 2h3v3H5zm6 0h3v3h-3zM8 5h3v4H8zm6 0h4v4h-4zM5 9h3v3H5zm6 0h3v3h-3z" />
      </svg>
      <strong>{anyWin ? "Any win keeps the lead" : limit ? `${needed} pts needed · ${examples[0]!.total} max`
        : `${needed} pts to ${goal}`}</strong>
      <span>Plan <span aria-hidden="true">▾</span></span>
    </summary>
    <div className="chase-body">
      <div>
        <div className="chase-label">HP needed if you win in… <b>Gate {gate + 1}</b></div>
        <div className="chase-rounds" role="group" aria-label="Winning round">
          {examples.map((r, i) => <button key={i} type="button" aria-label={`Round ${r.rounds}`}
            aria-description={r.margin > 0 ? `Keep ${r.hp} HP to lead` : r.margin === 0 ? "Full health ties" : "Full health falls short"}
            aria-pressed={i === selected} data-short={r.margin <= 0} onClick={() => { select(i); chime("pick"); }}>
            R{r.rounds}
            <small>{r.margin > 0 ? `${r.hp} HP` : r.margin === 0 ? "Tie" : "Short"}</small>
          </button>)}
        </div>
      </div>
      <div className="chase-example" aria-live="polite" aria-atomic="true">
        <div><span>R{rounds} · {margin > 0 ? "Keep" : "Max"} <b>{hp} / {maxHp} HP</b></span><strong>{total} pts</strong></div>
        <div className="chase-health" aria-hidden="true"><i style={{ width: `${100 * hp / maxHp}%` }} /></div>
        <div><span>{current.base} win + {current.speed} speed + {current.health} health</span></div>
        <div className="chase-result" data-short={margin <= 0}>
          <span>Race total · {run.score + total} vs {split}</span>
          <b>{margin > 0 ? `Lead by ${margin}` : margin === 0 ? "Tie at best" : `Still ${-margin} behind`}</b>
        </div>
      </div>
    </div>
  </details>;
}

type Choice = {
  rival: TrialRun; record: TrialRun; personal?: boolean; previous?: boolean; choose: (personal: boolean) => void;
};

function score(run: TrialRun) {
  const gates = run.picks.length;
  return `${gates < GATES.length ? gates + "/" + GATES.length + " · " : ""}${run.score} pts`;
}

export function RaceChoice({ rival, record, personal, previous, choose }: Choice) {
  const start = personal === undefined;
  const title = start ? "Race again" : "Race target";
  const best = start ? "Beat your best" : previous ? "Previous best" : "Personal best";
  return <div className="race-choice" role="group" aria-label={title} data-start={start}>
    <span>{title}</span>
    {[rival, record].map((run, i) => {
      const label = i ? best : start ? "Rematch rival" : "Rival";
      return <button type="button" key={label} aria-label={label} aria-description={score(run)}
        aria-pressed={start ? undefined : personal === !!i} onClick={() => choose(!!i)}>
        <Icon name={i ? "crown" : "trials"} />
        <span>{label}</span>
        <b>{score(run)}</b>
      </button>;
    })}
  </div>;
}

type Course = { day: string; look: ReturnType<typeof trialLook>; wearer: number | null };

export function TrialInvite({ day, look, wearer, run, label }: Course & { run: TrialRun | null; label?: string }) {
  const url = trialUrl(day, run?.picks);
  return <ShareButton href={look && wearer !== null ? wearHref(url, look, wearer) : url}
    title="Sky Trials · Arkade Heroes" label={label ?? (run ? "Challenge a friend" : "Invite a friend")}
    className={label ? "btn sm" : "btn"} copied={label && run ? `${run.score} pts copied.` : "Link copied."}
    text={run ? `I cleared ${run.picks.length}/${GATES.length} gates for ${run.score} points. Can you beat me?` : "Play the same five gates as me."} />;
}

export function ShareRuns({ course, run, best }: { course: Course; run: TrialRun; best: TrialRun | null }) {
  const [last, setLast] = useState<number>();
  const current = run.picks.length ? run : null;
  const record = best && (!current || encodeRun(current.picks) !== encodeRun(best.picks)) ? best : null;
  if (!current && !record) return null;
  return <div className="race-challenges" role="group" aria-label="Challenge a friend">
    {[current, record].map((result, i) => result && <div key={i} data-latest={last === i}
      onClick={e => { if (e.target instanceof Element && e.target.closest("button")) setLast(i); }}>
      <strong>{score(result)}</strong>
      <TrialInvite {...course} run={result} label={i ? "Share best" : "Share run"} />
    </div>)}
  </div>;
}
