import { useState } from "react";
import { wearHref, type trialLook } from "../costume.ts";
import { encodeRun, GATES, trialUrl, type TrialRun } from "../trials.ts";
import { Icon } from "../ui/GameHud.tsx";
import { ShareButton } from "../ui/ShareButton.tsx";
import "./TrialRace.css";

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
