import { useEffect, useRef, useState } from "react";
import { fateOf, type Fate } from "../../world/graves.ts";
import { listGraves, type Listed } from "../boards.ts";
import { worldServer } from "../coordination.ts";
import { isEgg } from "../game.ts";
import { plain } from "../plain.ts";
import { Creature } from "../render/Creature.tsx";
import { useGame } from "../state.ts";
import { serialLabel } from "../ui/HeroCard.tsx";
import { APART, GoneMark, MOVED, isDead, leftTheWorld, timeOf } from "./Grave.tsx";
import "./Grave.css";

type Check = { readonly state: "checking" } | { readonly state: "failed"; readonly error: string } | { readonly state: "checked"; readonly fate: Fate | undefined };

const PAGE = 20;
const SERIAL = /^[1-9][0-9]{0,19}$/;

function Entry({ serial, check, retry }: { serial: string; check: Check; retry: () => void }) {
  const fate = check.state === "checked" ? check.fate : undefined, gone = isDead(fate);
  const valid = SERIAL.test(serial), n = valid ? serialLabel(BigInt(serial)) : "?";
  const what = check.state === "checking" ? "Checking the ledger…"
    : check.state === "failed" ? `${check.error}.`
    : fate?.kind === "buried" ? <>Lost a death match to <a className="mono" href={`#/hero/${fate.by}`}>{serialLabel(fate.by)}</a></>
    : fate?.kind === "retired" ? "Retired"
    : fate?.kind === "moved" ? MOVED
    : fate ? APART[fate.kind]
    : "The server listed this hero, but the ledger shows it is not dead.";
  return (
    <li className={gone ? "gone" : undefined} data-testid={`grave-${serial}`} data-state={check.state}>
      <span className="grave-thumb">
        {fate && !isEgg(fate.last) && <Creature genome={fate.last.sheet.genome as Uint8Array} />}
        <span className="mark">{gone ? <GoneMark /> : <span className={`dot ${check.state === "checking" ? "wait" : check.state === "failed" ? "bad" : "info"}`} />}</span>
      </span>
      {valid
        ? <a className="who mono" href={check.state === "checked" && !fate ? `#/hero/${serial}` : `#/grave/${serial}`}>{gone ? <s>{n}</s> : n}</a>
        : <span className="who mono">{n}</span>}
      <span className="what">{what}</span>
      {(gone || fate?.kind === "moved") && fate.at !== undefined
        && <time className="when mono" dateTime={new Date(fate.at * 1000).toISOString()}>{timeOf(fate.at)}</time>}
      {check.state === "failed" && <button type="button" className="btn sm" onClick={retry}>Try again</button>}
    </li>
  );
}

export function Graveyard(_: { route: string }) {
  const { world } = useGame();
  const [list, setList] = useState<Listed | "no server" | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [shown, setShown] = useState(PAGE);
  const [checks, setChecks] = useState<ReadonlyMap<string, Check>>(new Map());
  const started = useRef(new Set<string>());

  useEffect(() => {
    let live = true;
    setList(null);
    void (async () => {
      const read = (await worldServer()) ? await listGraves() : "no server";
      if (live) setList(read);
    })();
    return () => { live = false; };
  }, [attempt]);

  const check = (s: string) => {
    started.current.add(s);
    const set = (c: Check) => setChecks((m) => new Map(m).set(s, c));
    if (!SERIAL.test(s)) return set({ state: "failed", error: "The server listed something that is not a hero's serial" });
    set({ state: "checking" });
    fateOf(world, BigInt(s)).then(
      (fate) => set({ state: "checked", fate }),
      (e: unknown) => set({ state: "failed", error: plain("Could not check it against the ledger", e) }),
    );
  };
  const all = list && list !== "no server" && "items" in list ? [...new Set(list.items)] : [];
  const items = all.slice(0, shown);
  useEffect(() => {
    for (const s of items) if (!started.current.has(s)) check(s);
  });

  const intro = <p className="muted grave-intro">Heroes reported to have left this world, newest first. Your browser checks each record against the ledger.</p>;
  let body;
  if (!list) body = <p className="status-line"><span className="dot wait" />Reading the graveyard…</p>;
  else if (list === "no server") {
    body = (
      <>
        <p className="status-line"><span className="dot info" />The graveyard needs the world's server, and this page has none.</p>
        <p className="muted">A hero's headstone still opens from its own link.</p>
      </>
    );
  } else if ("error" in list) {
    body = (
      <>
        <p className="status-line" role="alert"><span className="dot bad" />{list.error}.</p>
        <div className="btn-row"><button type="button" className="btn" onClick={() => setAttempt((n) => n + 1)}>Try again</button></div>
      </>
    );
  } else if (!all.length) body = <div className="grave-empty"><p>No hero has died, retired or moved to another world yet.</p></div>;
  else {
    const checked = (s: string) => checks.get(s) ?? { state: "checking" } as const;
    const apart = items.filter((s) => { const c = checked(s); return c.state === "checked" && !leftTheWorld(c.fate); });
    const entry = (s: string) => <Entry key={s} serial={s} check={checked(s)} retry={() => check(s)} />;
    body = (
      <>
        {intro}
        <ol className="graves" aria-label="Departed heroes">{items.filter((s) => !apart.includes(s)).map(entry)}</ol>
        {all.length > shown && (
          <div className="btn-row"><button type="button" className="btn" onClick={() => setShown((n) => n + PAGE)}>Show {Math.min(PAGE, all.length - shown)} more</button></div>
        )}
        {apart.length > 0 && (
          <>
            <h2 className="apart-title">Listed, but not dead</h2>
            <ul className="graves">{apart.map(entry)}</ul>
          </>
        )}
      </>
    );
  }
  return <section className="graveyard"><h1>Graveyard</h1>{body}</section>;
}
