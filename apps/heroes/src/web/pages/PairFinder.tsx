import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { CARRIER } from "../../world/kernel.ts";
import type { Hero } from "../../world/ledger.ts";
import { NO_BREED } from "../game.ts";
import { Creature } from "../render/Creature.tsx";
import { FRAMES } from "../render/foundry/appearance.ts";
import { sats, useGame } from "../state.ts";
import { chime, Icon, Sparks } from "../ui/GameHud.tsx";
import { serialLabel as label } from "../ui/HeroCard.tsx";
import { EggSprite } from "../ui/Incubation.tsx";
import { oddsLabel } from "./bodyOdds.ts";
import { ownedBy } from "./breed.ts";
import { frameStyle } from "./Gallery.tsx";
import { eligibleParents, pairSearch, type PairSearch } from "./pairFinder.ts";
import "./PairFinder.css";

type Props = {
  heroes: readonly Hero[]; owned: ReadonlySet<number>; frame: number; now: number; dismiss: () => void;
};

const chanceLabel = (p: number) => p > 0 && p < .001 ? `${Number((100 * p).toPrecision(3))}%` : oddsLabel(p);

function Parent({ hero, role }: { hero: Hero; role: string }) {
  return <div className="finder-parent">
    <Creature genome={hero.sheet.genome as Uint8Array} transparent />
    <b>{role} {label(hero.serial)}</b>
    <small>{String(hero.state.breedsLeft)} {hero.state.breedsLeft === 1n ? "use" : "uses"} left</small>
  </div>;
}

function Search({ parents, owned, target, fee, now, aim }: {
  parents: readonly Hero[]; owned: ReadonlySet<number>; target: number | undefined; fee: bigint; now: number;
  aim: (index: number | undefined) => void;
}) {
  const { world } = useGame();
  const [result, setResult] = useState<PairSearch>();
  const [index, select] = useState(0);
  // The key changes when the eligible coins, roster forms, fee or goal change, not on each clock tick.
  const [roster] = useState({ parents, owned, now });
  useEffect(() => {
    const search = pairSearch(world, roster.parents, roster.owned, fee, roster.now, target);
    let frame: number;
    function scan() {
      const end = performance.now() + 6;
      do {
        const step = search.next();
        if (step.done) return setResult(step.value);
      } while (performance.now() < end);
      frame = requestAnimationFrame(scan);
    }
    frame = requestAnimationFrame(scan);
    return () => cancelAnimationFrame(frame);
  }, [world, roster, fee, target]);

  const cost = sats(fee + CARRIER);
  const goal = target === undefined ? "Any new body" : FRAMES[target]!.name;
  if (!result) return <div className="finder-empty" role="status"><EggSprite phase="waiting" />Checking your pairs…</div>;
  const { picks, count } = result;
  const pick = picks[index];
  if (!pick) return <div className="finder-empty" role="status">
    <EggSprite />
    {parents.length < 2 ? <>
      <h3>Two ready heroes needed</h3>
      <p>Each needs a breeding use left. Heroes in a session or resting can join later.</p>
      <a className="btn" href="#/breed">Check heroes and studs</a>
    </> : !count ? <>
      <h3>No pair can cover the cost</h3>
      <p>The dam needs {cost} in its purse. Check your heroes’ purses in Breed.</p>
      <a className="btn" href="#/breed">View purses</a>
    </> : <>
      <h3>{goal} is out of reach</h3>
      <p>No ready pair in your roster can hatch {target === undefined ? "a missing form" : goal}.</p>
      {target !== undefined ? <button className="btn" type="button" onClick={() => aim(undefined)}>Find any new body</button>
        : <a className="btn" href="#/breed">Explore the stud board</a>}
    </>}
  </div>;
  const { pair: { dam, sire }, odds, chance, fresh, kin } = pick;
  const missing = odds.map((p, i) => ({ p, i })).filter(({ i, p }) => !owned.has(i) && p > 0)
    .sort((a, b) => b.p - a.p).slice(0, 3);
  const href = `#/breed?hero=${dam.serial}&sire=${sire.serial}${target === undefined ? "" : "&form=" + (target + 1)}`;
  return <>
    <section className="finder-stage" key={index} aria-label="Selected parents">
      <Sparks />
      <Parent hero={dam} role="Dam" />
      <div className="finder-goal" role="status">
        <h3>{goal}</h3>
        {target === undefined ? <EggSprite /> : <span aria-hidden="true" className="gallery-piece-art" style={frameStyle(target)} />}
        <strong>{chanceLabel(chance)}</strong>
        <small>Chance per egg</small>
      </div>
      <Parent hero={sire} role="Sire" />
    </section>
    <div className="finder-body">
      <div className="finder-caption">
        <b>{count === 1 ? "1 pair checked" : `${count} pairs checked`}</b>
        {target !== undefined && <button type="button" onClick={() => aim(undefined)}>Any new body · {chanceLabel(fresh)} ›</button>}
      </div>
      {picks.length > 1 && <div className="finder-pairs" role="group" aria-label="Top pairs">
        {picks.map(({ pair, chance }, i) => <button key={i} type="button" aria-pressed={i === index}
          onClick={() => { chime("pick"); select(i); }}>
          {label(pair.dam.serial)} + {label(pair.sire.serial)}
          <strong>{chanceLabel(chance)}</strong>
        </button>)}
      </div>}
      <p>Pick a missing form to find its best pair.</p>
      <div className="finder-forms" role="group" aria-label="Missing bodies from this pair">
        {missing.map(({ i, p }) => <button type="button" key={i} aria-pressed={target === i} onClick={() => { select(0); aim(i); }}>
          <span aria-hidden="true" className="gallery-piece-art" style={frameStyle(i)} />
          <span>{FRAMES[i]!.name}</span><b>{chanceLabel(p)}</b>
        </button>)}
      </div>
      <p className="finder-kin" data-related={kin} role="status">{kin
        ? "Related parents raise mutation odds and lower starting vitality."
        : "Unrelated parents keep the hatchling’s full starting vitality."}</p>
      <a className="btn primary" href={href} onClick={() => chime("pick")}>Preview pair <Icon name="arrow" /></a>
      <small>Free preview. If you breed, {label(dam.serial)} pays {cost} from its purse. Both parents spend one use and rest.</small>
    </div>
  </>;
}

