import { useEffect, useState, type CSSProperties } from "react";
import { levelOf } from "../../engine/fight.ts";
import { ELEMENTS, elementOf } from "../../engine/genome.ts";
import { rarity } from "../../engine/traits.ts";
import { fateOf, type Fate } from "../../world/graves.ts";
import { publicHeroBySerial } from "../../world/heroes.ts";
import type { Hero } from "../../world/ledger.ts";
import type { World } from "../../world/world.ts";
import { isEgg, roundOf } from "../game.ts";
import { RecordPanel } from "../panels/Record.tsx";
import { plain } from "../plain.ts";
import { ShareButton } from "../ui/ShareButton.tsx";
import { serialLabel, tierName } from "../ui/HeroCard.tsx";
import { EggSprite, HatchPortrait } from "../ui/Incubation.tsx";
import { APART, GraveRecord, leftTheWorld } from "./Grave.tsx";
import "./HeroPage.css";

type Reading = { hero: Hero } | { fate: Fate | undefined } | { error: string };

async function readRecord(world: World, serial: bigint): Promise<Reading> {
  const hero = await publicHeroBySerial(world, serial);
  return hero ? { hero } : { fate: await fateOf(world, serial) };
}

export function PublicHero({ world, serial, program }: { world: World; serial: bigint; program?: Uint8Array }) {
  const [reading, setReading] = useState<Reading | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    setReading(null);
    readRecord(world, serial).then(
      (record) => { if (active) setReading(record); },
      (e: unknown) => { if (active) setReading({ error: plain("Could not read this hero", e) }); },
    );
    return () => { active = false; };
  }, [world, serial, attempt]);

  const label = serialLabel(serial);
  const fate = reading && "fate" in reading ? reading.fate : undefined;
  if (fate && leftTheWorld(fate)) return <GraveRecord fate={fate} serial={serial} program={program} />;
  const hero = reading && "hero" in reading ? reading.hero : fate?.last;
  if (!hero) {
    return (
      <section className="card">
        <h1>Hero {label}</h1>
        {!reading ? <p role="status" className="status-line"><span className="dot wait" />Reading the ledger…</p> : (
          <>
            {"error" in reading
              ? <p role="alert" className="status-line"><span className="dot bad" />{reading.error}</p>
              : <p className="muted" role="status">This hero’s record is currently unavailable.</p>}
            <button type="button" className="btn" onClick={() => setAttempt((n) => n + 1)}>Try again</button>
          </>
        )}
      </section>
    );
  }
  const generation = Number(hero.sheet.generation);
  const genome = isEgg(hero) ? null : hero.sheet.genome as Uint8Array;
  const tier = genome && tierName(rarity(genome).tier);
  const xp = hero.state.xp as bigint;
  const status = fate?.kind === "lapsed" || fate?.kind === "frozen" ? APART[fate.kind]
    : hero.coin.isSwept ? "Unavailable for play" : undefined;
  return (
    <div className="hero-page" data-panel="record" data-testid="public-hero">
      {program && <a className="hero-back" href="#/">‹ Roster</a>}
      <section className="hero-stage" style={tier ? { "--hero-color": `var(--r-${tier.toLowerCase()})` } as CSSProperties : undefined}>
        <div className="hero-portrait">
          {genome ? <HatchPortrait genome={genome} label={`Hero ${label}`} /> : <EggSprite />}
        </div>
        <div className="hero-readout">
          <div className="hero-heading">
            <h1>{genome ? "Hero" : "Egg"} {label}</h1>
            {tier && <span className={`tier tag-${tier.toLowerCase()}`}>{tier}</span>}
          </div>
          <p className="hero-identity">{genome && ELEMENTS[elementOf(genome)]} <span>Generation {generation}</span></p>
          {genome ? (
            <div className="hero-meters">
              <div><span>Level</span><b>{levelOf(xp)}</b><small>{xp.toLocaleString("en-US")} XP</small></div>
            </div>
          ) : <p className="muted">Awaiting hatch · drand round {roundOf(hero)}</p>}
          <ShareButton href={`#/hero/${serial}`} title={`Hero ${label} · Arkade Heroes`} label="Share hero" />
          {status && <p className="status-line"><span className="dot info" />{status}</p>}
        </div>
      </section>
      <div className="hero-section hero-record">
        {genome ? <RecordPanel hero={hero} world={world} />
          : <p className="hero-family-link"><a className="btn ghost" href={`#/family/${serial}`}>View family tree</a></p>}
      </div>
    </div>
  );
}
