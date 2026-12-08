import { useCallback, useEffect, useRef, useState } from "react";
import { fateOf, type Fate } from "../../world/graves.ts";
import { publicHeroBySerial } from "../../world/heroes.ts";
import type { Hero } from "../../world/ledger.ts";
import type { World } from "../../world/world.ts";
import { isEgg, type Game } from "../game.ts";
import { plain } from "../plain.ts";
import { Creature } from "../render/Creature.tsx";
import { useGame, useSnapshot } from "../state.ts";
import { serialLabel } from "../ui/HeroCard.tsx";
import { EggSprite } from "../ui/Incubation.tsx";
import "./FamilyTree.css";

export interface FamilyMember {
  serial: bigint;
  generation: number;
  dam: bigint;
  sire: bigint;
  genome: Uint8Array | null;
  fate?: Fate["kind"];
  awaitingRenewal?: boolean;
}

type ReadMember = (serial: bigint) => Promise<FamilyMember | undefined>;
type Reading = { member: FamilyMember } | { error: string } | { missing: true };
type Readings = ReadonlyMap<bigint, Reading>;

const EMPTY: Readings = new Map();
const PARENTS = [["dam", "Dam"], ["sire", "Sire"]] as const;
const FATE = { buried: "Fallen", retired: "Retired", moved: "Moved worlds", lapsed: "Expired", frozen: "Unrolled" };
const treePath = (serial: bigint) => `#/family/${serial}`;
const recordPath = (serial: bigint) => `#/hero/${serial}?panel=record`;

function useFamily(serial: bigint, readMember: ReadMember, attempt: number): Readings {
  const [result, setResult] = useState<{ serial: bigint; attempt: number; readMember: ReadMember; readings: Readings }>();

  useEffect(() => {
    let active = true;
    const requests = new Map<bigint, Promise<FamilyMember | undefined>>();
    const readings = new Map<bigint, Reading>();

    const lookup = (id: bigint) => {
      if (!id || !active) return Promise.resolve(undefined);
      const pending = requests.get(id);
      if (pending) return pending;

      const publish = (record: Reading) => {
        if (!active) return;
        readings.set(id, record);
        setResult({ serial, attempt, readMember, readings: new Map(readings) });
      };
      const request = Promise.resolve().then(() => readMember(id)).then(
        (member) => {
          publish(member ? { member } : { missing: true });
          return member;
        },
        (e: unknown) => {
          publish({ error: plain(`Could not read the record for ${serialLabel(id)}`, e) });
          return undefined;
        },
      );
      requests.set(id, request);
      return request;
    };

    void lookup(serial).then((root) => {
      if (!root || root.generation === 0) return;
      for (const [side] of PARENTS) {
        void lookup(root[side]).then((parent) => {
          if (!parent || parent.generation === 0) return;
          for (const [grandparent] of PARENTS) void lookup(parent[grandparent]);
        });
      }
    });
    return () => { active = false; };
  }, [serial, readMember, attempt]);

  return result?.serial === serial && result.attempt === attempt && result.readMember === readMember ? result.readings : EMPTY;
}

function MemberNode({ serial, label, reading, href }: { serial: bigint; label: string; reading: Reading | undefined; href?: string }) {
  const member = reading && "member" in reading ? reading.member : undefined;
  const state = member?.fate ? FATE[member.fate] : member?.awaitingRenewal ? "Unavailable for play" : member?.genome === null ? "Egg" : undefined;
  const body = (
    <>
      <span className="family-portrait" aria-hidden="true">
        {member ? member.genome === null ? <EggSprite /> : <Creature genome={member.genome} transparent /> : <span className="family-unknown">?</span>}
      </span>
      <span className="family-node-copy">
        <span className="family-relation">{label}</span>
        <strong className="family-serial">{serialLabel(serial)}</strong>
        <span className="family-state" aria-live={href ? undefined : "polite"}>{
          member ? <>{member.generation === 0 ? "Founder" : `Gen ${member.generation}`}{state && ` · ${state}`}</>
            : !reading ? "Reading…" : "error" in reading ? "Read failed" : "Record unavailable"
        }</span>
      </span>
    </>
  );
  return href ? <a className="family-node" href={href}>{body}</a> : <div className="family-node">{body}</div>;
}

function Ancestors({ parent, readings, treeHref, grand = false }: {
  parent: FamilyMember; readings: Readings; treeHref: (serial: bigint) => string; grand?: boolean;
}) {
  return (
    <ul className={grand ? "family-pair family-grandparents" : "family-pair"} aria-label={`Parents of ${serialLabel(parent.serial)}`}>
      {PARENTS.map(([side, label]) => {
        const serial = parent[side];
        const reading = readings.get(serial);
        const member = reading && "member" in reading ? reading.member : undefined;
        return (
          <li key={side} className={`family-branch family-branch--${side}`}>
            {serial > 0n ? (
              <MemberNode serial={serial} label={label} reading={reading} href={treeHref(serial)} />
            ) : <div className="family-empty"><span className="family-relation">{label}</span><span className="family-state">No parent recorded</span></div>}
            {!grand && member && member.generation > 0 && <Ancestors parent={member} readings={readings} treeHref={treeHref} grand />}
          </li>
        );
      })}
    </ul>
  );
}