export function PairFinder({ heroes, owned, frame, now, dismiss }: Props) {
  const game = useGame();
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const [goal, setGoal] = useState<number | undefined>(frame);
  const target = goal !== undefined && !owned.has(goal) ? goal : undefined;
  const parents = eligibleParents(game.world, heroes, now).filter(h => ownedBy(h, game.player.key));
  const fee = (game.lane ?? game.busyLane)?.breedPrice;
  const key = parents.map(h => `${h.serial}.${h.coin.txid}.${h.coin.vout}`).join(",");
  useLayoutEffect(() => { dialog.current?.showModal(); }, []);
  function aim(index: number | undefined) {
    chime("pick");
    setGoal(index);
    title.current?.focus({ preventScroll: true });
    dialog.current?.scrollTo(0, 0);
  }
  return <dialog ref={dialog} className="pair-finder" aria-labelledby="finder-title" onClose={dismiss}>
    <header>
      <h2 id="finder-title" tabIndex={-1} ref={title}>Find a pair</h2>
      <button type="button" className="btn sm" onClick={() => dialog.current?.close()}>Close</button>
    </header>
    {fee === undefined ? <p className="finder-empty">{game.snapshot.halted ?? game.noLane(NO_BREED)}</p>
      : owned.size === FRAMES.length ? <p className="finder-empty">Every body is in your roster!</p>
      : <Search key={`${key}/${[...owned]}/${fee}/${target}`} parents={parents} owned={owned} fee={fee} now={now} target={target} aim={aim} />}
  </dialog>;
}
