import { useEffect, useState } from "react";
import { hex } from "@scure/base";
import { fateOf, type Fate } from "../../world/graves.ts";
import type { Hero } from "../../world/ledger.ts";
import type { World } from "../../world/world.ts";
import { fightPath } from "../fight-link.ts";
import { isEgg } from "../game.ts";
import { plain } from "../plain.ts";
import { Creature } from "../render/Creature.tsx";
import { sats, useGame } from "../state.ts";
import { serialLabel } from "../ui/HeroCard.tsx";
import "./Grave.css";

export const timeOf = (at: number) => new Date(at * 1000).toLocaleString("en-GB");
export const isDead = (f: Fate | undefined): f is Extract<Fate, { kind: "buried" | "retired" }> => f?.kind === "buried" || f?.kind === "retired";
export const leftTheWorld = (f: Fate | undefined) => isDead(f) || f?.kind === "moved";
/** The variation selector keeps ✖ a text glyph wherever a platform would draw it as an emoji. */
export const GoneMark = () => <span className="gone-mark" aria-hidden="true">{"✖︎"}</span>;
export const APART = { lapsed: "Expired: its coin passed its expiry without a renewal.", frozen: "Its coin can no longer be spent." } as const;
export const MOVED = "Moved to another world.";

const heroLink = (serial: bigint) => <a className="mono" href={`#/hero/${serial}`}>{serialLabel(serial)}</a>;
/** The death match pays the loser's owner program exactly the floor its records hold, V − S, never its coin's value. */
export const burialPaid = (last: Hero, program?: Uint8Array) =>
  `${sats(last.state.valueFloor as bigint)} and its bag went to ${program && hex.encode(last.sheet.ownerProgram as Uint8Array) === hex.encode(program) ? "your" : "its owner's"} wallet`;

export function Grave({ serial }: { serial: bigint }) {
  const { world, player } = useGame();
  return <GraveView world={world} serial={serial} program={player.program} />;
}

export function GraveView({ world, serial, program }: { world: World; serial: bigint; program?: Uint8Array | undefined }) {
  const [read, setRead] = useState<{ fate: Fate | undefined } | { error: string } | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    setRead(null);
    fateOf(world, serial).then(
      (fate) => live && setRead({ fate }),
      (e: unknown) => live && setRead({ error: plain("Could not read what became of this hero", e) }),
    );
    return () => { live = false; };
  }, [world, serial, attempt]);
  const label = serialLabel(serial);

  if (!read || "error" in read || !read.fate) {
    return (
      <section className="grave-page" data-testid="grave">
        <h1>Hero {label}</h1>
        {!read ? <p className="status-line"><span className="dot wait" />Reading the ledger…</p>
          : "error" in read ? (
            <>
              <p className="status-line" role="alert"><span className="dot bad" />{read.error}.</p>
              <div className="btn-row"><button type="button" className="btn" onClick={() => setAttempt((n) => n + 1)}>Try again</button></div>
            </>
          ) : <p className="muted">The ledger shows no death or retirement for this hero, so it has no headstone.</p>}
      </section>
    );
  }

  return <GraveRecord fate={read.fate} serial={serial} program={program} />;
}

export function GraveRecord({ fate, serial, program }: { fate: Fate; serial: bigint; program?: Uint8Array | undefined }) {
  const { last } = fate, gone = isDead(fate);
  const label = serialLabel(serial);
  const generation = Number(last.sheet.generation);
  return (
    <div className="grave-page" data-testid="grave">
      {program && <p className="grave-back"><a href="#/graveyard">← Graveyard</a></p>}
      <div className={gone ? "grave-record headstone" : "grave-record"} data-testid={gone ? "headstone" : undefined}>
        <div className="grave-portrait">
          {isEgg(last) ? <span className="grave-egg">Unhatched egg</span>
            : <Creature genome={last.sheet.genome as Uint8Array} label={`Hero ${label} as it last was`} />}
          {gone && <GoneMark />}
        </div>
        <section className="grave-inscription">
          {(gone || fate.kind === "moved") && fate.at !== undefined
            && <time className="grave-time mono" dateTime={new Date(fate.at * 1000).toISOString()}>{timeOf(fate.at)}</time>}
          <h1>{gone ? <s>Hero {label}</s> : `Hero ${label}`}</h1>
          {fate.kind === "buried" ? (
            <>
              <p className="cause">Lost a death match to {heroLink(fate.by)}; {burialPaid(last, program)}.</p>
              <p><a className="btn sm" href={`#${fightPath(fate.fight)}`}>Replay the fight</a></p>
            </>
          ) : fate.kind === "retired" ? <p className="cause">Retired</p>
            : <p className="status-line"><span className="dot info" />{fate.kind === "moved" ? MOVED : APART[fate.kind]}</p>}
          <h2 className="lineage">Lineage</h2>
          <div className="kv">
            <div><span>Generation</span><b className="mono">{generation}</b></div>
            {generation === 0 ? <div><span>Parents</span><b>None, it was summoned</b></div> : (
              <>
                <div><span>Dam</span>{heroLink(last.sheet.dam as bigint)}</div>
                <div><span>Sire</span>{heroLink(last.sheet.sire as bigint)}</div>
              </>
            )}
          </div>
          <p><a className="btn ghost" href={`#/family/${serial}`}>View family tree</a></p>
        </section>
      </div>
    </div>
  );
}
