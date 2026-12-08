import { useState, type FormEvent } from "react";
import { gen0Genome } from "../../engine/genome.ts";
import { Creature } from "../render/Creature.tsx";
import { EggSprite } from "../ui/Incubation.tsx";
import { isPhrase, newPhrase, normalPhrase } from "../wallet.ts";
import "./Roster.css";
import "./Welcome.css";

const WELCOME_PARENTS = [127, 211].map((seed) => gen0Genome(new Uint8Array(32).fill(seed)));

function pickTwo(n: number): [number, number] {
  const a = crypto.getRandomValues(new Uint32Array(1))[0]! % n;
  const b = (a + 1 + (crypto.getRandomValues(new Uint32Array(1))[0]! % (n - 1))) % n;
  return a < b ? [a, b] : [b, a];
}

export function Welcome({ onEnter }: { onEnter: (phrase: string) => void }) {
  const [phrase, setPhrase] = useState<string | null>(null);
  const [check, setCheck] = useState<[number, number] | null>(null);
  const [answers, setAnswers] = useState(["", ""]);
  const [restore, setRestore] = useState("");
  const [error, setError] = useState<string | null>(null);
  const words = phrase?.split(" ") ?? [];

  const confirm = (e: FormEvent) => {
    e.preventDefault();
    if (!check || !phrase) return;
    if (check.every((i, k) => answers[k]!.trim().toLowerCase() === words[i])) onEnter(phrase);
    else setError("One of those words does not match. Look at your copy of the phrase and try again.");
  };
  const restoreIt = (e: FormEvent) => {
    e.preventDefault();
    if (isPhrase(restore)) onEnter(normalPhrase(restore));
    else setError("That is not a valid recovery phrase. Check the words and the spaces between them.");
  };

  if (phrase && check) {
    return (
      <section className="card narrow">
        <h1>Check your copy</h1>
        <p className="muted">Type the two words we ask for, from what you wrote down.</p>
        <form className="form" onSubmit={confirm}>
          {check.map((i, k) => (
            <label key={i} className="field">
              <span>Word {i + 1}</span>
              <input className="wallet-input" autoComplete="off" spellCheck={false} value={answers[k]}
                onChange={(e) => setAnswers((a) => a.map((v, j) => (j === k ? e.target.value : v)))} />
            </label>
          ))}
          {error && <p className="status-line" role="alert"><span className="dot bad" />{error}</p>}
          <div className="btn-row">
            <button type="submit" className="btn primary">Enter the game</button>
            <button type="button" className="btn ghost" onClick={() => { setCheck(null); setError(null); }}>Show the words again</button>
          </div>
        </form>
      </section>
    );
  }

  if (phrase) {
    return (
      <section className="card narrow">
        <h1>Your recovery phrase</h1>
        <p className="muted">These 12 words are the only key to your heroes and your sats. Write them down in order and keep them offline. Nobody else has a copy.</p>
        <ol className="seed-grid" aria-label="Recovery phrase">
          {words.map((w, i) => <li key={i} className="seed-word"><span className="idx">{i + 1}</span><span className="w">{w}</span></li>)}
        </ol>
        <div className="btn-row">
          <button type="button" className="btn primary" onClick={() => { setCheck(pickTwo(words.length)); setAnswers(["", ""]); }}>I wrote it down</button>
        </div>
      </section>
    );
  }

  return (
    <div className="welcome">
      <section className="welcome-scene" aria-labelledby="welcome-title">
        <div className="welcome-art" aria-hidden="true" />
        <div className="welcome-lineup" aria-hidden="true">
          <Creature genome={WELCOME_PARENTS[0]!} transparent />
          <EggSprite />
          <Creature genome={WELCOME_PARENTS[1]!} transparent />
        </div>
        <div className="welcome-copy">
          <h1 id="welcome-title"><span>Breed heroes.</span>{" "}<span>Challenge players.</span></h1>
          <p>Hatch your first hero to start a bloodline and enter the Arena.</p>
          <div className="btn-row"><button type="button" className="btn primary" onClick={() => setPhrase(newPhrase())}>Create a new wallet</button></div>
        </div>
      </section>
      <details className="page-disclosure">
        <summary>Restore a wallet</summary>
        <form className="form" onSubmit={restoreIt}>
          <label className="field">
            <span>Recovery phrase</span>
            <textarea className="wallet-input" rows={3} autoComplete="off" spellCheck={false} value={restore}
              onChange={(e) => { setRestore(e.target.value); setError(null); }} />
          </label>
          {error && <p className="status-line" role="alert"><span className="dot bad" />{error}</p>}
          <div className="btn-row"><button type="submit" className="btn" disabled={!restore.trim()}>Restore</button></div>
        </form>
      </details>
    </div>
  );
}