export function FamilyTreeView({ serial, readMember, treeHref = treePath, returnHref = recordPath(serial), origin, knownOffspring = [] }: {
  serial: bigint;
  readMember: ReadMember;
  treeHref?: (serial: bigint) => string;
  returnHref?: string;
  origin?: bigint;
  knownOffspring?: readonly FamilyMember[];
}) {
  const [attempt, setAttempt] = useState(0);
  const readings = useFamily(serial, readMember, attempt);
  const reading = readings.get(serial);
  const member = reading && "member" in reading ? reading.member : undefined;
  const hasAncestors = member !== undefined && member.generation > 0;
  const rows = [...readings.values()];
  const canRetry = rows.some((row) => !("member" in row));
  const hasErrors = rows.some((row) => "error" in row);
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
  }, [serial]);

  return (
    <section className="family-tree" aria-labelledby="family-title">
      <nav className="family-nav" aria-label="Family tree navigation">
        <a className="hero-back" href={returnHref}>‹ Hero record</a>
        {origin !== undefined && origin !== serial && <a className="hero-back" href={treeHref(origin)}>‹ Tree for {serialLabel(origin)}</a>}
      </nav>
      <header className="family-heading">
        <h1 id="family-title" ref={heading} tabIndex={-1}>Family tree<span className="sr-only"> for {serialLabel(serial)}</span></h1>
        {hasAncestors && <p>Select any ancestor to follow their branch.</p>}
      </header>

      <div className="family-chart">
        <div className="family-root"><MemberNode serial={serial} label={member?.genome === null ? "Egg" : "Hero"} reading={reading} /></div>
        {hasAncestors
          ? <Ancestors parent={member} readings={readings} treeHref={treeHref} />
          : member ? <p className="family-note">Generation 0 heroes start their own family line.</p>
            : reading && <p className="family-note" role="status">{"error" in reading ? reading.error : "The ledger did not return this hero’s record."}</p>}
        {canRetry && (
          <div className="family-retry">
            {member && hasErrors && <span role="status">Some ancestor records could not be read.</span>}
            <button type="button" className="btn sm" onClick={() => setAttempt((n) => n + 1)}>Retry records</button>
          </div>
        )}
      </div>

      {knownOffspring.length > 0 && (
        <section className="family-offspring" aria-labelledby="family-offspring-title">
          <h2 id="family-offspring-title">Offspring in your roster</h2>
          <ul>
            {knownOffspring.map((child) => (
              <li key={child.serial}>
                <MemberNode serial={child.serial} label="Offspring" reading={{ member: child }} href={treeHref(child.serial)} />
              </li>
            ))}
          </ul>
        </section>
      )}
    </section>
  );
}

function fromHero(hero: Hero, fate?: Fate["kind"]): FamilyMember {
  return {
    serial: hero.serial,
    generation: Number(hero.sheet.generation),
    dam: hero.sheet.dam as bigint,
    sire: hero.sheet.sire as bigint,
    genome: isEgg(hero) ? null : hero.sheet.genome as Uint8Array,
    ...(fate && { fate }),
    ...(hero.coin.isSwept && { awaitingRenewal: true }),
  };
}

export function FamilyTree({ serial, origin }: { serial: bigint; origin: bigint }) {
  const game = useGame();
  const { heroes } = useSnapshot(game);
  return <PublicFamilyTree world={game.world} serial={serial} origin={origin} game={game} heroes={heroes} />;
}

export function PublicFamilyTree({ world, serial, origin, game, heroes = [] }: {
  world: World;
  serial: bigint;
  origin: bigint;
  game?: Game;
  heroes?: readonly Hero[];
}) {
  const readMember = useCallback<ReadMember>(async (id) => {
    const hero = game?.snapshot.heroes.find((hero) => hero.serial === id) ?? await publicHeroBySerial(world, id);
    if (hero) return fromHero(hero);
    const fate = await fateOf(world, id);
    return fate && fromHero(fate.last, fate.kind);
  }, [game, world]);
  const treeHref = (next: bigint) => next === origin ? treePath(next) : `${treePath(next)}?from=${origin}`;
  const knownOffspring = heroes.filter((hero) => hero.sheet.dam === serial || hero.sheet.sire === serial).map((hero) => fromHero(hero));

  return <FamilyTreeView serial={serial} readMember={readMember} treeHref={treeHref} returnHref={recordPath(origin)} origin={origin} knownOffspring={knownOffspring} />;
}
