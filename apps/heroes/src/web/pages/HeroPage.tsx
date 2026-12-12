import { useEffect, useState, type CSSProperties } from "react";
import { ELEMENTS, elementOf } from "../../engine/genome.ts";
import { K, levelOf } from "../../engine/fight.ts";
import { rarity } from "../../engine/traits.ts";
import { ENERGY_CAP, XP_PER_ENERGY, energyAt } from "../../world/kernel.ts";
import { HUNT_ENERGY } from "../../world/wilds.ts";
import { dueAt, isEgg, roundOf } from "../game.ts";
import { nextAction, sessionOf } from "../modules.ts";
import { Bag } from "../panels/Bag.tsx";
import { DeathSession } from "../panels/DeathSession.tsx";
import { DuelSession } from "../panels/DuelSession.tsx";
import { Give } from "../panels/Give.tsx";
import { RecordPanel } from "../panels/Record.tsx";
import { HuntSession } from "../panels/HuntSession.tsx";
import { Purse } from "../panels/Purse.tsx";
import { Retire } from "../panels/Retire.tsx";
import { Revoke } from "../panels/Revoke.tsx";
import { useGame, useNow, useSnapshot } from "../state.ts";
import { MasteryView, useMastery } from "../ui/Mastery.tsx";
import type { Hero } from "../../world/ledger.ts";
import { ShareButton } from "../ui/ShareButton.tsx";
import { FRAMES, lookForGenome } from "../render/foundry/appearance.ts";
import { EggSprite, HatchPortrait } from "../ui/Incubation.tsx";
import { Problem, serialLabel, tierName } from "../ui/HeroCard.tsx";
import { PracticeCard } from "../ui/PracticeCard.tsx";
import { when } from "./breed.ts";
import { PublicHero } from "./PublicHero.tsx";
import { EggClock } from "./Summon.tsx";
import "./HeroPage.css";

function Goals({ hero }: { hero: Hero }) {
  const { world } = useGame();
  const read = useMastery(world, hero.serial, hero);
  return <MasteryView world={world} serial={hero.serial} hero={hero} read={read} owned />;
}

const PANELS = [["play", "Play"], ["kit", "Kit"], ["record", "Record"], ["manage", "Manage"]] as const;

