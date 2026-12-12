import { useCallback, useEffect, useMemo, useState, type CSSProperties, type FormEvent } from "react";
import { levelOf } from "../../engine/fight.ts";
import { ELEMENTS, elementOf, gen0Genome } from "../../engine/genome.ts";
import { rarity } from "../../engine/traits.ts";
import { fateOf, type Fate } from "../../world/graves.ts";
import { publicHeroBySerial } from "../../world/heroes.ts";
import { BASE } from "../../world/kernel.ts";
import type { Hero } from "../../world/ledger.ts";
import type { World } from "../../world/world.ts";
import { fightPath, PRACTICE_ROUNDS, type FightLink } from "../fight-link.ts";
import { isEgg } from "../game.ts";
import { plain } from "../plain.ts";
import { Creature } from "../render/Creature.tsx";
import { go } from "../state.ts";
import { serialLabel, tierName } from "../ui/HeroCard.tsx";
import { COMBAT_STATS } from "../ui/HeroRecord.tsx";
import { EggSprite } from "../ui/Incubation.tsx";
import { ShareButton } from "../ui/ShareButton.tsx";
import { chime, Sparks } from "../ui/GameHud.tsx";
import { Mastery } from "../ui/Mastery.tsx";
import { BattlePlayer } from "./Fight.tsx";
import { matchupPath, sparKit, sparSide, sparStats, sparWins, SPAR_SAMPLE } from "./spar.ts";
import { SparGear } from "./SparGear.tsx";
import "./CompareHeroes.css";
import "./ArenaStage.css";

export interface CompareRecord {
  readonly hero: Hero;
  readonly fate?: Fate["kind"];
}

type ReadHero = (serial: bigint) => Promise<CompareRecord | undefined>;
type Reading = { record: CompareRecord } | { error: string } | { missing: true };

const EMPTY_ROSTER: readonly Hero[] = [];
const FATE = { buried: "Fallen", retired: "Retired", moved: "Moved worlds", lapsed: "Expired", frozen: "Unrolled" };
const recordPath = (serial: bigint) => `#/hero/${serial}?panel=record`;

function heroSerial(value: string) {
  const raw = value.trim();
  let path = raw;
  if (/^https?:\/\//i.test(raw)) {
    try { path = new URL(raw).hash; }
    catch { return undefined; }
  }
  const digits = /^\d{10,19}$/.test(path) ? path : /^#?\/hero\/(\d{10,19})(?:\?[^#]*)?$/.exec(path)?.[1];
  if (!digits) return undefined;
  const serial = BigInt(digits);
  return serial >= BASE && serial < (1n << 63n) ? serial : undefined;
}

function useComparisonRecord(serial: bigint | undefined, readHero: ReadHero, attempt: number): Reading | undefined {
  const [last, setLast] = useState<{ serial: bigint; readHero: ReadHero; attempt: number; reading: Reading }>();
  useEffect(() => {
    if (serial === undefined) return;
    let active = true;
    const publish = (reading: Reading) => { if (active) setLast({ serial, readHero, attempt, reading }); };
    void readHero(serial).then(
      (record) => publish(record ? { record } : { missing: true }),
      (error: unknown) => publish({ error: plain(`Could not read hero ${serialLabel(serial)}`, error) }),
    );
    return () => { active = false; };
  }, [serial, readHero, attempt]);
  return last && last.serial === serial && last.readHero === readHero && last.attempt === attempt ? last.reading : undefined;
}

function fighterOf(reading: Reading | undefined) {
  const hero = reading && "record" in reading ? reading.record.hero : undefined;
  return hero && !isEgg(hero) ? hero : undefined;
}

