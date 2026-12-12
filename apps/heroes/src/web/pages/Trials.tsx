import { useEffect, useMemo, useRef, useState } from "react";
import { block, ringPct } from "../../engine/fight.ts";
import { ELEMENTS } from "../../engine/genome.ts";
import { costumeSkin, lookCode, trialLook } from "../costume.ts";
import { FRAMES, lookForGenome } from "../render/foundry/appearance.ts";
import { bestRun, MARKS, mergeTrialMarks, trialSave } from "../trial-save.ts";
import { CHAMPIONS, GATES, RELICS, choice, encodeRun, gateFor, heroOf, itemOf, marksFor, points, readLosses, readRun, retryAdvice, scoreAt, today, trialBattle, trialDay, trialSkin, winMark } from "../trials.ts";
import { Creature } from "../render/Creature.tsx";
import { chime, Icon, Sparks } from "../ui/GameHud.tsx";
import { GearGlyph } from "../ui/GearGlyph.tsx";
import { RaceChoice, ShareRuns, TrialInvite } from "./TrialRace.tsx";
import { Scout } from "../ui/Scout.tsx";
import { TrainingYard } from "../ui/TrainingYard.tsx";
import { BattlePlayer } from "./Fight.tsx";
import { GateScores } from "./GateScores.tsx";
import { Mantle, MarkReward } from "./Mantle.tsx";
import "./Trials.css";

const fresh = { picks: [] as number[], score: 0, splits: [] as number[] };

function VictoryParty({ day, run, skins, target }: {
  day: string; run: typeof fresh; skins: Uint8Array[]; target: typeof fresh | null;
}) {
  const replay = useRef<HTMLDialogElement>(null);
  const [watch, setWatch] = useState<{ index: number; battle: ReturnType<typeof trialBattle> }>();
  function show(index: number) {
    const pick = run.picks[index]!;
    setWatch({ index, battle: trialBattle(gateFor(day, index), pick, skins) });
    replay.current?.showModal();
  }
  return <>
    <div className="victory-party" role="group" aria-label="Replay a gate">
      {run.picks.map((pick, i) => {
        const score = scoreAt(run, i);
        const delta = target && i < target.picks.length ? score - scoreAt(target, i) : undefined;
        const hero = heroOf(pick), item = itemOf(pick);
        return <button type="button" key={i} onClick={() => show(i)}>
          <span className="sr-only">Replay {GATES[i]} · {CHAMPIONS[hero]!.name} · {RELICS[item]!.name} · </span>
          <Creature genome={skins[hero]!} transparent />
          <span className="victory-points"><GearGlyph kind={item + 1} />{score}</span>
          {delta !== undefined && <small data-behind={delta < 0}>{delta > 0 ? "+" : ""}{delta || "Tie"}</small>}
        </button>;
      })}
    </div>
    <span className="victory-hint"><Icon name="arrow" /> Pick a hero to replay that gate</span>
    <dialog className="trial-watch" ref={replay} aria-label="Gate replay" onClose={() => setWatch(undefined)}>
      <header>
        <strong>{watch && `${GATES[watch.index]} · ${scoreAt(run, watch.index)} pts`}</strong>
        <button type="button" className="btn sm" onClick={() => replay.current?.close()}>Close replay</button>
      </header>
      {watch && <div className="trial-battle" data-zone={watch.index}>
        <BattlePlayer link={watch.battle} autoPlay />
      </div>}
    </dialog>
  </>;
}

