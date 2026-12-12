import { useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { GEAR, type Side } from "../../engine/fight.ts";
import type { HeroSide } from "../fight-link.ts";
import { KITS, KIT_STATS } from "../remix.ts";
import { Creature } from "../render/Creature.tsx";
import { chime, Sparks } from "../ui/GameHud.tsx";
import { GearGlyph } from "../ui/GearGlyph.tsx";
import { SPAR_SAMPLE, sparStats, sparWins, type SparKit } from "./spar.ts";
import "./SparGear.css";

type Props = {
  fighters: readonly [HeroSide, HeroSide];
  labels: readonly [string, string];
  names: readonly string[] | undefined;
  onPick: (kit: SparKit) => void;
};

const nameOf = (names: Props["names"], kind: number) => kind ? names?.[kind - 1] ?? KITS[kind - 1] : "No gear";
const seat = (side: Side) => side === 0 ? "first" : "second";

function bonus({ genome, level, item }: HeroSide) {
  if (!item) return "";
  const { stat } = GEAR[item - 1]!;
  const gain = sparStats({ genome, level, item })[stat] - sparStats({ genome, level })[stat];
  return `+${gain} ${KIT_STATS[stat]}`;
}

function GearRack({ fighters, labels, names, onPick, side, dismiss }: Props & { side: Side; dismiss: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const title = useId();
  const hero = fighters[side], other = side === 0 ? 1 : 0, rival = fighters[other];
  const trials = useMemo(() => Array.from({ length: GEAR.length + 1 }, (_, kind) => {
    const candidate = { genome: hero.genome, level: hero.level, ...(kind && { item: kind }) };
    const wins = side === 0 ? sparWins(candidate, rival) : SPAR_SAMPLE - sparWins(rival, candidate);
    return { kind, wins, effect: bonus(candidate) };
  }), [hero, rival, side]);
  const baseline = trials[0]!.wins;
  useLayoutEffect(() => { ref.current?.showModal(); }, []);

  function choose(kind: number) {
    ref.current?.close();
    chime("pick");
    onPick(side === 0 ? [kind, rival.item ?? 0] : [rival.item ?? 0, kind]);
  }

  return <dialog className="spar-rack" data-side={seat(side)} ref={ref} aria-labelledby={title} onClose={dismiss}>
    <header>
      <Sparks />
      <Creature genome={hero.genome} transparent />
      <div>
        <h2 id={title}>Try gear</h2>
        <strong>Hero {labels[side]} · Lv {hero.level}</strong>
        <small>vs {labels[other]} · {nameOf(names, rival.item ?? 0)}</small>
      </div>
      <button className="btn sm" type="button" onClick={() => ref.current?.close()}>Close</button>
    </header>
    <div className="spar-options">
      <h3>Wins in {SPAR_SAMPLE} practice fights</h3>
      {trials.map(({ kind, effect, wins }) => {
        const change = wins - baseline;
        const selected = (hero.item ?? 0) === kind;
        return <button key={kind} type="button" aria-pressed={selected} onClick={() => choose(kind)}
          style={{ "--victories": `${wins / SPAR_SAMPLE * 100}%`, "--order": kind } as CSSProperties}>
          {kind ? <GearGlyph kind={kind} /> : <span className="spar-empty" aria-hidden="true">–</span>}
          <span><b>{nameOf(names, kind)}</b><small>{effect || "Base stats"}</small></span>
          <span className="spar-outcome">
            <b>{wins} <span className="sr-only">wins</span></b>
            <small data-swing={Math.sign(change)}>{kind === 0 ? "Baseline" : change
              ? `${change > 0 ? "+" : ""}${change} ${Math.abs(change) === 1 ? "win" : "wins"}` : "No change"}</small>
          </span>
        </button>;
      })}
      <p>Each choice faces the same rolls. Borrowed gear stays in practice and costs nothing.</p>
    </div>
  </dialog>;
}

export function SparGear(props: Props) {
  const [side, open] = useState<Side>();
  const id = useId();
  return <div className="spar-gear">
    {([0, 1] as const).map(s => {
      const hero = props.fighters[s], kind = hero.item;
      return <button key={s} data-side={seat(s)} type="button" aria-label={`Try gear for ${props.labels[s]}`}
        aria-describedby={id + s} aria-haspopup="dialog" onClick={() => open(s)}>
        {kind ? <GearGlyph kind={kind} key={kind} /> : <span className="spar-sample" aria-hidden="true">
          <GearGlyph kind={s === 0 ? 1 : 3} /><GearGlyph kind={s === 0 ? 2 : 4} />
        </span>}
        <span id={id + s}><b>{kind ? nameOf(props.names, kind) : "Try gear"}</b>
          <small>{kind ? bonus(hero) : "Practice only"}</small></span>
        <span aria-hidden="true">›</span>
      </button>;
    })}
    {side !== undefined && <GearRack {...props} side={side} dismiss={() => open(undefined)} />}
  </div>;
}
