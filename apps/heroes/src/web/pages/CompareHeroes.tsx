import { useCallback, useEffect, useState, type CSSProperties, type FormEvent } from "react";
import { block, levelOf } from "../../engine/fight.ts";
import { ELEMENTS, elementOf } from "../../engine/genome.ts";
import { rarity } from "../../engine/traits.ts";
import { fateOf, type Fate } from "../../world/graves.ts";
import { publicHeroBySerial } from "../../world/heroes.ts";
import { BASE } from "../../world/kernel.ts";
import type { Hero } from "../../world/ledger.ts";
import type { World } from "../../world/world.ts";
import { isEgg } from "../game.ts";
import { plain } from "../plain.ts";
import { Creature } from "../render/Creature.tsx";
import { go } from "../state.ts";
import { serialLabel, tierName } from "../ui/HeroCard.tsx";
import { COMBAT_STATS } from "../ui/HeroRecord.tsx";
import { EggSprite } from "../ui/Incubation.tsx";
import "./CompareHeroes.css";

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

function combatOf(reading: Reading | undefined) {
  const hero = reading && "record" in reading ? reading.record.hero : undefined;
  return hero && !isEgg(hero) ? block(hero.sheet.genome as Uint8Array, levelOf(hero.state.xp as bigint)) : undefined;
}

function HeroPortrait({ serial, reading, side, onRetry }: {
  serial: bigint | undefined;
  reading: Reading | undefined;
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
    <article className="compare-hero" data-side={side}>
      <div className="compare-portrait" aria-hidden="true">
        {genome ? <Creature genome={genome} transparent /> : hero ? <EggSprite /> : <span>{serial === undefined ? "+" : "?"}</span>}
      </div>
      <div className="compare-identity">
        <h2>{serial === undefined ? heading : <a href={recordPath(serial)}>{heading}</a>}</h2>
        {hero ? (
          <>
            <p>
              {tier && <span className="compare-tier" style={{ color: `var(--r-${tier.toLowerCase()})` }}>{tier}</span>}
              {genome && <> {ELEMENTS[elementOf(genome)]}</>}
              {status && <>{genome && " · "}{status}</>}
            </p>
            <dl>
              {genome && <div><dt>Level</dt><dd>{levelOf(hero.state.xp as bigint)}</dd></div>}
              <div><dt>Generation</dt><dd>{String(hero.sheet.generation)}</dd></div>
              {genome && <div><dt>Breeding uses left</dt><dd>{String(hero.state.breedsLeft)}</dd></div>}
            </dl>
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

export function CompareHeroesView({ serial, opponent, heroes = EMPTY_ROSTER, readHero }: {
  serial: bigint;
  opponent?: bigint | undefined;
  heroes?: readonly Hero[] | undefined;
  readHero: ReadHero;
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
  const firstStats = combatOf(firstReading);
  const secondStats = combatOf(secondReading);
  const choices = heroes.filter((hero) => hero.serial !== serial && !isEgg(hero));
  const [input, setInput] = useState("");
  const [issue, setIssue] = useState<string>();

  function choose(candidate: bigint) {
    setInput("");
    setIssue(undefined);
    go(`/compare/${serial}?with=${candidate}`);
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
      <a className="hero-back compare-back" href={recordPath(serial)}>‹ Hero record</a>
      <h1>Compare heroes</h1>
      <div className="compare-pair">
        <HeroPortrait serial={serial} reading={firstReading} side="first" onRetry={() => retryFirst((n) => n + 1)} />
        <HeroPortrait serial={second} reading={secondReading} side="second" onRetry={() => retrySecond((n) => n + 1)} />
      </div>
      {second === undefined && chooser}
      {(firstStats || secondStats) && (
        <table className="compare-stats" aria-label="Base combat stats">
          <caption>Base combat stats <small>At each hero’s current level</small></caption>
          <thead>
            <tr>
              <th scope="col" data-side="first">Hero {serialLabel(serial)}</th>
              <th scope="col">Stat</th>
              <th scope="col" data-side="second">{second === undefined ? "Second hero" : `Hero ${serialLabel(second)}`}</th>
            </tr>
          </thead>
          <tbody>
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

export function CompareHeroes({ world, serial, opponent, heroes }: {
  world: World;
  serial: bigint;
  opponent?: bigint | undefined;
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
  return <CompareHeroesView serial={serial} opponent={opponent} heroes={heroes} readHero={readHero} />;
}