function Race({ run, rival, personal, busy, compare }: {
  run: typeof fresh; rival: typeof fresh; personal: boolean; busy: boolean; compare: () => void;
}) {
  const count = run.picks.length;
  const delta = run.score - (rival.splits[count - 1] ?? 0);
  const ahead = count > rival.picks.length;
  const finished = count === GATES.length;
  const target = personal ? (finished && delta > 0 ? "Previous best" : "Personal best") : `Rival · ${rival.picks.length}/5 gates`;
  const margin = `${Math.abs(delta)} ${Math.abs(delta) === 1 ? "pt" : "pts"}`;
  let standing: string;
  if (finished && personal) standing = delta > 0 ? `New best by ${margin}!` : delta ? `${margin} off your best` : "Matched your best!";
  else if (ahead) standing = "You beat them!";
  else if (finished && delta > 0) standing = `You won by ${margin}!`;
  else if (finished) standing = delta === 0 ? "Tie!" : `Rival wins by ${margin}`;
  else if (!count) standing = `Gate 1 target · ${rival.splits[0]} pts`;
  else if (!delta) standing = `Tied at gate ${count}`;
  else standing = `${margin} ${delta > 0 ? "ahead" : "behind"} at gate ${count}`;
  return <div className="rival-goal" data-personal={personal}>
    <div>
      <span><Icon name={personal ? "crown" : "trials"} /> {target} · {rival.score} pts</span>
      <strong aria-live="polite" data-behind={!ahead && delta < 0}>{standing}</strong>
    </div>
    <button type="button" className="btn sm" aria-haspopup="dialog" disabled={busy} onClick={compare}>Compare runs <Icon name="arrow" /></button>
  </div>;
}

