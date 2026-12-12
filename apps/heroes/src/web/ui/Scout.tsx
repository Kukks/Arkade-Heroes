import { useId, useRef } from "react";
import type { FighterBlock, Side } from "../../engine/fight.ts";
import { ELEMENTS } from "../../engine/genome.ts";
import { Creature } from "../render/Creature.tsx";
import { percent, scout, type scoutFighter } from "../scout.ts";
import { chime, Icon } from "./GameHud.tsx";
import { GearGlyph } from "./GearGlyph.tsx";
import "./Scout.css";

type Fighter = { name: string; genome: Uint8Array; block: FighterBlock };
type Reads = ReturnType<typeof scoutFighter>;

function Moves({ hero, read, previous, yours }: {
  hero: Fighter; read: Reads; previous: Reads; yours: boolean;
}) {
  return <section className="scout-side">
    <div className="scout-hero">
      <Creature genome={hero.genome} transparent />
      <div>
        <small>{yours ? "You" : "Rival"} · {previous.hp !== read.hp && <s>{previous.hp}</s>} {read.hp} HP</small>
        <h3>{hero.name}</h3>
        <span data-edge={Math.sign(read.element)}>{ELEMENTS[hero.block.elem]}{read.element !== 0 &&
          ` ${read.element > 0 ? "+" : ""}${read.element}% damage`}</span>
      </div>
    </div>
    <div className="scout-order">
      {read.moves.map((move, i) => {
        const old = previous.moves[i]!;
        const change = (a: number, b: number) => Math.sign(a - b) * (yours ? 1 : -1);
        return <div key={i}>
          <strong><i>{i + 1}</i>{move.name}</strong>
          <span>{move.magic ? "Magic" : "Physical"}</span>
          <span data-edge={change(move.damage, old.damage)}>
            {old.damage !== move.damage && <s>{old.damage}</s>} <b>{move.damage}</b> dmg
          </span>
          <span data-edge={change(move.crit, old.crit)}>
            {move.crit > old.crit ? "↑" : move.crit < old.crit ? "↓" : ""}{percent(move.crit)} crit
          </span>
        </div>;
      })}
    </div>
    <div className="scout-dodge">Dodge chance <b>{percent(read.dodge)}</b></div>
  </section>;
}

interface ScoutProps {
  you: Fighter;
  rival: Fighter;
  bare: FighterBlock;
  side: Side;
  items: readonly string[];
  selected: number;
  cooling?: number;
  choose: (index: number) => void;
  tried?: boolean;
}

export function Scout({ you, rival, bare, side, items, selected, cooling, choose, tried }: ScoutProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const title = useId();
  const advice = useId();
  const data = scout(bare, you.block, rival.block, side);
  const { first, before, hint } = data;
  return <>
    <button className="scout-trigger" type="button" aria-haspopup="dialog" aria-label="Scout matchup" aria-describedby={advice}
      onClick={() => { chime("pick"); ref.current?.showModal(); }}>
      <span id={advice} role="status">{tried ? "Already lost. Change hero or relic." : hint}</span>
      <strong><Icon name="book" /> Scout</strong>
    </button>
    <dialog className="scout" ref={ref} aria-labelledby={title}>
      <header>
        <h2 id={title}>Scout matchup</h2>
        <button type="button" className="btn sm" onClick={() => ref.current?.close()}>Done</button>
      </header>
      <div className="scout-sides">
        <Moves hero={you} read={data.you} previous={data.oldYou} yours />
        <Moves hero={rival} read={data.them} previous={data.oldThem} yours={false} />
      </div>
      <div className="scout-first">
        <div>
          <strong>{before !== first && <s>{percent(before)}</s>} {percent(first)}</strong>
          <span>Move first</span><strong>{percent(1 - first)}</strong>
        </div>
        <div className="scout-meter" aria-hidden="true"><div style={{ width: percent(first) }} /></div>
      </div>
      <div className="scout-swap" role="group" aria-label="Compare gear">
        {items.map((name, i) => <button key={i} type="button" aria-pressed={i === selected} disabled={i === cooling}
          onClick={() => { chime("pick"); choose(i); }}>
          <GearGlyph kind={i + 1} />
          {name}{i === cooling && <small>Recharging</small>}
        </button>)}
      </div>
      <p className="scout-hint" role="status">{items[selected]} · {hint}</p>
      <p className="scout-note">Moves repeat in order. Damage shows a normal hit before random variation, critical hits and shields. Crit chance applies on a hit.</p>
      <p className="scout-note">Crossed-out numbers show your matchup without gear. {side === 0 ? "You win" : "Your rival wins"} initiative ties. Each retry uses the same rolls.</p>
    </dialog>
  </>;
}
