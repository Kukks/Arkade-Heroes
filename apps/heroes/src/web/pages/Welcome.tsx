import { useState, type FormEvent, type ReactNode } from "react";
import { Creature } from "../render/Creature.tsx";
import { CHAMPIONS, GATES, itemOf, trialSkin, trialUrl } from "../trials.ts";
import { useDailyTrial } from "../trial-save.ts";
import { chime, Icon, Sparks } from "../ui/GameHud.tsx";
import { ShareButton } from "../ui/ShareButton.tsx";
import { TrainingYard } from "../ui/TrainingYard.tsx";
import { isPhrase, newPhrase, normalPhrase } from "../wallet-local.ts";
import { useWorldContent } from "../world-content.ts";
import "./Welcome.css";

const styles = ["Fast ambush · Burns foes", "Heavy hits · Raises a shield", "Can stun · Drains health"];

export function Welcome({ onEnter, offline, invite }: { onEnter?: (phrase: string) => void; offline?: ReactNode; invite?: boolean }) {
  const { lore } = useWorldContent();
  const [restore, setRestore] = useState("");
  const [error, setError] = useState<string | null>(null);
  const trial = useDailyTrial();
  const [picked, setPicked] = useState<number>();
  const [yard, practice] = useState(false);
  const hero = picked ?? trial.hero;
  const { current, best, cleared } = trial;
  const score = current ?? best;
  const restoreIt = (e: FormEvent) => {
    e.preventDefault();
    if (isPhrase(restore)) onEnter?.(normalPhrase(restore));
    else setError("That is not a valid recovery phrase. Check the words and the spaces between them.");
  };
  return <div className="welcome">
    <section className="title-screen" aria-labelledby="welcome-title">
      <Sparks />
      <h1 className="title-logo" id="welcome-title" aria-label="Arkade Heroes">
        <span className="title-crest"><Icon name="crown" /></span>
        <span className="title-arkade">Arkade</span>
        <span className="title-heroes">Heroes</span>
      </h1>
      <div className="start-party" role="group" aria-label="Choose a trial hero">
        {CHAMPIONS.map(({ name }, i) => <button key={i} type="button" aria-pressed={hero === i} onClick={() => { setPicked(i); chime("pick"); }}>
          <span className="hero-marker" aria-hidden="true" />
          <Creature genome={trialSkin(trial.marks, i)} transparent />
          <span className="start-name">{name}</span>
        </button>)}
      </div>
      <div className="start-menu">
        {cleared < GATES.length && <div className="start-training">
          <span role="status" key={hero}>{styles[hero]}</span>
          <button type="button" aria-haspopup="dialog" onClick={() => { chime("pick"); practice(true); }}>
            Try moves <Icon name="arrow" />
          </button>
        </div>}
        {invite && <p className="welcome-invite">Arena invitation · Open a wallet to review your challenge before signing.</p>}
        <div className="start-actions">
          <a className="btn primary" href={`${trialUrl(trial.day)}&hero=${hero}`} onClick={() => chime("fight")}>
            <Icon name={cleared === GATES.length ? "trials" : "arrow"} /> {trial.action ?? "Play daily trials"}
          </a>
          {onEnter && <button className="btn start-world" type="button" onClick={() => onEnter(newPhrase())}>
            <Icon name="play" /> Start playing online
          </button>}
        </div>
        {score && <div className="start-progress" role="status">
          <span className="start-gates" aria-hidden="true">{GATES.map((gate, i) =>
            <i key={gate} data-cleared={i < cleared} data-next={i === cleared}><Icon name="star" /></i>)}</span>
          <span>{current ? GATES[cleared] ?? "Sky champion" : "Personal best"}</span>
          <b>{score.score} pts</b>
        </div>}
        {(onEnter || !best) && <p className="start-hint">{onEnter ? "Trials are free. Online play creates a wallet in this browser." : "Five fights. A fresh challenge every day. Free to play."}</p>}
        <nav className="title-links" aria-label="Explore">
          <a href="#/guide"><Icon name="book" />How it works</a>
          <a href="#/gallery"><Icon name="roster" />Hero gallery</a>
          <ShareButton href={trial.challenge} title="Sky Trials · Arkade Heroes"
            text={score ? `I cleared ${score.picks.length}/${GATES.length} gates with ${score.score} points. Can you beat me?` : "Can you clear all five Sky Trials?"}
            label={best ? "Challenge a friend" : "Invite a friend"} className="title-invite"/>
          {onEnter && <button type="button" onClick={() => (document.getElementById("restore-wallet") as HTMLDialogElement).showModal()}>Restore a wallet</button>}
        </nav>
      </div>
    </section>
    {yard && cleared < GATES.length && <TrainingYard key={trial.day + ":" + cleared} day={trial.day} index={cleared} hero={hero}
      item={trial.item} cooling={itemOf(current?.picks.at(-1) ?? -1)} skins={CHAMPIONS.map((_, i) => trialSkin(trial.marks, i))}
      dismiss={() => practice(false)} />}
    {offline && <div className="offline-info">{offline}</div>}
    {lore && <details className="page-disclosure"><summary>World lore</summary><p style={{ whiteSpace: "pre-line" }}>{lore}</p></details>}
    {onEnter && <dialog className="restore-wallet" id="restore-wallet" aria-labelledby="restore-title" onClose={() => {setRestore("");setError(null);}}>
      <form className="form" onSubmit={restoreIt}>
        <h2 id="restore-title">Recover your roster</h2>
        <label className="field">
          <span>Recovery phrase</span>
          <textarea className="wallet-input" rows={3} autoComplete="off" spellCheck={false} value={restore}
            onChange={(e) => { setRestore(e.target.value); setError(null); }} />
        </label>
        {error && <p className="status-line" role="alert"><span className="dot bad" />{error}</p>}
        <div className="btn-row">
          <button type="submit" className="btn primary" disabled={!restore.trim()}>Restore</button>
          <button type="button" className="btn" onClick={e => e.currentTarget.closest("dialog")?.close()}>Cancel</button>
        </div>
      </form>
    </dialog>}
  </div>;
}
