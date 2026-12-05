import { NO_LANE, roundOf } from "../game.ts";
import { nextAction } from "../modules.ts";
import { Move } from "../panels/Move.tsx";
import { go, sats, useGame, useNow, useSnapshot } from "../state.ts";
import { HeroCard } from "../ui/HeroCard.tsx";
import { Offers, genomeOf } from "./Summon.tsx";

export function Roster({ showMoves }: { showMoves: boolean }) {
  const game = useGame();
  const snap = useSnapshot(game);
  const now = useNow();
  const canPay = snap.balance !== null && snap.balance >= Number(game.cost);

  return (
    <>
      <header className="page-head">
        <h1>Your heroes</h1>
        <span className="chip">{snap.heroes.length} {snap.heroes.length === 1 ? "hero" : "heroes"}</span>
      </header>
      <Offers />
      {showMoves && <Move />}
      {!snap.loaded ? <p className="status-line"><span className="dot wait" />Reading the ledger…</p>
        : snap.heroes.length === 0 ? (
          <section className="card empty">
            <h2>No heroes yet</h2>
            {game.cost === undefined ? <p className="muted">{game.noLane(NO_LANE)}</p>
              : canPay
              ? <p className="muted">A summon costs {sats(game.cost)}. Your egg hatches about half a minute later.</p>
              : <p className="muted">A summon costs {sats(game.cost)}. Add sats to your wallet first.</p>}
            <div className="btn-row">
              {canPay
                ? <button type="button" className="btn primary" onClick={() => go("/summon")}>Summon a hero</button>
                : <button type="button" className="btn primary" onClick={() => go("/wallet")}>Go to your wallet</button>}
            </div>
          </section>
        ) : (
          <div className="grid cols" data-testid="roster">
            {snap.heroes.map((h) => (
              <div key={h.serial.toString()} className="roster-item">
                <HeroCard serial={h.serial} generation={Number(h.sheet.generation)} genome={genomeOf(h)} round={roundOf(h)}
                  onOpen={() => go(`/hero/${h.serial}`)} problem={snap.problems.get(h.serial)} next={nextAction(game.world, h, now)} />
              </div>
            ))}
          </div>
        )}
    </>
  );
}
