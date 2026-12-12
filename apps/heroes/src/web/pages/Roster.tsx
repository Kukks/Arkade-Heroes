import { Mode } from "@arkade/packet-state";
import { useState } from "react";
import { levelOf } from "../../engine/fight.ts";
import { elementOf, ELEMENTS } from "../../engine/genome.ts";
import { ENERGY_CAP, energyAt } from "../../world/kernel.ts";
import type { Hero } from "../../world/ledger.ts";
import { Creature } from "../render/Creature.tsx";
import { FRAMES, lookForGenome } from "../render/foundry/appearance.ts";
import { chime, Icon, Sparks } from "../ui/GameHud.tsx";
import { ShareButton } from "../ui/ShareButton.tsx";
import { NO_LANE, roundOf } from "../game.ts";
import { rosterForms } from "../forms.ts";
import { nextAction } from "../modules.ts";
import { Move } from "../panels/Move.tsx";
import { go, sats, useGame, useNow, useSnapshot } from "../state.ts";
import { HeroCard, serialLabel } from "../ui/HeroCard.tsx";
import { EggSprite } from "../ui/Incubation.tsx";
import { Offers, genomeOf } from "./Summon.tsx";
import "./Roster.css";

function Spotlight({ heroes, now }: { heroes: readonly Hero[]; now: number }) {
  const [picked, setPicked] = useState<bigint>();
  const game = useGame();
  const index = Math.max(0, heroes.findIndex(h => h.serial === picked));
  const hero = heroes[index]!;
  const genome = genomeOf(hero);
  const label = serialLabel(hero.serial);
  const link = `#/hero/${hero.serial}`;
  const state = nextAction(game.world, hero, now);
  const move = (offset: number) => {
    chime("pick");
    setPicked(heroes[(index + offset + heroes.length) % heroes.length]!.serial);
  };
  return <section className="spotlight" aria-label="Featured hero">
    <Sparks />
    <div className="spotlight-art">
      {heroes.length > 1 && <button aria-label="Previous hero" onClick={() => move(-1)}>‹</button>}
      <a href={link} key={link} aria-label={`Inspect ${label}`}>{genome ? <Creature genome={genome} transparent /> : <EggSprite />}</a>
      {heroes.length > 1 && <button aria-label="Next hero" onClick={() => move(1)}>›</button>}
    </div>
    <div className="spotlight-copy">
      <span className="hud">{genome ? `${ELEMENTS[elementOf(genome)]} · Level ${levelOf(hero.state.xp as bigint)}` : "Hatchery"} · {label}</span>
      <h2 aria-live="polite">{genome ? FRAMES[lookForGenome(genome).frame]!.name : "Mystery egg"}</h2>
      <p className="status-line"><span className={`dot ${state.tone}`} />{state.text}
        {genome && <span> · {String(energyAt(hero.state, now))}/{String(ENERGY_CAP)} energy</span>}
      </p>
      <div className="btn-row">
        {hero.state.mode === Mode.IDLE ? <>
          <a className="btn primary" href={`#/hunt?hero=${hero.serial}`}>Go hunting</a>
          <a className="btn" href={`#/arena?hero=${hero.serial}`}>Duel</a>
          <a className="btn" href={link}>View hero</a>
        </> : <a className="btn primary" href={link}>{genome ? "Resume session" : "Watch the egg"}</a>}
      </div>
      {genome && <div className="spotlight-links">
        <a href={link + "?panel=record"}>Mastery</a>
        <a href={`#/compare/${hero.serial}`}>Compare</a>
        <ShareButton href={link} title={`Hero ${label} · Arkade Heroes`} label="Share" className="roster-share" />
      </div>}
    </div>
  </section>;
}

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
          {snap.loaded && snap.heroes.length > 0
            ? <a className="btn ghost" href="#/collection"><Icon name="book" />Form book · {rosterForms(snap.heroes).size}/{FRAMES.length}</a>
            : <a className="btn ghost" href="#/gallery">Hero gallery</a>}
          <a className="btn primary" href="#/play"><Icon name="play" />Explore world</a>
          {snap.heroes.length > 0 && <a className="btn ghost" href="#/summon">Summon a hero</a>}
        </div>
      </header>
      <Offers />
      {!snap.loaded ? <p className="status-line"><span className="dot wait" />Reading the ledger…</p>
        : snap.heroes.length === 0 ? (
          <section className="roster-sanctuary">
            <Sparks />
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
              <a className="btn" href="#/trials">Play free trials</a>
            </div>
          </section>
        ) : (
          <>
          <Spotlight heroes={snap.heroes} now={now} />
          <div className="collection-bar"><h2>Collection · {snap.heroes.length}</h2>
            <span>{new Set(snap.heroes.flatMap(h => {
              const genome = genomeOf(h);
              return genome ? [elementOf(genome)] : [];
            })).size}/{ELEMENTS.length} elements</span>
          </div>
          <div className="grid cols roster-grid" data-testid="roster">
            {snap.heroes.map((h) => (
              <div key={h.serial.toString()} className="roster-item">
                <HeroCard serial={h.serial} generation={Number(h.sheet.generation)} genome={genomeOf(h)} round={roundOf(h)}
                  onOpen={() => go(`/hero/${h.serial}`)} problem={snap.problems.get(h.serial)} next={nextAction(game.world, h, now)} compact />
              </div>
            ))}
          </div>
          </>
        )}
      {showMoves && <Move />}
    </>
  );
}