function HeroPortrait({ serial, reading, side, onRetry, level }: {
  serial: bigint | undefined;
  reading: Reading | undefined;
  level: number | undefined;
  side: "first" | "second";
  onRetry: () => void;
}) {
  const record = reading && "record" in reading ? reading.record : undefined;
  const hero = record?.hero;
  const genome = hero && !isEgg(hero) ? hero.sheet.genome as Uint8Array : undefined;
  const heading = serial === undefined ? "Second hero" : `${hero && !genome ? "Egg" : "Hero"} ${serialLabel(serial)}`;
  const tier = genome && tierName(rarity(genome).tier);
  const status = record?.fate ? FATE[record.fate] : hero?.coin.isSwept ? "Unavailable for play" : undefined;

  return (
    <article className="arena-fighter" data-side={side}>
      {genome ? <Creature genome={genome} transparent /> : hero ? <EggSprite /> : <span className="arena-blank" aria-hidden="true">{serial === undefined ? "+" : "?"}</span>}
      <div className="compare-identity">
        <h2>{serial === undefined ? heading : <a href={recordPath(serial)}>{heading}</a>}</h2>
        {hero ? (
          <>
            <p>
              {tier && <span className="compare-tier" style={{ color: `var(--r-${tier.toLowerCase()})` }}>{tier}</span>}
              {genome && <> {ELEMENTS[elementOf(genome)]} · Lv {level ?? levelOf(hero.state.xp as bigint)}</>}
              {status && <>{genome && " · "}{status}</>}
            </p>
            {!genome && <p>Awaiting hatch</p>}
          </>
        ) : serial === undefined ? <p>Choose another hero below.</p> : (
          <div className="compare-read-state">
            <p role="status">{!reading ? "Reading the ledger…" : "error" in reading ? reading.error : "Hero record unavailable."}</p>
            {reading && <button className="btn sm" type="button" onClick={onRetry}>Retry record</button>}
          </div>
        )}
      </div>
    </article>
  );
}

function StatCell({ value, other, side }: { value?: number | undefined; other?: number | undefined; side: "first" | "second" }) {
  const peak = Math.max(value ?? 0, other ?? 0, 1);
  return (
    <td className="compare-value" data-side={side} data-leads={value !== undefined && other !== undefined && value > other}>
      <b>{value ?? "—"}</b>
      <span className="compare-meter" aria-hidden="true">
        <span style={{ "--compare-fill": `${(value ?? 0) * 100 / peak}%` } as CSSProperties} />
      </span>
    </td>
  );
}

