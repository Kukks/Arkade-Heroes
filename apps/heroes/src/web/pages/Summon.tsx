import { Fragment, useEffect, useState } from "react";
import type { Coin, Hero } from "../../world/ledger.ts";
import { dueAt, isEgg, roundOf } from "../game.ts";
import { plain } from "../plain.ts";
import { go, sats, useGame, useNow, useSnapshot } from "../state.ts";
import { HeroCard, Problem } from "../ui/HeroCard.tsx";

export function genomeOf(h: Hero): Uint8Array | null {
  return isEgg(h) ? null : (h.sheet.genome as Uint8Array);
}

export function EggClock({ hero }: { hero: Hero }) {
  const problem = useSnapshot(useGame()).problems.get(hero.serial);
  const left = dueAt(roundOf(hero)) - useNow();
  return (
    <>
      <p className="hud egg-clock">{left > 0 ? `Hatches in ${left}s` : "Hatching…"}</p>
      {problem && <Problem text={problem} />}
    </>
  );
}

/** Funded offers of mine: being summoned, or given up on with a way to get the sats back. */
export function Offers() {
  const game = useGame();
  const snap = useSnapshot(game);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const takeBack = async (c: Coin) => {
    setBusy(c.txid);
    setError(null);
    try {
      await game.cancel(c);
    } catch (e) {
      setError(`${plain("Could not take your sats back", e)}. Try again in a moment.`);
    } finally {
      setBusy(null);
    }
  };
  if (snap.offers.length === 0 && snap.unlisted.length === 0) return null;
  return (
    <section className="card offers" aria-label="Payments in flight">
      {snap.unlisted.map((txid) => (
        <p key={txid} className="status-line" role="status"><span className="dot wait" />Your payment was sent. It is waiting for the operator to list it.</p>
      ))}
      {snap.offers.map((c) => {
        const summonable = game.summonable(c);
        const acknowledged = game.offerAcknowledged(c);
        return (
          <Fragment key={c.txid}>
            {(summonable || acknowledged) && <p className="status-line" role="status"><span className="dot wait" />Your payment of {sats(c.value)} is in. Summoning…</p>}
            {acknowledged && <p className="muted" role="status">This world's server will finish the summon. You can close this page; your egg will be here when you come back.</p>}
            {!summonable && (
              <div className="stuck">
                <p className="status-line"><span className="dot bad" />{game.offerNotice(c) ?? <>Your payment of {sats(c.value)} could not be used for a summon.</>}</p>
                <button type="button" className="btn" disabled={busy !== null} onClick={() => void takeBack(c)}>
                  {busy === c.txid ? "Sending it back…" : "Take my sats back"}
                </button>
              </div>
            )}
          </Fragment>
        );
      })}
      {error && <p className="status-line" role="alert"><span className="dot bad" />{error}</p>}
    </section>
  );
}

export function Summon() {
  const game = useGame();
  const snap = useSnapshot(game);
  const [paying, setPaying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [seen, setSeen] = useState<ReadonlySet<bigint>>(new Set());
  const eggs = snap.heroes.filter(isEgg);
  const hatched = snap.heroes.filter((h) => !isEgg(h) && seen.has(h.serial));
  const inFlight = paying || game.inFlight(snap);
  const { lane, cost } = game;
  const canPay = snap.balance !== null && snap.balance >= Number(cost);

  useEffect(() => {
    if (eggs.some((h) => !seen.has(h.serial))) setSeen(new Set([...seen, ...eggs.map((h) => h.serial)]));
  }, [eggs, seen]);

  const pay = async () => {
    setPaying(true);
    setError(null);
    try {
      await game.pay();
    } catch (e) {
      setError(plain("The payment did not go through", e));
    } finally {
      setPaying(false);
    }
  };

  return (
    <>
      <header className="page-head"><h1>Summon</h1></header>
      {paying && snap.unlisted.length === 0 && <p className="status-line" role="status"><span className="dot wait" />Paying…</p>}
      <Offers />
      {eggs.length > 0 && (
        <div className="grid cols">
          {eggs.map((h) => (
            <div key={h.serial.toString()} className="roster-item">
              <p className="status-line" role="status"><span className="dot wait" />Your egg waits for drand round {roundOf(h)}.</p>
              <HeroCard serial={h.serial} generation={0} genome={null} round={roundOf(h)} />
              <EggClock hero={h} />
            </div>
          ))}
        </div>
      )}
      {hatched.length > 0 && (
        <div className="grid cols reveal-row">
          {hatched.map((h) => (
            <div key={h.serial.toString()} className="roster-item">
              <p className="status-line" role="status"><span className="dot ok" />Hatched.</p>
              <HeroCard serial={h.serial} generation={Number(h.sheet.generation)} genome={genomeOf(h)} reveal />
              <div className="btn-row"><button type="button" className="btn primary" onClick={() => go(`/hero/${h.serial}`)}>Open this hero</button></div>
            </div>
          ))}
        </div>
      )}
      {game.world.manifest.lanes.filter((l) => game.closed.has(l.id)).map((l) => (
        <p key={l.id.toString()} className="status-line" role="status">
          <span className="dot bad" />The {sats(l.price)} lane is closed: it summons no more heroes.
        </p>
      ))}
      {!inFlight && lane && cost !== undefined && (
        <section className="card narrow">
          <h2>Summon a hero</h2>
          <div className="kv">
            <div><span>Price</span><b className="mono">{sats(lane.price)}</b></div>
            <div><span>Kept in the hero</span><b className="mono">{sats(330)}</b></div>
            <div><span>Total</span><b className="mono" data-testid="total">{sats(cost)}</b></div>
          </div>
          <p className="muted">You get an egg. It hatches from a public drand round about half a minute later.</p>
          {error && <p className="status-line" role="alert"><span className="dot bad" />{error}</p>}
          <div className="btn-row">
            {canPay
              ? <button type="button" className="btn primary" onClick={() => void pay()}>Pay {sats(cost)}</button>
              : <><p className="muted">Your balance does not cover it.</p><button type="button" className="btn" onClick={() => go("/wallet")}>Go to your wallet</button></>}
          </div>
        </section>
      )}
    </>
  );
}
