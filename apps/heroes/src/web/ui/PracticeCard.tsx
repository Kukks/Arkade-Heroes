import { useEffect, useRef, useState } from "react";
import { K, levelOf } from "../../engine/fight.ts";
import { ELEMENTS, GENOME_BYTES, elementOf } from "../../engine/genome.ts";
import { HUNT_ROUNDS, MAX_DEPTH } from "../../world/wilds.ts";
import { PRACTICE_ROUNDS, fightPath, type FightLink } from "../fight-link.ts";
import { BattlePlayer } from "../pages/Fight.tsx";
import { ShareButton } from "./ShareButton.tsx";
import { WildsControls, WildsSite } from "./WildsControls.tsx";

interface PracticeProps {
  genome: Uint8Array;
  level: number;
  element: number;
  depth: number;
  scout?: boolean;
  disabled?: boolean;
}

export function PracticeButton({ genome, level, element, depth, scout, disabled }: PracticeProps) {
  const [bout, setBout] = useState<FightLink>();
  const ref = useRef<HTMLDialogElement>(null);
  const draw = () => setBout({
    seed: crypto.getRandomValues(new Uint8Array(GENOME_BYTES)),
    a: { genome, level }, b: { element, depth }, rounds: scout ? HUNT_ROUNDS : PRACTICE_ROUNDS,
  });

  useEffect(() => {
    const dialog = ref.current;
    if (!bout || !dialog) return;
    if (!dialog.open) dialog.showModal();
    dialog.scrollTop = 0;
  }, [bout]);

  return (
    <>
      <button type="button" className={`btn wilds-start ${scout ? "ghost" : "primary"}`} disabled={disabled} onClick={draw}>
        {scout ? "Scout for free" : "Start the practice fight"}
      </button>
      <dialog ref={ref} className="practice-bout" aria-label="Practice fight" onClose={() => setBout(undefined)}>
        {bout && <>
          <header>
            <b>Practice · {bout.rounds} rounds</b>
            <button type="button" className="btn ghost sm" onClick={() => ref.current?.close()}>Close</button>
          </header>
          <p>{scout && "Try your entry level against a random creature. "}Practice costs no energy and earns no XP or loot.</p>
          <BattlePlayer link={bout} autoPlay />
          <div className="btn-row">
            <button type="button" className="btn primary" onClick={draw}>New opponent</button>
            <ShareButton href={`#${fightPath(bout)}`} title="Watch my Arkade Heroes practice fight" label="Share replay" />
          </div>
        </>}
      </dialog>
    </>
  );
}

export function PracticeCard({ genome, xp }: { genome: Uint8Array; xp: bigint }) {
  const level = levelOf(xp);
  const [element, setElement] = useState((elementOf(genome) + 1) % ELEMENTS.length);
  const [depth, setDepth] = useState(Math.min(MAX_DEPTH, Math.ceil(level / K.DEPTH_LEVELS)));
  return (
    <section className="practice-camp" aria-label="Practice fight">
      <div>
        <WildsSite genome={genome} element={element} depth={depth} title="Practice fight" />
        <p>Fight a wild {ELEMENTS[element]} creature for up to {PRACTICE_ROUNDS} rounds. Practice is free and earns no XP or loot.</p>
      </div>
      <div>
        <WildsControls genome={genome} element={element} depth={depth} maxDepth={MAX_DEPTH} level={level} onElement={setElement} onDepth={setDepth} />
        <PracticeButton genome={genome} level={level} element={element} depth={depth} />
      </div>
    </section>
  );
}