export function Trials({ query }: { query: URLSearchParams }) {
  const requested = query.get("day");
  const [saved] = useState(() => trialSave(trialDay(requested)));
  const { day, key } = saved;
  const rivalCode = query.get("rival");
  const rival = useMemo(() => rivalCode && day === requested ? readRun(day, rivalCode) : null, [day, rivalCode, requested]);
  const [earned, setEarned] = useState(saved.marks);
  const [newMark, setNewMark] = useState(false);
  const [inspecting, inspect] = useState<number | null>(null);
  const [yard, practice] = useState(false);
  const [scores, showScores] = useState(false);
  const draft = useRef<HTMLDivElement>(null);
  const [best, setBest] = useState(saved.best);
  const [current, setCurrent] = useState(saved.current ?? fresh);
  // Keep the previous splits until the finish screen, even if this run sets a record.
  const [pace, setPace] = useState(saved.best?.picks.length === GATES.length &&
    saved.current !== saved.best ? saved.best : null);
  // Keep the choice through reloads and costume changes without changing the friend's link.
  const [chaseBest, setChaseBest] = useState(() => {
    try { return !!rival && !!pace && sessionStorage.getItem(key + ".pace") === rivalCode; }
    catch { return false; }
  });
  const [saveError, setSaveError] = useState(false);
  const [hero, setHero] = useState(() => /^[012]$/.test(query.get("hero") ?? "") ? Number(query.get("hero")) : saved.hero);
  const [item, setItem] = useState(() => {
    const relic = query.get("relic");
    const resting = itemOf(saved.current?.picks.at(-1) ?? -1);
    return relic && /^[0-3]$/.test(relic) && Number(relic) !== resting ? Number(relic) : saved.item;
  });
  const [look] = useState(() => trialLook(query));
  const [wearer, setWearer] = useState<number | null>(look ? hero : null);
  const skins = useMemo(() => CHAMPIONS.map((_, i) => {
    const base = trialSkin(earned, i);
    return look && wearer === i ? costumeSkin(base, look) : base;
  }), [look, wearer, earned]);
  const [stage, setStage] = useState<"ready" | "battle" | "result">("ready");
  useEffect(() => {
    if (stage !== "ready") return;
    const refresh = (e?: StorageEvent) => {
      if (e && e.key !== MARKS) return;
      const merged = mergeTrialMarks(earned);
      if (merged !== earned) setEarned(merged);
    };
    window.addEventListener("storage", refresh);
    refresh();
    return () => window.removeEventListener("storage", refresh);
  }, [stage, earned]);
  const [won, setWon] = useState(0);
  const index = current.picks.length - Number(stage === "result" && won > 0);
  const complete = index === GATES.length;
  const gate = useMemo(() => complete ? null : gateFor(day, index), [day, index, complete]);
  const lossKey = `${key}.losses.${index}`;
  const [losses, setLosses] = useState<number[]>(() => {
    try { return gate ? readLosses(gate, sessionStorage.getItem(lossKey) ?? "") : []; }
    catch { return []; }
  });
  const pick = choice(hero, item);
  const [bout, setBout] = useState<ReturnType<typeof trialBattle>>();
  function start() {
    if (!gate) return;
    chime("fight");
    setBout(trialBattle(gate, pick, skins));
    setStage("battle");
    window.scrollTo(0, 0);
  }
  const cooling = itemOf(current.picks[index - 1] ?? -1);
  const stats = gate?.builds[pick]!.block;
  const elementBonus = stats && gate ? ringPct(stats, gate.opponent.block) - 100 : 0;
  const advice = stage === "result" && !won && bout ? retryAdvice(bout, pick, cooling, losses) : undefined;
  const swap = advice?.item;
  const tried = losses.includes(pick);
  const summary = current.picks.length ? current : best;
  const save = (suffix: string, picks: number[]) => {
    try { localStorage.setItem(key + suffix, encodeRun(picks)); } catch { setSaveError(true); }
  };
  function finish() {
    if (!gate || stage !== "battle") return;
    const value = points(gate, pick);
    setWon(value);
    setStage("result");
    if (!value) {
      chime("miss");
      if (!tried) {
        const updated = [...losses, pick];
        setLosses(updated);
        try { sessionStorage.setItem(lossKey, encodeRun(updated)); } catch {}
      }
      return;
    }
    setLosses([]);
    try { sessionStorage.removeItem(lossKey); } catch {}
    const before = mergeTrialMarks(earned);
    const marks = winMark(before, pick);
    chime(marks === before ? "win" : marksFor(marks, hero).every(Boolean) ? "mantle" : "mark");
    setNewMark(marks !== before);
    setEarned(marks);
    try { localStorage.setItem(MARKS, marks); } catch { setSaveError(true); }
    const score = current.score + value;
    const result = { picks: [...current.picks, pick], score, splits: [...current.splits, score] };
    setCurrent(result);
    save("", result.picks);
    if (bestRun(result, best) === result) {
      save(".best", result.picks);
      setBest(result);
    }
  }
  function next() {
    if (won) setItem((item + 1) % RELICS.length);
    setBout(undefined);
    setStage("ready");
    window.scrollTo(0, 0);
  }
  function choosePace(personal: boolean) {
    chime("pick");
    setChaseBest(personal);
    if (!rival || !rivalCode) return;
    try {
      if (personal) sessionStorage.setItem(key + ".pace", rivalCode);
      else sessionStorage.removeItem(key + ".pace");
    } catch {}
  }
  function restart(personal: boolean) {
    choosePace(personal);
    save("", []);
    setPace(best);
    setCurrent(fresh);
    setWon(0);
    setItem(0);
    window.scrollTo(0, 0);
  }
  const marks = marksFor(earned, hero);
  const count = marks.filter(Boolean).length;
  function equipRelic(i: number) {
    if (inspecting === null) return;
    chime("pick");
    setHero(inspecting);
    setItem(i);
    draft.current?.querySelectorAll<HTMLButtonElement>(".trial-items button")[i]?.focus({ preventScroll: true });
    draft.current?.scrollIntoView({ block: "center" });
  }
  const personal = !rival || (chaseBest && !!pace);
  const target = personal ? pace : rival;
  function compare() {
    chime("pick");
    showScores(true);
  }
  const course = { day, look, wearer };
  const invite = <TrialInvite {...course} run={summary} />;
  const design = look ?? lookForGenome(skins[hero]!);
  const edit = `#/gallery?look=${lookCode(design)}&hero=${hero}&relic=${item}&day=${day}${rival ? "&rival=" + encodeRun(rival.picks) : ""}`;
  const costume = look && <div className="trial-costume" data-worn={wearer === hero}>
    <Creature genome={CHAMPIONS[hero]!.genome} look={look} transparent />
    <div aria-live="polite">
      <b>{FRAMES[look.frame]!.name}</b>
      <small>{wearer === null ? "Look off" : `On ${CHAMPIONS[wearer]!.name}`} · Visual only</small>
    </div>
    <button type="button" className="btn sm" onClick={() => { chime("pick"); setWearer(wearer === hero ? null : hero); }}>
      {wearer === hero ? "Use original" : "Wear look"}
    </button>
  </div>;
  return <section className="sky-trials">
    <header className="trial-head">
      <div><h1>Sky Trials</h1><span>{day === today() ? "Daily challenge" : "Past challenge"} · {day} UTC</span></div>
      <ol aria-label="Gates">{GATES.map((name, i) => <li key={name} title={name} aria-current={index === i ? "step" : undefined} data-cleared={i < current.picks.length}>
        <span className="sr-only">{name} </span>{i < current.picks.length ? <Icon name="star" /> : i + 1}
      </li>)}</ol>
      <div className="trial-score">
        {!target && current.picks.length ? <button type="button" aria-haspopup="dialog" disabled={stage === "battle"}
          aria-label={`Gate scores, ${current.score} points`} onClick={compare}>
          <strong>{current.score} pts</strong><Icon name="arrow" />
        </button> : <strong>{current.score} pts</strong>}
        <span>Best {best?.score ?? 0}</span>
      </div>
    </header>
    {target && <Race run={current} rival={target} personal={personal} busy={stage === "battle"} compare={compare} />}
    {scores && <GateScores day={day} run={current} target={target} personal={personal} skins={skins} dismiss={() => showScores(false)}
      choice={rival && pace && <RaceChoice rival={rival} record={pace} personal={personal} previous={current.score > pace.score} choose={choosePace} />}
      share={<ShareRuns course={course} run={current} best={best} />} />}
    {rivalCode && !rival && <p role="status">That score couldn’t be replayed. You can still play the challenge.</p>}
    {complete ? <div className="trial-complete" data-rematch={!!rival}>
      <Sparks /><GearGlyph kind={0} /><h2>Sky champion</h2>
      <p>Five gates cleared · {current.score} points</p>
      <VictoryParty day={day} run={current} skins={skins} target={target} />
      {costume}
      {rival && best ? <>
        <RaceChoice rival={rival} record={best} choose={restart} />
        <div className="btn-row">{invite}</div>
      </> : <div className="btn-row">{invite}<button className="btn primary" onClick={() => restart(true)}>Beat your best</button></div>}
      <a href="#/">Return home</a>
    </div> : gate && stats && (bout ? <div className="trial-battle" data-zone={index}>
      <BattlePlayer link={bout} autoPlay onFinish={finish} resultPanel={advice ? <div className="trial-reward trial-retry">
        <div role="status"><strong>{advice.headline}</strong><p>{advice.tip}</p></div>
        <div className="trial-retry-actions">
          {swap !== undefined && <button className="btn primary" onClick={() => { chime("pick"); setItem(swap); next(); }}>
            <GearGlyph kind={swap + 1} /> Equip {RELICS[swap]!.name}
          </button>}
          <button className={swap === undefined ? "btn primary" : "btn"} onClick={next}>Change loadout</button>
        </div>
      </div> : stage === "result" && <div className="trial-reward" role="status" data-unlock={newMark && count === RELICS.length}>
        <div><strong>{GATES[index]} cleared · +{won}</strong>
          {newMark && <MarkReward hero={hero} item={item} marks={marks} inspect={() => inspect(hero)} />}
          <p>{index === GATES.length - 1 ? "All five gates cleared." : `${RELICS[item]!.name} rests next fight.`}</p></div>
        <button className="btn primary" onClick={next}>{index === GATES.length - 1 ? "Claim the crown" : "Next gate"}</button>
      </div>} />
    </div> : <>
      <div className="trial-scene" data-zone={index}>
        <Sparks />
        <h2>{GATES[index]}</h2>
        <div className="trial-versus">
          {[gate.builds[pick]!, gate.opponent].map((fighter, i) => <div className="trial-corner" key={fighter.name}
            data-costume={i === 0 && wearer === hero || undefined}>
            <Creature genome={i ? fighter.genome : skins[hero]!} transparent />
            <strong>{fighter.name}</strong>
            <span>{ELEMENTS[fighter.block.elem]} · Lv {fighter.level} · {fighter.block.hp} HP</span>
            {i ? <small>{fighter.block.arts.slice(1).map(a => a.name).join(" / ")}</small>
              : <button type="button" className="yard-trigger" aria-haspopup="dialog" onClick={() => { chime("pick"); practice(true); }}>
                Try moves <Icon name="arrow" />
              </button>}
          </div>)}
        </div>
      </div>
      {yard && <TrainingYard day={day} index={index} hero={hero} item={item} cooling={cooling} skins={skins}
        gate={gate} apply={(h, i) => { setHero(h); setItem(i); }} dismiss={() => practice(false)} />}
      <div className="trial-draft" ref={draft}>
        <section>
          <div className="trial-style">
            <h3>Choose your hero</h3>
            <a href={edit}><Icon name="star" />{look ? "Edit look" : "Style hero"} ›</a>
          </div>
          <div className="trial-champs">{CHAMPIONS.map((c, i) => <button key={c.name} aria-pressed={i === hero} onClick={() => {setHero(i);chime("pick");}}>
            <Creature genome={skins[i]!} transparent /><span>{c.name}</span>
          </button>)}</div>
          {costume}
        </section>
        <section>
          <div className="mantle-heading">
            <h3>Equip one relic</h3>
            <button type="button" className="mantle-trigger" aria-haspopup="dialog" onClick={() => inspect(hero)}
              aria-label={`${CHAMPIONS[hero]!.name} · Gilded mantle · ${count}/${RELICS.length} marks`}>
              <Icon name="crown" /> Mantle {count}/{RELICS.length} ›
            </button>
          </div>
          <div className="trial-items">{RELICS.map((r, i) => <button key={i} disabled={i === cooling} aria-pressed={item === i} onClick={() => {setItem(i);chime("pick");}}>
            <span className="relic-art"><GearGlyph kind={i + 1} />
              {marks[i] && <span className="relic-star" title="Mark earned"><Icon name="star" /><span className="sr-only">Mark earned</span></span>}
            </span>
            <span><b>{r.name}</b>{i === cooling ? <small>Recharging</small> : <><small>{r.gain}</small><small>{r.cost}</small></>}</span>
            {losses.includes(choice(hero, i)) && <span className="trial-lost">Lost</span>}
          </button>)}</div>
        </section>
      </div>
      <div className="trial-launch">
        <div className="trial-stats">{[["ATK", stats.atk], ["MAG", stats.mag], ["DEF", stats.def], ["INIT", stats.init]].map(([k, v]) =>
          <span key={k}>{k}<b>{v}</b></span>)}
          {elementBonus !== 0 && <small className="trial-advice" data-strong={elementBonus > 0}>
            {elementBonus > 0 ? "+" : ""}{elementBonus}% elemental damage
          </small>}
        </div>
        <Scout you={{ ...gate.builds[pick]!, genome: skins[hero]! }} rival={gate.opponent}
          bare={block(CHAMPIONS[hero]!.genome, gate.builds[pick]!.level)} side={0}
          items={RELICS.map(r => r.name)} selected={item} cooling={cooling} choose={setItem} tried={tried} />
        <button className={tried ? "btn" : "btn primary"} onClick={start}>
          <Icon name="arrow" /> {tried ? "Replay loss" : `Fight gate ${index + 1}`}
        </button>
      </div>
    </>)}
    <details className="trial-marks">
      <summary>Relic collection · {earned.length}/12</summary>
      <p>Win with all four relics on a hero to unlock their gilded mantle. Marks carry across days in this browser.</p>
      {CHAMPIONS.map((c, i) => <button key={i} type="button" className="mantle-row" aria-haspopup="dialog" onClick={() => inspect(i)}>
        <Creature genome={trialSkin(earned, i)} transparent />
        <b>{c.name}</b>
        {marksFor(earned, i).map((mark, j) => <span key={j} className={mark ? "mark-earned" : "mark-missing"}
          title={RELICS[j]!.name}><GearGlyph kind={j + 1} />
          <span className="sr-only">{RELICS[j]!.name} {mark ? "earned" : "missing"}</span></span>)}
      </button>)}
    </details>
    {inspecting !== null && <Mantle hero={inspecting} earned={earned} cooling={cooling} dismiss={() => inspect(null)}
      equip={stage === "ready" && !complete ? equipRelic : undefined} />}
    {saveError && <p role="alert">Browser storage is off. This run lasts until you leave the page.</p>}
    <footer className="trial-foot">
      {!complete && invite}
      <a href="#/guide">Field guide</a>
      <details>
        <summary>How to play</summary>
        <p>Clear five gates with loaner heroes. A winning relic rests for one gate. Retry a loss with a different build. Each matchup always plays out the same way.</p>
        <p>Earn 100 per win, one point per full percent of HP left and 10 for each unused round out of five. Best runs rank by gates cleared, then score.</p>
        <p>Free play. Progress stays in this browser. Trial relics, levels and points stay separate from your online roster. New gates open at midnight UTC.</p>
      </details>
      {day !== today() && <a href="#/trials">Today’s gates</a>}
    </footer>
  </section>;
}
