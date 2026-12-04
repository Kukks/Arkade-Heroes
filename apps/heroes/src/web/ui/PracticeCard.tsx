import { useState } from "react";
import { ELEMENTS, GENOME_BYTES } from "../../engine/genome.ts";
import { PRACTICE_ROUNDS, practicePath } from "../fight-link.ts";
import { go } from "../state.ts";

const DEPTHS = Array.from({ length: 11 }, (_, d) => d);

export function PracticeCard({ genome, xp }: { genome: Uint8Array; xp: bigint }) {
  const [element, setElement] = useState(0);
  const [depth, setDepth] = useState(0);
  const start = () => go(practicePath(genome, xp, element, depth, crypto.getRandomValues(new Uint8Array(GENOME_BYTES))));
  return (
    <section className="card" aria-labelledby="practice-title">
      <h2 id="practice-title">Practice fight</h2>
      <p className="muted">Practice happens only in your browser and changes nothing on the ledger. Your hero meets a wild creature for {PRACTICE_ROUNDS} rounds.</p>
      <div className="form">
        <label className="field"><span>Zone element</span>
          <select className="wallet-input" value={element} onChange={(e) => setElement(Number(e.target.value))}>
            {ELEMENTS.map((name, i) => <option key={name} value={i}>{name}</option>)}
          </select>
        </label>
        <label className="field"><span>Depth</span>
          <select className="wallet-input" value={depth} onChange={(e) => setDepth(Number(e.target.value))}>
            {DEPTHS.map((d) => <option key={d} value={d}>{d}</option>)}
          </select>
        </label>
      </div>
      <div className="btn-row"><button type="button" className="btn primary" onClick={start}>Start the practice fight</button></div>
    </section>
  );
}