export function CompareHeroesView({ serial, opponent, heroes = EMPTY_ROSTER, readHero, world, even = false, gear }: {
  serial: bigint;
  opponent?: bigint | undefined;
  even?: boolean | undefined;
  gear?: string | undefined;
  heroes?: readonly Hero[] | undefined;
  readHero: ReadHero;
  world?: World;
}) {
  const second = opponent === serial ? undefined : opponent;
  const firstOwned = heroes.find((hero) => hero.serial === serial);
  const secondOwned = heroes.find((hero) => hero.serial === second);
  const [firstAttempt, retryFirst] = useState(0);
  const [secondAttempt, retrySecond] = useState(0);
  const firstRemote = useComparisonRecord(firstOwned ? undefined : serial, readHero, firstAttempt);
  const secondRemote = useComparisonRecord(secondOwned ? undefined : second, readHero, secondAttempt);
  const firstReading = firstOwned ? { record: { hero: firstOwned } } : firstRemote;
  const secondReading = secondOwned ? { record: { hero: secondOwned } } : secondRemote;
  const firstHero = fighterOf(firstReading), secondHero = fighterOf(secondReading);
  const practiceLevel = even && firstHero && secondHero ? 10 : undefined;
  const kit = sparKit(firstHero && secondHero ? gear : undefined);
  const [left, right] = kit;
  const a = useMemo(() => firstHero && sparSide(firstHero, practiceLevel, left), [firstHero, practiceLevel, left]);
  const b = useMemo(() => secondHero && sparSide(secondHero, practiceLevel, right), [secondHero, practiceLevel, right]);
  const firstStats = a && sparStats(a), secondStats = b && sparStats(b);
  const statsTitle = left || right ? "Practice combat stats" : "Base combat stats";
  const path = second ? matchupPath(serial, second, even, kit) : `/compare/${serial}`;
  const wins = useMemo(() => a && b && sparWins(a, b), [a, b]);
  const choices = heroes.filter((hero) => hero.serial !== serial && !isEgg(hero));
  const [spar, setSpar] = useState<{ path: string; match: FightLink }>();
  const match = spar?.path === path ? spar.match : undefined;
  const owned = firstOwned ?? secondOwned;
  const [input, setInput] = useState("");
  const [issue, setIssue] = useState<string>();

  function practice() {
    if (!a || (second && !b)) return;
    chime("fight");
    const rival = b ?? { genome: gen0Genome(crypto.getRandomValues(new Uint8Array(32))), level: a.level };
    setSpar({ path, match: { a, b: rival, seed: crypto.getRandomValues(new Uint8Array(32)), rounds: PRACTICE_ROUNDS } });
  }

  function choose(candidate: bigint) {
    chime("pick");
    setInput("");
    setIssue(undefined);
    setSpar(undefined);
    go(matchupPath(serial, candidate, even, [left, candidate === second ? right : 0]));
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const candidate = heroSerial(input);
    if (candidate === undefined || candidate === serial) {
      setIssue(candidate === serial ? "Choose a different hero." : "Paste a hero record link or enter the full hero serial.");
      return;
    }
    choose(candidate);
  }

  const chooser = (
    <section className="compare-choice" aria-labelledby="compare-choice-title">
      <h2 id="compare-choice-title">{second === undefined ? "Choose a second hero" : "Change the second hero"}</h2>
      {choices.length > 0 && (
        <ul className="compare-roster" aria-label="Your heroes">
          {choices.map((hero) => (
            <li key={String(hero.serial)}>
              <button className="btn compare-option" type="button" aria-pressed={hero.serial === second} onClick={() => choose(hero.serial)}>
                <Creature genome={hero.sheet.genome as Uint8Array} transparent />
                <b>Hero {serialLabel(hero.serial)}</b>
                <small>{ELEMENTS[elementOf(hero.sheet.genome as Uint8Array)]} · Lv {levelOf(hero.state.xp as bigint)}</small>
              </button>
            </li>
          ))}
        </ul>
      )}
      <form className="compare-link-form" onSubmit={submit}>
        <label>
          <span>Hero link or serial</span>
          <input autoComplete="off" autoCapitalize="off" spellCheck={false} value={input} onChange={(e) => { setInput(e.target.value); setIssue(undefined); }} />
        </label>
        <button type="submit" className="btn primary" disabled={!input.trim()}>Compare</button>
      </form>
      {issue && <p className="compare-error" role="alert">{issue}</p>}
    </section>
  );

  return (
    <div className="hero-compare">
      <header className="compare-head">
        <a className="hero-back compare-back" href={recordPath(serial)}>‹ Hero record</a>
        {firstHero && <ShareButton href={secondHero ? `#${path}` : `#/compare/${serial}`}
          title="Arkade Heroes · Free spar" label={secondHero ? "Share matchup" : "Invite to spar"}
          text={secondHero ? `${serialLabel(serial)} vs ${serialLabel(secondHero.serial)}. Who wins?` : `Find a rival for hero ${serialLabel(serial)}.`} />}
      </header>
      <h1>Compare heroes</h1>
      {match ? <div className="compare-spar">
        <h2>{serialLabel(serial)} vs {second ? serialLabel(second) : "guest fighter"} · Practice</h2>
        <BattlePlayer link={match} spectator autoPlay />
      </div> : <div className="arena-stage">
        <Sparks />
        <HeroPortrait serial={serial} reading={firstReading} level={practiceLevel} side="first" onRetry={() => retryFirst((n) => n + 1)} />
        <strong className="arena-versus" aria-hidden="true">VS</strong>
        <HeroPortrait key={second?.toString()} serial={second} reading={secondReading} level={practiceLevel} side="second" onRetry={() => retrySecond((n) => n + 1)} />
      </div>}
      {firstHero && (!second || secondHero) && (
        <section className="spar-controls" aria-label="Practice matchup">
          {wins !== undefined && a && b && secondHero ? <>
            {!match && <SparGear key={String(second)} fighters={[a, b]} labels={[serialLabel(serial), serialLabel(secondHero.serial)]}
              names={world?.manifest.gear?.kinds.map(k => k.name)} onPick={next => go(matchupPath(serial, secondHero.serial, even, next))} />}
            <div className="spar-levels" role="group" aria-label="Practice levels">
              <button type="button" className="btn sm" aria-pressed={!even} onClick={() => {setSpar(undefined); go(matchupPath(serial, secondHero.serial, false, kit));}}>Current levels</button>
              <button type="button" className="btn sm" aria-pressed={even} onClick={() => {setSpar(undefined); go(matchupPath(serial, secondHero.serial, true, kit));}}>Both at level 10</button>
            </div>
            <div className="spar-forecast" aria-live="polite" aria-atomic="true">
              <b>{serialLabel(serial)} · {wins}</b><small>Practice wins</small><b>{SPAR_SAMPLE - wins} · {serialLabel(secondHero.serial)}</b>
            </div>
            <div className="spar-meter" aria-hidden="true"><i style={{ width: `${wins / SPAR_SAMPLE * 100}%` }} /></div>
            <p>{SPAR_SAMPLE} fights · Up to {PRACTICE_ROUNDS} rounds · No energy or stakes</p>
          </> : <p>A guest fighter matches this hero’s level. Free practice, no wallet needed.</p>}
          <div className="btn-row">
            <button type="button" className="btn primary" onClick={practice}>
              {match ? "New spar" : secondHero ? "Spar for free" : "Spar a guest"}
            </button>
            {match ? <>
              <button type="button" className="btn" onClick={() => setSpar(undefined)}>Back to stats</button>
              <ShareButton href={`#${fightPath(match)}`} label="Share replay" title="Arkade Heroes · Practice replay" />
            </> : owned && !isEgg(owned) ? <a className="btn ghost" href={`#/arena?hero=${owned.serial}`}>Enter arena</a> : null}
          </div>
        </section>
      )}
      {second === undefined && chooser}
      {world && (firstHero || secondHero) && (
        <div className="compare-mastery">
          {[firstHero, secondHero].map((hero, index) => <div key={index}>
            {hero && <Mastery world={world} serial={hero.serial} hero={hero} compact />}
          </div>)}
        </div>
      )}
      {(firstStats || secondStats) && (
        <table className="compare-stats" aria-label={statsTitle}>
          <caption>{statsTitle} <small>{practiceLevel ? "Both heroes at practice level 10" : "At each hero’s current level"}</small></caption>
          <thead>
            <tr>
              <th scope="col" data-side="first">Hero {serialLabel(serial)}</th>
              <th scope="col">Stat</th>
              <th scope="col" data-side="second">{second === undefined ? "Second hero" : `Hero ${serialLabel(second)}`}</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>{firstHero ? String(firstHero.sheet.generation) : "—"}</td>
              <th scope="row">Generation</th>
              <td>{secondHero ? String(secondHero.sheet.generation) : "—"}</td>
            </tr>
            <tr>
              <td>{firstHero ? String(firstHero.state.breedsLeft) : "—"}</td>
              <th scope="row">Breeds left</th>
              <td>{secondHero ? String(secondHero.state.breedsLeft) : "—"}</td>
            </tr>
            {COMBAT_STATS.map(({ key, name }) => (
              <tr key={key}>
                <StatCell value={firstStats?.[key]} other={secondStats?.[key]} side="first" />
                <th scope="row">{name}</th>
                <StatCell value={secondStats?.[key]} other={firstStats?.[key]} side="second" />
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {second !== undefined && chooser}
    </div>
  );
}

export function CompareHeroes({ world, serial, opponent, heroes, even, gear }: {
  world: World;
  serial: bigint;
  opponent?: bigint | undefined;
  even?: boolean | undefined;
  gear?: string | undefined;
  heroes?: readonly Hero[] | undefined;
}) {
  const readHero = useCallback<ReadHero>(async (id) => {
    if (id < BASE || id >= (1n << 63n)) return undefined;
    const hero = await publicHeroBySerial(world, id);
    if (hero) return { hero };
    const fate = await fateOf(world, id);
    if (fate) return { hero: fate.last, fate: fate.kind };
    return undefined;
  }, [world]);
  return <CompareHeroesView world={world} serial={serial} opponent={opponent} even={even} gear={gear} heroes={heroes} readHero={readHero} />;
}
