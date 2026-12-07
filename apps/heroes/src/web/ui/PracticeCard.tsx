import { useState } from "react";
import { GENOME_BYTES } from "../../engine/genome.ts";
import { PRACTICE_ROUNDS, practicePath } from "../fight-link.ts";
import { go } from "../state.ts";
import { WildsControls } from "./WildsControls.tsx";

const MAX_PRACTICE_DEPTH = 10;

export function PracticeCard({ genome, xp }: { genome: Uint8Array; xp: bigint }) {
  const [element, setElement] = useState(0);
  const [depth, setDepth] = useState(0);
  const start = () => go(practicePath(genome, xp, element, depth, crypto.getRandomValues(new Uint8Array(GENOME_BYTES))));
  return (
    <section className="card" aria-labelledby="practice-title">
      <h2 id="practice-title">Practice fight</h2>
      <p className="muted">A free {PRACTICE_ROUNDS}-round fight in your browser.</p>
      <WildsControls genome={genome} element={element} depth={depth} maxDepth={MAX_PRACTICE_DEPTH} onElement={setElement} onDepth={setDepth} />
      <div className="btn-row"><button type="button" className="btn primary wilds-start" onClick={start}>Start the practice fight</button></div>
    </section>
  );
}
