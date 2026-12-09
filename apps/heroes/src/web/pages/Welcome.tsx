import { useState, type FormEvent } from "react";
import { gen0Genome } from "../../engine/genome.ts";
import { Creature } from "../render/Creature.tsx";
import { EggSprite } from "../ui/Incubation.tsx";
import { isPhrase, newPhrase, normalPhrase } from "../wallet.ts";
import { useWorldContent } from "../world-content.ts";
import "./Roster.css";
import "./Welcome.css";

const WELCOME_PARENTS = [127, 211].map((seed) => gen0Genome(new Uint8Array(32).fill(seed)));

export function Welcome({ onEnter }: { onEnter: (phrase: string) => void }) {
  const { lore } = useWorldContent();
  const [restore, setRestore] = useState("");
  const [error, setError] = useState<string | null>(null);

  const restoreIt = (e: FormEvent) => {
    e.preventDefault();
    if (isPhrase(restore)) onEnter(normalPhrase(restore));
    else setError("That is not a valid recovery phrase. Check the words and the spaces between them.");
  };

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
          <div className="btn-row">
            <button type="button" className="btn primary" onClick={() => onEnter(newPhrase())}>Start playing</button>
            <a className="btn ghost" href="#/gallery">Hero gallery</a>
          </div>
        </div>
      </section>
      {lore && <section className="card" aria-labelledby="world-lore">
        <h2 id="world-lore">World lore</h2>
        <p style={{ whiteSpace: "pre-line" }}>{lore}</p>
      </section>}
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
