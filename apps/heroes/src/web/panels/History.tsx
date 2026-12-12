import type { ReactNode } from "react";
import { ELEMENTS } from "../../engine/genome.ts";
import type { Outing } from "../../world/graves.ts";
import { fightPath } from "../fight-link.ts";
import { timeOf } from "../pages/Grave.tsx";
import type { MasteryRead } from "../ui/Mastery.tsx";
import { sats } from "../state.ts";
import { serialLabel } from "../ui/HeroCard.tsx";
import "./History.css";

const SESSIONS = { hunt: "hunt", duel: "duel", deathMatch: "death match" } as const;
const heroLink = (serial: bigint) => <a className="mono" href={`#/hero/${serial}`}>{serialLabel(serial)}</a>;

function told(o: Outing): ReactNode {
  if (o.kind === "hunt") {
    const b = o.fight.b;
    const foe = "element" in b ? `a wild ${ELEMENTS[b.element] ?? "unknown"} creature at depth ${b.depth}` : "a wild creature";
    return o.won ? `Won a hunt against ${foe}, for ${o.trophy} troph${o.trophy === 1n ? "y" : "ies"}.` : `Lost a hunt against ${foe}.`;
  }
  if (o.kind === "breed") return <>Bred with {heroLink(o.mate)} as {o.role}; the egg is {heroLink(o.egg)}.</>;
  if (o.kind === "freed") return `${o.session ? `Its ${SESSIONS[o.session]}` : "A session"} ended without a result.`;
  const what = SESSIONS[o.kind], how = o.how === "fight" ? "" : ` by ${o.how}`, stake = o.stake > 0n ? `, ${sats(o.stake)} at stake` : "";
  if (o.won === undefined) return <>Fought a {what} with {heroLink(o.against)}{how}; the ledger does not say who won.</>;
  return <>{o.won ? "Won" : "Lost"} a {what} {o.won ? "against" : "to"} {heroLink(o.against)}{how}{stake}.</>;
}

const replayOf = (o: Outing) => (o.kind === "hunt" ? o.fight : (o.kind === "duel" || o.kind === "deathMatch") && o.how === "fight" ? o.fight : undefined);

export function History({ read: { history: read, error, retry, busy } }: { read: MasteryRead }) {
  let body;
  if (!read && !error) body = <p className="status-line"><span className="dot wait" />Reading its outings…</p>;
  else if (!read) {
    body = (
      <>
        <p className="status-line" role="alert"><span className="dot bad" />{error}.</p>
        <div className="btn-row"><button type="button" className="btn" onClick={retry}>Try again</button></div>
      </>
    );
  } else {
    body = (
      <>
        {read.outings.length ? (
          <ol className="outings">
            {read.outings.map((o) => {
              const fight = replayOf(o), won = "won" in o ? o.won : undefined;
              return (
                <li key={o.txid} className={won === true ? "won" : won === false ? "lost" : undefined}>
                  <p>{told(o)}</p>
                  <p className="outing-meta">
                    {o.at !== undefined && <span>{timeOf(o.at)}</span>}
                    {fight && <a href={`#${fightPath(fight)}`}>Replay this fight</a>}
                  </p>
                </li>
              );
            })}
          </ol>
        ) : <p className="muted">{read.older ? "No outings in the transactions checked." : "No hunts, duels, death matches or breedings yet."}</p>}
        {read.older && <button type="button" className="btn ghost" onClick={retry} disabled={busy}>
          {busy ? "Reading…" : error ? "Retry earlier history" : "Show older outings"}
        </button>}
      </>
    );
  }
  return (
    <section className="card" aria-labelledby="history-title" data-testid="history">
      <h2 id="history-title">History</h2>
      {body}
    </section>
  );
}