export function HeroPage({ serial, panel, item }: { serial: bigint; panel: string | null; item?: string | null }) {
  const game = useGame();
  const snap = useSnapshot(game);
  const now = useNow();
  const [sawEgg, setSawEgg] = useState(false);
  const hero = snap.heroes.find((h) => h.serial === serial);
  const found = hero !== undefined;
  const egg = found && isEgg(hero);
  const tab = panel === "close-listing" ? "manage" : PANELS.find(([id]) => id === panel)?.[0] ?? "play";
  const practice = panel === "practice";

  useEffect(() => {
    if (egg) setSawEgg(true);
  }, [egg]);
  useEffect(() => {
    if (panel === "close-listing" && found && !egg) document.getElementById("revoke-title")?.scrollIntoView({ block: "center" });
  }, [panel, egg, found]);
  if (!hero) return <PublicHero world={game.world} serial={serial} program={game.player.program} />;
  if (egg) {
    const round = roundOf(hero);
    return (
      <div className="hero-page">
        <a className="hero-back" href="#/">‹ Roster</a>
        <section className="hero-stage egg-stage">
          <div className="hero-portrait"><EggSprite phase={dueAt(round) > now ? "waiting" : "hatching"} /></div>
          <div className="hero-readout">
            <h1>Egg {serialLabel(serial)}</h1>
            <EggClock hero={hero} />
            <p className="muted">Its genome is drawn from drand round <b>{round}</b>.</p>
            <p className="hero-family-link"><a className="btn ghost" href={`#/family/${serial}`}>View family tree</a></p>
          </div>
        </section>
      </div>
    );
  }
  const genome = hero.sheet.genome as Uint8Array;
  const generation = Number(hero.sheet.generation);
  const r = rarity(genome);
  const problem = snap.problems.get(serial);
  const session = sessionOf(game.world, hero);
  const status = nextAction(game.world, hero, now);
  const xp = hero.state.xp as bigint;
  const level = levelOf(xp);
  const floor = level * level * K.LEVEL_DIV;
  const target = (level + 1) ** 2 * K.LEVEL_DIV;
  const energy = energyAt(hero.state, now);
  const breedsLeft = hero.state.breedsLeft as bigint;
  const fertileAt = hero.state.fertileAt as bigint;
  const breedingHref = `#/breed?hero=${serial}`;
  const challengeHref = `#/arena?hero=${serial}`;
  const href = (id: string) => `#/hero/${serial}${id === "play" ? "" : `?panel=${id}`}`;
  return (
    <div className="hero-page" data-panel={tab}>
      <a className="hero-back" href="#/">‹ Roster</a>
      <section className="hero-stage" style={{ "--hero-color": `var(--r-${tierName(r.tier).toLowerCase()})` } as CSSProperties}>
        <div className="hero-portrait">
          <HatchPortrait genome={genome} label={`Hero ${serialLabel(serial)}`} reveal={sawEgg} />
        </div>
        <div className="hero-readout">
          <div className="hero-heading">
            <h1>Hero {serialLabel(serial)}</h1>
            <span className={`tier tag-${tierName(r.tier).toLowerCase()}`}>{tierName(r.tier)}</span>
          </div>
          <p className="hero-identity">{FRAMES[lookForGenome(genome).frame]!.name} · {ELEMENTS[elementOf(genome)]} <span>Generation {generation}</span></p>
          <div className="hero-meters">
            <div className="xp-gauge"><span>Level</span><b>{level}</b>
              <progress max={target - floor} value={level === K.LEVEL_CAP ? target - floor : Number(xp) - floor} aria-label="Level progress" />
              <small>{xp.toLocaleString("en-US")} XP · {level === K.LEVEL_CAP ? "Max level" : `${target - Number(xp)} to go`}</small>
            </div>
            <div className="energy-gauge">
              <span>Energy</span><b>{String(energy)} <small>/ {String(ENERGY_CAP)}</small></b>
              <progress max={Number(ENERGY_CAP)} value={Number(energy)} aria-label="Energy" />
            </div>
          </div>
          <p className="status-line"><span className={`dot ${status.tone}`} />{status.text}</p>
          {problem && <Problem text={problem} />}
          <div className="btn-row hero-social"><a className="btn sm" href={`#/family/${serial}`}>Lineage</a><a className="btn sm" href={`#/compare/${serial}`}>Compare</a><ShareButton href={href("record")} label="Share hero" title={`Hero ${serialLabel(serial)} · Arkade Heroes`}/></div>
        </div>
      </section>
      <nav className="hero-nav" aria-label="Hero sections">
        {PANELS.map(([id, label]) => <a key={id} href={href(id)} aria-current={tab === id ? "page" : undefined}>{label}</a>)}
      </nav>
      {tab === "play" && <div className="hero-section">
        {session && !session.module && <p className="status-line" role="status">In a session. This page does not know its rules.</p>}
        {!practice && !session && (
          <>
            <Goals hero={hero} />
            <div className="hero-core">
              <section className="hero-core-card hero-core-breeding" aria-labelledby="hero-breeding-title">
                <div className="hero-core-copy">
                  <h2 id="hero-breeding-title">Breeding</h2>
                  <p>{breedsLeft === 0n ? "All breeding uses spent." : `${breedsLeft} ${breedsLeft === 1n ? "use" : "uses"} left.`}</p>
                  {breedsLeft > 0n && fertileAt > BigInt(now) && <p>Resting until {when(fertileAt)}.</p>}
                </div>
                <EggSprite />
                {breedsLeft > 0n && (
                  <div className="hero-core-actions">
                    <a className="btn primary" href={breedingHref}>Choose a partner</a>
                    <a className="btn ghost" href={`${breedingHref}&tab=stud`}>Offer as stud</a>
                  </div>
                )}
              </section>
              <section className="hero-core-card hero-core-arena" aria-labelledby="hero-arena-title">
                <div className="hero-core-copy">
                  <h2 id="hero-arena-title">Arena</h2>
                  <p>Post or accept a duel with this hero.</p>
                </div>
                <span className="hero-core-blades" aria-hidden="true" />
                <div className="hero-core-actions">
                  <a className="btn primary" href={challengeHref}>Challenge a player</a>
                </div>
              </section>
            </div>
            <nav className="hero-side-play" aria-label="Solo activities">
              <a className="hero-side-link" href={`#/hunt?hero=${serial}`} aria-labelledby="hero-hunt-action" aria-describedby="hero-hunt-cost">
                <b id="hero-hunt-action">Choose a hunt</b>
                <span id="hero-hunt-cost">+{String(HUNT_ENERGY * XP_PER_ENERGY)} XP for {String(HUNT_ENERGY)} energy</span>
              </a>
              <a className="hero-side-link" href={href("practice")} aria-labelledby="hero-practice-action" aria-describedby="hero-practice-cost">
                <b id="hero-practice-action">Practice fight</b>
                <span id="hero-practice-cost">Free fight against a wild creature</span>
              </a>
            </nav>
          </>
        )}
        {practice && <PracticeCard genome={genome} xp={xp} />}
        {(!session || session.module === "hunt") && <HuntSession hero={hero} />}
        {(!session || session.module === "duel") && <DuelSession hero={hero} />}
        {(!session || session.module === "deathMatch") && <DeathSession hero={hero} />}
        {practice && <p className="hero-play-link"><a href={href("play")}>Back to Play</a></p>}
      </div>}
      {tab === "kit" && <div className="hero-section">
        <Bag hero={hero} item={item ?? null} />
        <Purse hero={hero} />
      </div>}
      {tab === "record" && <div className="hero-section hero-record">
        <RecordPanel hero={hero} world={game.world} owned />
      </div>}
      {tab === "manage" && <div className="hero-section">
        <Give hero={hero} />
        <Revoke hero={hero} />
        <Retire hero={hero} />
      </div>}
    </div>
  );
}
