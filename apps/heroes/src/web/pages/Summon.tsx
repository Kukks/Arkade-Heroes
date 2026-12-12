import { Fragment, useEffect, useRef, useState } from "react";
import { ELEMENTS, GENOME_BYTES, Locus, elementOf } from "../../engine/genome.ts";
import { rarity } from "../../engine/traits.ts";
import { CARRIER } from "../../world/kernel.ts";
import type { Coin, Hero } from "../../world/ledger.ts";
import { NO_LANE, dueAt, isEgg, roundOf } from "../game.ts";
import { rosterForms } from "../forms.ts";
import { genomeOf } from "../hero-genome.ts";
import { plain } from "../plain.ts";
import { go, sats, useGame, useNow, useSnapshot } from "../state.ts";
import { Creature } from "../render/Creature.tsx";
import { CRESTS, FRAMES, MANTLES, availablePieceCount, lookForGenome } from "../render/foundry/appearance.ts";
import { Problem, serialLabel, tierName } from "../ui/HeroCard.tsx";
import { EggSprite, HatchPortrait } from "../ui/Incubation.tsx";
import { ShareButton } from "../ui/ShareButton.tsx";
import "./Summon.css";

export { genomeOf };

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

export function Incubating({ hero, parents }: { hero: Hero; parents?: boolean }) {
  const round = roundOf(hero);
  const phase = dueAt(round) > useNow() ? "waiting" : "hatching";
  return (
    <section className="incubation" data-testid={parents ? "bred-egg" : undefined}>
      <div className="incubation-field"><EggSprite phase={phase} /></div>
      <div className="incubation-copy">
        <h2>Egg {serialLabel(hero.serial)}</h2>
        <EggClock hero={hero} />
        <p className="muted">
          {parents && <>From {serialLabel(hero.sheet.dam as bigint)} and {serialLabel(hero.sheet.sire as bigint)}. </>}
          Your egg waits for drand round {round}.
        </p>
        <a href={`#/hero/${hero.serial}`}>Open this egg</a>
      </div>
    </section>
  );
}

export function HatchResult({ hero, bred, onAgain }: { hero: Hero; bred?: boolean; onAgain?: (() => void) | undefined }) {
  const { heroes } = useSnapshot(useGame());
  const forms = rosterForms(heroes);
  const genome = hero.sheet.genome as Uint8Array;
  const label = `Hero ${serialLabel(hero.serial)}`;
  const tier = tierName(rarity(genome).tier);
  const { frame, crest, mantle } = lookForGenome(genome);
  const name = FRAMES[frame]!.name;
  return (
    <section className="incubation" data-testid={bred ? "bred-hatched" : undefined}>
      <div className="incubation-field"><HatchPortrait genome={genome} label={label} reveal /></div>
      <div className="incubation-copy">
        <div className="incubation-facts">
          <p className="status-line" role="status"><span className="dot ok" />Hatched.</p>
          <span className={`tier tag-${tier.toLowerCase()}`}>{tier}</span>
        </div>
        <h2>{name}</h2>
        <p>{label} · Generation {String(hero.sheet.generation)} · {ELEMENTS[elementOf(genome)]}</p>
        <p className="muted">{MANTLES[mantle]!.name} · {CRESTS[crest]!.name}</p>
        <div className="btn-row">
          <button type="button" className="btn primary" onClick={() => go(`/hero/${hero.serial}`)}>Open this hero</button>
          <ShareButton href={`#/hero/${hero.serial}`} label="Share hatch" className="btn ghost"
            title={`Arkade Heroes · ${name} ${serialLabel(hero.serial)}`} text={`Meet my newest hero, ${name} ${serialLabel(hero.serial)}!`} />
        </div>
        <div className="incubation-lineage">
          <a href={`#/collection?hero=${hero.serial}`}>Form book · {forms.size}/{FRAMES.length}</a>
          <a href={`#/hunt?hero=${hero.serial}`}>Go hunting</a>
          {bred && <a href={`#/family/${hero.serial}`}>Family tree</a>}
          {onAgain && <button type="button" onClick={onAgain}>Summon another hero</button>}
        </div>
      </div>
    </section>
  );
}

const founders = FRAMES.slice(0, availablePieceCount(0)).map((frame, i) => {
  const genome = new Uint8Array(GENOME_BYTES);
  for (const locus of [Locus.BODY, Locus.PATTERN, Locus.CREST]) genome[2 * locus] = i;
  return { ...frame, genome };
});

