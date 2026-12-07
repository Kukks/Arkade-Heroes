import { useEffect, useMemo, useState, type ReactNode } from "react";
import { hex } from "@scure/base";
import { fetchRound } from "../../beacon.ts";
import { ELEMENTS } from "../../engine/genome.ts";
import { CARRIER } from "../../world/kernel.ts";
import type { Hero } from "../../world/ledger.ts";
import { HUNT_ENERGY, huntSeed } from "../../world/wilds.ts";
import { fightPath, type FightLink } from "../fight-link.ts";
import { PACE, replay } from "../fight-replay.ts";
import { dueAt } from "../game.ts";
import { plain } from "../plain.ts";
import { sats, useGame, useNow } from "../state.ts";
import { fightOf, follow, followed, nonceOf, proofOf, readHuntEnding, type Check, type Entry, type Hunt, type Outcome, type Tracked } from "./hunt.ts";
import "../pages/Hunt.css";

const BEACON_DELAY = 2, LATE = 5, RETRY_MS = 5_000;
const clock = (unix: number | bigint) => new Date(Number(unix) * 1000).toLocaleTimeString("en-GB");

/** The round's signature, fetched once its due time has passed, and again after a failure. */
function useBeacon(round: number, now: number, wanted: boolean) {
  const ready = wanted && now >= dueAt(round) + BEACON_DELAY;
  const [got, setGot] = useState<{ round: number; sig?: Uint8Array; error?: string }>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!ready) return;
    let live = true;
    let retry: ReturnType<typeof setTimeout> | undefined;
    fetchRound(round).then(
      (b) => { if (live) setGot({ round, sig: hex.decode(b.signature) }); },
      (e: unknown) => {
        if (!live) return;
        setGot({ round, error: plain(`Could not fetch drand round ${round}`, e) });
        retry = setTimeout(() => setAttempt((n) => n + 1), RETRY_MS);
      });
    return () => { live = false; clearTimeout(retry); };
  }, [ready, round, attempt]);
  return got?.round === round ? got : undefined;
}

export function HuntSession({ hero, entry }: { hero: Hero; entry?: Entry | undefined }) {
  const { world } = useGame();
  const next = follow(world, followed.get(hero.serial), hero);
  const reading = next?.kind === "reading" ? next.hunt : undefined;
  const [ending, setEnding] = useState<Awaited<ReturnType<typeof readHuntEnding>>>();
  const [attempt, setAttempt] = useState(0);
  const hunt = reading && ending?.hunt === reading ? ending : next;
  useEffect(() => {
    if (hunt) followed.set(hero.serial, hunt);
    else followed.delete(hero.serial);
  }, [hero.serial, hunt]);
  useEffect(() => {
    if (!reading) return;
    let live = true;
    let retry: ReturnType<typeof setTimeout> | undefined;
    void readHuntEnding(world, reading).catch(() => undefined).then((result) => {
      if (!live) return;
      if (result) setEnding(result);
      else retry = setTimeout(() => setAttempt((n) => n + 1), RETRY_MS);
    });
    return () => { live = false; clearTimeout(retry); };
  }, [world, reading, attempt]);
  if (hunt) return <HuntCard key={`${hero.serial}:${nonceOf(hunt.hunt.hunter)}`} hunt={hunt} />;
  if (!entry) return null;
  return (
    <section className="card hunt-session" aria-labelledby="hunt-entry-title">
      <h2 id="hunt-entry-title">Your hunt</h2>
      {entry.kind === "refused"
        ? <p className="status-line" role="alert"><span className="dot bad" />{entry.reason}. Nothing was spent.</p>
        : <p className="status-line" role="status"><span className="dot wait" />{entry.kind === "signing" ? "Signing…" : "Sent. The hunt shows here once the ledger has it."}</p>}
    </section>
  );
}

function HuntCard({ hunt }: { hunt: Hunt }) {
  // A fight first seen already settled shows whole; one seen waiting plays out.
  const [play] = useState(() => hunt.kind !== "settled");
  const now = useNow();
  const t = hunt.hunt;
  const beacon = useBeacon(t.round, now, hunt.kind !== "freed");
  const seed = hunt.kind === "settled" ? hunt.outcome.seed : beacon?.sig && huntSeed(beacon.sig, t.hunter.state.sessionId as Uint8Array);
  const link = seed && fightOf(t, seed);
  const reading = hunt.kind === "reading" && <p className="status-line" role="status"><span className="dot wait" />Reading the hunt result…</p>;
  return (
    <section className="card hunt-session" aria-labelledby="hunt-session-title">
      <h2 id="hunt-session-title">{hunt.kind === "running" ? "Hunting" : "Hunt"} in the {ELEMENTS[t.element]} zone, depth {t.depth}</h2>
      <p className="muted">{t.version}</p>
      {hunt.kind === "freed" ? (
        <p className="status-line hunt-result" data-testid="hunt-result">
          <span className="dot info" />
          Freed at the deadline: nobody settled this hunt by {clock(t.hunter.state.sessionExpiry as bigint)}, so it ended with nothing gained. The {HUNT_ENERGY.toString()} energy stays spent.
        </p>
      ) : link ? (
        <FightLog link={link} play={play}>
          {hunt.kind === "settled"
            ? <Settled t={t} outcome={hunt.outcome} sig={beacon?.sig} link={link} />
            : reading || <p className="status-line" role="status"><span className="dot wait" />Settling. The result needs no signature; this page sends it to the ledger.</p>}
        </FightLog>
      ) : reading || <Waiting t={t} now={now} error={beacon?.error} />}
    </section>
  );
}

