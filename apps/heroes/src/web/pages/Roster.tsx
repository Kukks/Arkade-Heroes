import { NO_LANE, roundOf } from "../game.ts";
import { nextAction } from "../modules.ts";
import { Move } from "../panels/Move.tsx";
import { go, sats, useGame, useNow, useSnapshot } from "../state.ts";
import { HeroCard } from "../ui/HeroCard.tsx";
import { EggSprite } from "../ui/Incubation.tsx";
import { Offers, genomeOf } from "./Summon.tsx";
import "./Roster.css";

export function Roster({ showMoves }: { showMoves: boolean }) {
  const game = useGame();
  const snap = useSnapshot(game);
  const now = useNow();
  const canPay = snap.balance !== null && snap.balance >= Number(game.cost);

  return (
    <>
      <header className="page-head roster-head">
        <h1>Your heroes</h1>
        <div className="btn-row roster-actions">
          <a className="btn ghost" href="#/gallery">Hero gallery</a>
          {snap.heroes.length > 0 && <a className="btn ghost" href="#/summon">Summon a hero</a>}
        </div>
      </header>
      <Offers />
      {!snap.loaded ? <p className="status-line"><span className="dot wait" />Reading the ledger…</p>
        : snap.heroes.length === 0 ? (
          <section className="roster-sanctuary">
            <div className="sanctuary-art" aria-hidden="true"><EggSprite /></div>
            <h2>No heroes yet</h2>
            {game.cost === undefined ? <p className="muted">{game.noLane(NO_LANE)}</p>
              : canPay
              ? <p className="muted">Summon an egg for {sats(game.cost)} and watch it hatch.</p>
              : <p className="muted">A summon costs {sats(game.cost)}. Add sats to your wallet first.</p>}
            <div className="btn-row">
              {game.cost === undefined
                ? <a className="btn" href="#/summon">Open hatchery</a>
                : canPay
                ? <button type="button" className="btn primary" onClick={() => go("/summon")}>Summon a hero</button>
                : <button type="button" className="btn primary" onClick={() => go("/wallet")}>Go to your wallet</button>}
            </div>
          </section>
        ) : (
          <div className="grid cols roster-grid" data-testid="roster">
            {snap.heroes.map((h) => (
              <div key={h.serial.toString()} className="roster-item">
                <HeroCard serial={h.serial} generation={Number(h.sheet.generation)} genome={genomeOf(h)} round={roundOf(h)}
                  onOpen={() => go(`/hero/${h.serial}`)} problem={snap.problems.get(h.serial)} next={nextAction(game.world, h, now)} compact />
              </div>
            ))}
          </div>
        )}
      {showMoves && <Move />}
    </>
  );
}