function FounderCollection({ heroes }: { heroes: readonly Hero[] }) {
  const roll = useRef<HTMLDivElement>(null);
  const owned = new Map<number, Hero>();
  for (const hero of heroes) {
    const genome = genomeOf(hero);
    if (genome && hero.sheet.generation === 0n) owned.set(lookForGenome(genome).frame, hero);
  }
  const [selected, setSelected] = useState(() => owned.keys().next().value ?? 0);
  useEffect(() => {
    const row = roll.current;
    const tile = row?.children[selected];
    if (!row || !(tile instanceof HTMLElement)) return;
    if (tile.offsetLeft < row.scrollLeft) row.scrollLeft = tile.offsetLeft;
    const end = tile.offsetLeft + tile.offsetWidth;
    if (end > row.scrollLeft + row.clientWidth) row.scrollLeft = end - row.clientWidth;
  }, [selected]);
  const hero = owned.get(selected);
  const frame = founders[selected]!;
  return (
    <section className="founder-album" aria-labelledby="founder-title">
      <header>
        <h2 id="founder-title">Founder frames</h2>
        <span className="mono">{owned.size} / {founders.length} in roster</span>
        <a href="#/gallery">Hero gallery</a>
      </header>
      <p className="muted">Browse generation 0 bodies. Each egg draws its own look at hatch.</p>
      <div ref={roll} className="founder-roll" role="group" aria-label="Preview founder frames">
        {founders.map(({ name, genome }, i) => (
          <button key={i} type="button" aria-label={`${name}${owned.has(i) ? ", in roster" : ""}`} aria-pressed={i === selected}
            title={name} onClick={() => setSelected(i)}>
            <Creature genome={genome} transparent />
            {owned.has(i) && <span aria-hidden="true">✓</span>}
          </button>
        ))}
      </div>
      <div className="founder-controls">
        <button type="button" className="btn ghost" aria-label="Previous founder frame" onClick={() => setSelected((selected + founders.length - 1) % founders.length)}>‹</button>
        <button type="button" className="btn ghost" aria-label="Next founder frame" onClick={() => setSelected((selected + 1) % founders.length)}>›</button>
        <div className="founder-detail" aria-live="polite">
          <strong>{frame.name}</strong>
          <span>{frame.description}</span>
          {hero && <a href={`#/hero/${hero.serial}`}>View {serialLabel(hero.serial)}</a>}
        </div>
      </div>
    </section>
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
  const showOffers = snap.offers.length > 0 || snap.unlisted.length > 0;
  const reviewing = hatched.length > 0 && !inFlight && lane !== undefined;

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
      <header className="page-head hatchery-head"><h1>Summon</h1><a href="#/breed">Breed heroes</a></header>
      {eggs.map((h) => <Incubating key={String(h.serial)} hero={h} />)}
      {hatched.map((h, i) => <HatchResult key={String(h.serial)} hero={h} onAgain={reviewing && i === hatched.length - 1 ? () => setSeen(new Set()) : undefined} />)}
      {!reviewing && (!inFlight || (eggs.length === 0 && (paying || showOffers))) && (
        <section className="incubation">
          <div className="incubation-field"><EggSprite phase={inFlight ? "waiting" : "preview"} /></div>
          <div className="incubation-copy">
            <p className="hud">Generation 0</p>
            <h2>{inFlight ? "Summoning your egg" : "Summon a hero"}</h2>
            {paying && snap.unlisted.length === 0 && <p className="status-line" role="status"><span className="dot wait" />Paying…</p>}
            <Offers />
            {error && <p className="status-line" role="alert"><span className="dot bad" />{error}</p>}
            {!inFlight && lane && cost !== undefined && (
              <>
                <p className="muted">A public draw gives your founder its mix of common traits. Breed heroes to unlock rarer traits.</p>
                <div className="kv">
                  <div><span>Summon fee</span><b className="mono">{sats(lane.price)}</b></div>
                  <div><span>Kept in the hero</span><b className="mono">{sats(CARRIER)}</b></div>
                  <div><span>Total</span><b className="mono incubation-cost" data-testid="total">{sats(cost)}</b></div>
                </div>
                <div className="btn-row">
                  {canPay
                    ? <button type="button" className="btn primary" onClick={() => void pay()}>Pay {sats(cost)}</button>
                    : <><p className="muted">{snap.balance === null ? "Reading your balance…" : `Add ${sats(cost - BigInt(snap.balance))} to summon.`}</p><button type="button" className="btn primary" onClick={() => go("/wallet")}>Go to your wallet</button></>}
                </div>
              </>
            )}
            {!inFlight && !lane && <p className="muted">{snap.halted ?? game.noLane(NO_LANE)}</p>}
          </div>
        </section>
      )}
      {(eggs.length > 0 || reviewing) && showOffers && <Offers />}
      {game.world.manifest.lanes.filter((l) => game.closed.has(l.id)).map((l) => (
        <p key={l.id.toString()} className="status-line" role="status">
          <span className="dot bad" />The {sats(l.price)} lane is closed: it summons no more heroes.
        </p>
      ))}
      {snap.loaded && !inFlight && <FounderCollection heroes={snap.heroes} />}
    </>
  );
}