function Waiting({ t, now, error }: { t: Tracked; now: number; error: string | undefined }) {
  const due = dueAt(t.round), start = Number(t.hunter.state.sessionStart);
  const left = due - now, late = -left > BEACON_DELAY + LATE;
  const filled = Math.min(100, Math.max(0, (100 * (now - start)) / Math.max(1, due - start)));
  return (
    <>
      <p className="status-line" role="status">
        <span className="dot wait" />
        {left > 0 ? `Waiting for drand round ${t.round}: in ${left} s`
          : late ? `Waiting for drand round ${t.round}: late by ${-left} s` : `Drand round ${t.round} is drawn. Fetching it…`}
      </p>
      <div className="round-track" aria-hidden="true"><i style={{ width: `${filled}%` }} /></div>
      {error && late && <p className="muted">{error}. Trying again.</p>}
      <p className="muted">That public round decides the fight, so nobody can pick the outcome.</p>
    </>
  );
}

function FightLog({ link, play, children }: { link: FightLink; play: boolean; children: ReactNode }) {
  const path = fightPath(link);
  const { lines, verdict } = useMemo(() => {
    const r = replay(link);
    return { lines: r.rounds.flatMap((round) => round.lines.map((line) => ({ round: round.round, line }))), verdict: r.verdict };
  }, [path]);
  const [still] = useState(() => !play || matchMedia("(prefers-reduced-motion: reduce)").matches);
  const [shown, setShown] = useState(still ? lines.length : 0);
  useEffect(() => {
    if (shown >= lines.length) return;
    const t = setTimeout(() => setShown(shown + 1), shown ? PACE[lines[shown - 1]!.line.kind] : 0);
    return () => clearTimeout(t);
  }, [shown, lines]);
  const done = shown >= lines.length;
  return (
    <>
      <ol className="hunt-log" role="log" aria-label="The fight" aria-live="polite">
        {lines.slice(0, shown).map(({ round, line }, i) => <li key={i}><span className="hud">Round {round + 1}</span><span>{line.text}</span></li>)}
      </ol>
      {done && <><p className="hunt-verdict">{verdict}</p>{children}</>}
    </>
  );
}

function Settled({ t, outcome, sig, link }: { t: Tracked; outcome: Outcome; sig: Uint8Array | undefined; link: FightLink }) {
  return (
    <>
      <p className={`status-line hunt-result ${outcome.won ? "won" : "lost"}`} data-testid="hunt-result">
        <span className={`dot ${outcome.won ? "ok" : "bad"}`} />
        {outcome.won ? `Won. ${sats(CARRIER)} and ${outcome.reward} TROPHY went to your wallet.` : `Lost. ${HUNT_ENERGY} energy spent, nothing else.`}
      </p>
      <div className="btn-row"><a className="btn" href={`#${fightPath(link)}`}>Replay the fight</a></div>
      {sig ? <Proof round={t.round} checks={proofOf(t, outcome, sig)} />
        : <p className="status-line" role="status"><span className="dot wait" />Fetching drand round {t.round} to check the outcome…</p>}
    </>
  );
}

function Proof({ round, checks }: { round: number; checks: readonly Check[] }) {
  const passed = checks.every((c) => c.ok !== false);
  return (
    <>
      <p className={`status-line verdict ${passed ? "pass" : "fail"}`} role="status" data-testid="verdict">
        <span className={`dot ${passed ? "ok" : "bad"}`} />
        {passed ? `Verified: drand round ${round} decided this hunt, and the ledger holds that outcome.` : `Failed: the outcome on the ledger is not the one drand round ${round} decides.`}
      </p>
      <details className="hunt-proof">
        <summary>How your browser checked it</summary>
        <ol className="checks">
          {checks.map((c) => (
            <li key={c.label}>
              <span className={`dot ${c.ok === false ? "bad" : c.ok ? "ok" : "info"}`} />
              <span>{c.label}{c.ok !== null && <b>{c.ok ? " yes" : " no"}</b>}</span>
              <code className="mono hexv">{c.value}</code>
            </li>
          ))}
        </ol>
      </details>
    </>
  );
}
