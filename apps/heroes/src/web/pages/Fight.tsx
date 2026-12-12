import { useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from "react";
import { hex } from "@scure/base";
import { F, K, PATTERNS, block, critOf, dodgeOf, ringPct, type Art, type FighterState, type Side } from "../../engine/fight.ts";
import { COMMON, ELEMENTS } from "../../engine/genome.ts";
import type { Hero } from "../../world/ledger.ts";
import { fightPath, momentHref, parseFightLink, readMove, type FightLink, type HeroSide, type WildSide } from "../fight-link.ts";
import { PACE, outcome, replay, type Corner, type FightReplay, type Kind, type Line, type Round } from "../fight-replay.ts";
import { fightReview, moveBadge } from "../fight-review.ts";
import { MoveReview, useMomentPlayback } from "../ui/MoveReview.tsx";
import { Creature } from "../render/Creature.tsx";
import { GameContext } from "../state.ts";
import { serialLabel, tierName } from "../ui/HeroCard.tsx";
import { battleScore, impact } from "../audio/sound.ts";
import { combatCue } from "../audio/combat.ts";
import { GearGlyph } from "../ui/GearGlyph.tsx";
import { ShareButton } from "../ui/ShareButton.tsx";
import { ZONE_LIGHT } from "../ui/WildsControls.tsx";
import { genomeOf } from "../hero-genome.ts";
import { isDuel, KITS, readRemix, remixHref } from "../remix.ts";
import { FightRemix } from "./FightRemix.tsx";
import "./Fight.css";

const SIDES = ["A", "B"] as const;
const SPEEDS = [["Slow", 2], ["Normal", 1], ["Fast", 0.5]] as const;
const ROLLS = ["dodge", "variance", "crit", "stun"] as const;
// The stage is blank this long between two events, so the next event's animations start over.
const GAP = 120;
const CALLOUTS: Partial<Record<Kind, string>> = { crit: "Critical hit", dodge: "Dodged", stunned: "Stunned", burn: "Burn" };
const NO_HEROES: readonly Hero[] = [];
const unwatched = () => () => {};
const foe = (s: Side): Side => (s === 0 ? 1 : 0);

export function Fight({ route }: { route: string }) {
  const link = useMemo(() => parseFightLink(route), [route]);
  if ("error" in link) {
    return (
      <section className="card err-card" role="alert">
        <h1>This fight link cannot be replayed</h1>
        <p>{link.error}</p>
        <p className="muted">Ask the player for a fresh replay link.</p>
        <a className="btn primary" href="#/trials">Try the trials</a>
      </section>
    );
  }
  const params = new URLSearchParams(route.slice(route.indexOf("?") + 1));
  if (isDuel(link)) {
    const remix = readRemix(link, params);
    if (remix) return <FightRemix key={route} duel={link} rival={remix.rival} Player={BattlePlayer} />;
  }
  return <Player key={route} link={link} params={params} />;
}

/** The serial of the viewer's hatched hero that fights as `side`; a link names its fighters by genome only. */
function ownerOf(heroes: readonly Hero[], side: HeroSide | WildSide): bigint | undefined {
  if (!("genome" in side)) return undefined;
  const want = hex.encode(side.genome);
  return heroes.find((h) => {
    const g = genomeOf(h);
    return g !== null && hex.encode(g) === want;
  })?.serial;
}

/** The heroes the open wallet holds, or none while no wallet is open. */
function useHeroes(): readonly Hero[] {
  const game = useContext(GameContext);
  return useSyncExternalStore(game ? game.subscribe : unwatched, () => game?.snapshot.heroes ?? NO_HEROES);
}

interface PlayerProps {
  link: FightLink | FightReplay;
  autoPlay?: boolean;
  onFinish?: (result: FightReplay) => void;
  resultPanel?: ReactNode;
  spectator?: boolean;
  playerSide?: Side;
  hunt?: "pending" | "settled";
  children?: ReactNode;
}

export function BattlePlayer(props: PlayerProps) {
  return <Player key={"seed" in props.link ? fightPath(props.link) : undefined} {...props} />;
}

function Player({ link, params, autoPlay, onFinish, resultPanel, hunt, spectator, playerSide = 0, children }: PlayerProps & { params?: URLSearchParams }) {
  const replayPage = params && "seed" in link ? link : undefined;
  // Seeded players are keyed by fight path. Hunt clock ticks rebuild the link but must never restart the move timer or its sound.
  const [initialReplay] = useState(() => "seed" in link ? replay(link) : link);
  const r = "seed" in link ? initialReplay : link;
  const heroes = useHeroes();
  const ownerA = useMemo(() => replayPage && ownerOf(heroes, replayPage.a), [heroes, replayPage]);
  const ownerB = useMemo(() => replayPage && ownerOf(heroes, replayPage.b), [heroes, replayPage]);
  const out = outcome(r, replayPage ? [ownerA !== undefined, ownerB !== undefined] : [!spectator && playerSide === 0, !spectator && playerSide === 1]);
  const { lines, ends } = useMemo(() => {
    let n = 0;
    return { lines: r.rounds.flatMap((round) => round.lines), ends: r.rounds.map((round) => (n += round.lines.length)) };
  }, [r]);
  // Frames: 0 is the start, frame n shows lines 1..n, then the K.O. or the decision, then the end.
  const total = lines.length, closing = total + 1, end = total + 2;
  const [still] = useState(() => matchMedia("(prefers-reduced-motion: reduce)").matches);
  const [inspect, setInspect] = useState(() => params ? readMove(params, total) : null);
  const [frame, setFrame] = useState(still || inspect !== null || (hunt && !autoPlay) ? end : 0);
  const [staged, setStaged] = useState(false);
  const [playing, setPlaying] = useState(Boolean(autoPlay && !still));
  const [speed, setSpeed] = useState(1);
  // Inspect finished fights independently of playback, rewards and the public replay log.
  const review = useMemo(() => frame === end ? fightReview(r) : null, [frame, end, r]);
  const moment = inspect !== null ? review?.moves[inspect] : undefined;
  const before = inspect ? review?.moves[inspect - 1]?.hp : undefined;
  const alreadyDown = before?.includes(0);
  const clip = useMomentPlayback(moment, !alreadyDown && !!moment?.hp.includes(0));
  const href = inspect && moment && "seed" in link && hunt !== "pending" ? momentHref(link, inspect) : undefined;
  const reported = useRef(false);

  useEffect(() => {
    if (frame === end && !reported.current) {
      reported.current = true;
      onFinish?.(r);
    }
  }, [frame, end, onFinish, r]);

  useEffect(() => {
    if (!playing) return;
    if (frame === end) {
      setPlaying(false);
      return;
    }
    const pace = frame === 0 ? 0 : frame <= total ? PACE[lines[frame - 1]!.kind] : PACE[r.over ? "ko" : "decision"];
    const t = staged
      ? setTimeout(() => setStaged(false), pace * SPEEDS[speed]![1])
      : setTimeout(() => {
        setFrame(frame + 1);
        setStaged(true);
      }, frame === 0 ? 480 * SPEEDS[speed]![1] : GAP);
    return () => clearTimeout(t);
  }, [playing, staged, frame, speed, end, total, lines, r]);

  const stops = [0, ...ends.slice(0, -1), end];
  const to = (f: number) => {
    setPlaying(false);
    setStaged(false);
    setFrame(f);
  };
  const play = () => {
    if (playing) return setPlaying(false);
    if (frame === end) to(0);
    setPlaying(true);
  };
  const shown = Math.min(frame, total);
  const touched = shown && ends.findIndex((n) => n >= shown) + 1;
  const done = ends.filter((n) => n <= shown).length;
  const now = done && ends[done - 1] === shown ? r.rounds[done - 1]!.state : null;
  const latest = lines[shown - 1];
  const event = staged && frame >= 1 && frame <= total ? lines[frame - 1] : undefined;
  const beat = still ? undefined : event;
  const audible = clip.phase === "impact" ? moment?.line : event;
  const rate = clip.phase ? clip.pace : SPEEDS[speed]![1];
  const lastCue = useRef<Line | undefined>(undefined);
  const performing = playing || !!clip.phase;
  useEffect(() => performing ? battleScore() : undefined, [performing]);
  useEffect(() => {
    if (!audible) { lastCue.current = undefined; return; }
    if (!performing || lastCue.current === audible) return;
    const cue = combatCue(audible, r.corners[audible.who].block.arts);
    const ms = still || cue === "stunned" ? 0 : cue === "dodge" ? 60 : 165;
    return impact(cue, ms * rate, () => { lastCue.current = audible; });
  }, [audible, performing, rate, r, still]);
  const names = [r.corners[0].name, r.corners[1].name] as const;
  const round = frame === end ? `Finished after round ${r.rounds.length}` : touched ? `Round ${touched} of ${r.rounds.length}` : "Before round 1";

  return (
    <>
      {replayPage && <header className="page-head fight-heading">
        <div><h1>Fight replay</h1><p className="muted">{r.corners[1].wild ? "Wilds" : "Arena"} · up to {replayPage.rounds} rounds</p></div>
        <ShareButton href={href ?? `#${fightPath(replayPage)}`} title="Arkade Heroes · Fight replay" copyOnly
          copied={href ? "Moment copied." : "Link copied."} />
      </header>}
      <section className="replay-shell" aria-label="The fight" data-paused={frame < end && staged && !playing}
        data-moment={clip.phase} data-after-ko={alreadyDown}
        style={{ "--fight-pace": rate } as CSSProperties}>
        <FightStage r={r} frame={inspect ?? frame}
          round={moment ? (moment.round ? `Round ${moment.round} of ${r.rounds.length}` : "Before round 1") : round}
          hp={clip.phase === "ready" ? before : moment?.hp ?? latest?.hp} state={moment ? null : now}
          beat={clip.phase === "ready" ? undefined : moment ? moment.line : beat}
          owners={[ownerA, ownerB]} before={clip.phase ? undefined : before} inspecting={!!moment && !clip.phase}
          closing={moment ? alreadyDown || ((!clip.phase || clip.phase === "fall") && moment.hp.includes(0)) : frame >= closing}
          decision={staged && !still && frame === closing && !r.over}
          outcome={frame === end && !moment ? (hunt ? { ...out, headline: `Hunt ${out.you}` } : out) : undefined} />
        <div className="fight-timeline" aria-hidden="true">
          {ends.map((last, i) => <i key={i} data-round={last <= (inspect ?? shown) ? "done" : i < (moment?.round ?? touched) ? "current" : "ahead"} />)}
        </div>
        {review && <MoveReview review={review} at={inspect} href={href} clip={clip}
          select={at => { clip.stop(); setInspect(at); }} />}
        <div hidden={!!moment}>
          {frame === end && resultPanel}
          <div className="fight-transport">
            <div className="fight-controls" role="group" aria-label="Replay controls">
              <Control off={frame === 0} onClick={() => to(0)} glyph="↺">Restart</Control>
              <Control off={frame === 0} onClick={() => to(stops.findLast((f) => f < frame) ?? 0)} glyph="‹">Step back</Control>
              <button type="button" className={frame === end && resultPanel ? "btn fight-play" : "btn primary fight-play"} onClick={play}>{playing ? "Pause" : frame === end ? "Replay" : "Play"}</button>
              <Control off={frame === end} onClick={() => to(stops.find((f) => f > frame) ?? end)} glyph="›">Step forward</Control>
              {hunt === "settled"
                ? <button type="button" className="btn fight-result" aria-label="Show result" aria-disabled={frame === end}
                    onClick={frame === end ? undefined : () => to(end)}>Result <span aria-hidden="true">»</span></button>
                : <Control off={frame === end} onClick={() => to(end)} glyph="»">Jump to the end</Control>}
            </div>
            <div className="fight-speeds" role="group" aria-label="Playback speed">
              {SPEEDS.map(([name], i) => (
                <button key={name} type="button" className="btn sm" aria-pressed={i === speed} onClick={() => setSpeed(i)}>{name}</button>
              ))}
            </div>
          </div>
          <ol className="fight-caption" role="log" aria-live="polite" aria-label={hunt ? "The fight" : "Current move"}>
            {(frame !== end || hunt) && <li key={frame}>{latest?.text ?? "Both fighters are ready."}</li>}
          </ol>
          {frame === end && <p className="fight-verdict" data-testid="fight-verdict" role="status">{hunt ? r.verdict : out.line}</p>}
          {frame === end && replayPage && (
            <div className="fight-next">
              {isDuel(replayPage) && <a className="btn primary" href={remixHref(replayPage)}>Free rematch at level 10</a>}
              {ownerA !== undefined || ownerB !== undefined
                ? <a className={isDuel(replayPage) ? "btn" : "btn primary"} href={r.corners[1].wild ? `#/hunt?hero=${ownerA}` : "#/arena"}>{r.corners[1].wild ? "Choose a hunt" : "Enter the arena"}</a>
                : <a className={isDuel(replayPage) ? "btn" : "btn primary"} href="#/trials">Play the trials</a>}
              <ShareButton href={`#${fightPath(replayPage)}`} label="Share replay" title="Watch my Arkade Heroes fight" />
            </div>
          )}
        </div>
      </section>
      {frame === end && children}
      {replayPage && <>
      <details className="fight-detail fight-log">
        <summary>Round by round</summary>
        {touched === 0 && <p className="muted">Play or step forward to see the moves.</p>}
          <ol>
            {r.rounds.slice(0, touched).map((round, j) => (
              <li key={round.round} data-testid="log-round">
                <h3 className="hud">Round {round.round + 1} · {names[round.first]} acts first</h3>
                <ul>{round.lines.slice(0, shown - (j ? ends[j - 1]! : 0)).map((line, i) => <li key={i}>{line.text}</li>)}</ul>
              </li>
            ))}
          </ol>
      </details>
      <details className="fight-detail">
        <summary>Fighter stats and arts</summary>
        <div className="grid two">
          <Numbers c={r.corners[0]} foe={r.corners[1]} side={0} />
          <Numbers c={r.corners[1]} foe={r.corners[0]} side={1} />
        </div>
      </details>
      <Proof r={r} link={replayPage} />
      </>}
    </>
  );
}

function Control({ off, onClick, glyph, children }: { off: boolean; onClick: () => void; glyph: string; children: string }) {
  return <button type="button" className="btn fight-control" aria-label={children} aria-disabled={off} onClick={off ? undefined : onClick} title={children} data-glyph={glyph}>
    <span className="sr-only">{children}</span>
  </button>;
}

const sideClass = (side: Side) => `side-${SIDES[side].toLowerCase()}`;

interface StageProps {
  r: FightReplay;
  frame: number;
  round: string;
  hp?: Line["hp"] | undefined;
  state?: readonly [FighterState, FighterState] | null;
  beat?: Line | undefined;
  before?: Line["hp"] | undefined;
  inspecting?: boolean;
  owners?: readonly [bigint | undefined, bigint | undefined];
  closing: boolean;
  decision?: boolean;
  outcome?: { headline: string; you?: string | null } | undefined;
}

export function FightStage({ r, frame, round, hp, state, beat, owners, closing, decision, outcome: result, before, inspecting }: StageProps) {
  const fallen = r.over && closing ? foe(r.winner) : undefined;
  const callout = beat && (beat.shielded ? (beat.kind === "crit" ? "Shielded crit" : "Shielded hit") : CALLOUTS[beat.kind] ?? beat.art);
  const attack = beat?.art && r.corners[beat.who].block.arts.find((art) => art.name === beat.art);
  return (
    <div className={`fight-stage${r.corners[1].wild ? " wild-stage" : ""}`} data-beat={beat?.kind} data-inspecting={inspecting}>
      <div className="fight-scene" aria-hidden="true"><i /><i /><i /></div>
      <p className="stage-round">{round}</p>
      <div className="corners">
        {r.corners.map((c, s) => (
          <CornerView key={s} c={c} side={s as Side} hp={hp?.[s] ?? c.block.hp} now={state?.[s] ?? null} serial={owners?.[s]} />
        ))}
      </div>
      <div className="ring">
        {frame === 0 && <span className="fight-vs" aria-hidden="true">VS</span>}
        {!inspecting && attack && beat && <i key={`arc-${frame}`} className={`fight-arc ${sideClass(beat.who)} ${attack.flags & F.MAG ? "magic" : "physical"}`}
          style={{ "--cast": ZONE_LIGHT[r.corners[beat.who].block.elem] } as CSSProperties} aria-hidden="true" />}
        {r.corners.map((c, s) => (
          <Frame key={s} c={c} side={s as Side} beat={beat} at={frame} fallen={fallen === s} won={!!result && r.winner === s} />
        ))}
        {beat && before && <div className="move-badges" aria-hidden="true">
          {([0, 1] as const).map(s => <span key={s} data-loss={before[s] > beat.hp[s]}>{moveBadge(beat, s, before)}</span>)}
        </div>}
        <div className="callouts" aria-hidden="true">
          {beat && <span key={frame} className={`callout ${beat.kind}`} data-testid="callout">
            {callout}{beat.art && callout !== beat.art && <small>{beat.art}</small>}
          </span>}
          {decision && <span className="callout" data-testid="callout">Decision</span>}
          {result && <span className={`callout headline ${result.you ?? ""}`} data-testid="headline">{result.headline}</span>}
        </div>
        {beat?.kind === "crit" && <i key={`shock-${frame}`} className="shock" aria-hidden="true" />}
      </div>
    </div>
  );
}

function Frame({ c, side, beat, at, fallen, won }: { c: Corner; side: Side; beat: Line | undefined; at: number; fallen: boolean; won: boolean }) {
  const kind = beat?.kind, mine = beat?.who === side;
  const acts = mine && (kind === "hit" || kind === "crit" || kind === "dodge");
  const struck = kind === "burn" ? mine : !mine && (kind === "hit" || kind === "crit");
  const shield = (mine && beat?.shield) || (struck && beat?.shielded);
  const fx = [acts && "act", struck && "hit", struck && kind === "crit" && "crit", !mine && kind === "dodge" && "dodge", mine && kind === "stunned" && "stun", fallen && "ko", won && "win"];
  return (
    <div className={["frame", sideClass(side), ...fx].filter(Boolean).join(" ")}>
      <div className="fight-sprite"><Creature genome={c.genome} label={c.title} transparent wild={Boolean(c.wild)} /></div>
      {struck && <i key={`impact-${at}`} className={`fight-impact ${kind}`} aria-hidden="true" />}
      {shield && <i key={`shield-${at}`} className="fight-shield" aria-hidden="true" />}
      {won && <i className="fight-winning" aria-hidden="true" />}
      {struck && beat?.dmg ? <span key={at} className={`dmg ${kind}`} aria-hidden="true">−{beat.dmg}</span> : null}
      {acts && beat?.heal ? <span key={at} className="heal" aria-hidden="true">+{beat.heal}</span> : null}
      {fallen && <span className="ko-mark" data-testid="ko" aria-hidden="true">K.O.</span>}
    </div>
  );
}

function CornerView({ c, side, hp, now, serial }: { c: Corner; side: Side; hp: number; now: FighterState | null; serial: bigint | undefined }) {
  const marks = [
    now && now.burn > 0 && `Burning, ${now.burn} round${now.burn === 1 ? "" : "s"} left`,
    now && now.shield > 0 && "Shielded",
    now && now.stun > 0 && "Stunned",
  ].filter((m): m is string => typeof m === "string");
  return (
    <div className={`corner ${sideClass(side)}`} data-low={hp * 4 <= c.block.hp}>
      <p className="corner-tags">
        <span className="side-tag">{c.wild ? `Depth ${c.wild.depth}` : `Side ${SIDES[side]}`} · Lv {c.level}</span>
        {c.item ? <span className="corner-item" title={c.title}><GearGlyph kind={c.item} />{KITS[c.item - 1]}</span> : null}
        {serial !== undefined && <span className="chip mine">Your hero {serialLabel(serial)}</span>}
      </p>
      <h2 title={c.title}>{c.wild ? c.name : c.name === `Hero ${SIDES[side]}` ? `${ELEMENTS[c.block.elem]} hero` : c.name}</h2>
      <div className="hp-bar" style={{ "--life": `${(100 * hp) / c.block.hp}%` } as CSSProperties} aria-hidden="true"><span /></div>
      <p className="hp-num mono"><b data-testid={`hp-${SIDES[side].toLowerCase()}`}>{hp}</b> / {c.block.hp} HP</p>
      {marks.length > 0 && <ul className="marks" aria-label={`${c.name}: in force`}>{marks.map((m) => <li key={m}>{m}</li>)}</ul>}
    </div>
  );
}

const artWords = (a: Art) => [
  a.flags & F.MAG ? "magic, Magic against Defence" : "physical, Attack against Defence",
  a.crit > 0 && `+${a.crit} in 256 critical hit chance`,
  (a.flags & F.BURN) > 0 && `sets the foe burning for ${K.BURN_ROUNDS} rounds`,
  (a.flags & F.DRAIN) > 0 && "heals half the damage it deals",
  (a.flags & F.SHIELD) > 0 && "halves the hits on its user until the end of the next round",
  (a.flags & F.STUN) > 0 && `stuns on a roll under ${a.param} in 256`,
].filter((w): w is string => typeof w === "string").join(", ");

function Numbers({ c, foe, side }: { c: Corner; foe: Corner; side: Side }) {
  const b = c.block, f = foe.block;
  const stats = [["Hit points", b.hp], ["Attack", b.atk], ["Magic", b.mag], ["Defence", b.def], ["Initiative", b.init], ["Grace", b.grace], ["Fortune", b.fortune]] as const;
  return (
    <section className="card" aria-labelledby={`numbers-${side}`}>
      <h2 id={`numbers-${side}`}>Side {SIDES[side]}: {c.title}</h2>
      <div className="kv">
        {stats.map(([k, v]) => <div key={k}><span>{k}</span><b className="mono">{v}</b></div>)}
        <div><span>Element</span><b>{ELEMENTS[b.elem]}, {tierName(b.elemTier)}</b></div>
      </div>
      <h3 className="hud">Arts</h3>
      <ol className="arts">
        {b.arts.map((a, i) => <li key={i}><b>{a.name}</b>, power {a.power}: {artWords(a)}.</li>)}
      </ol>
      <p className="muted">Temper: {PATTERNS[b.pattern]!.map((i, n) => `round ${n + 1} ${b.arts[i].name}`).join(", ")}, then again from round 4.</p>
      <h3 className="hud">Against {foe.name}</h3>
      <div className="kv">
        <div><span>Critical hit chance</span><b className="mono">{critOf(b, f)} in 256</b></div>
        <div><span>Its attacks dodged</span><b className="mono">{dodgeOf(f, b)} in 256</b></div>
        <div><span>Elemental damage</span><b className="mono">{ringPct(b, f)}%</b></div>
      </div>
      {c.wild && <Made c={c} wild={c.wild} />}
    </section>
  );
}

function Made({ c, wild }: { c: Corner; wild: NonNullable<Corner["wild"]> }) {
  const raw = K.DEPTH_LEVELS * wild.depth - K.DEPTH_OFFSET + wild.roll;
  return (
    <>
      <h3 className="hud">How it was made</h3>
      <p className="muted">Its genome is sha256(seed ‖ "wild"), each byte mod {COMMON}, with its element set to {ELEMENTS[wild.element]}:</p>
      <p className="mono fight-hex">{hex.encode(c.genome)}</p>
      <p className="muted">
        Its level is {K.DEPTH_LEVELS} × depth {wild.depth} − {K.DEPTH_OFFSET} + a roll of {wild.roll} (the first byte of
        sha256(seed ‖ "depth") mod {K.DEPTH_SPREAD}) = {raw}{raw === c.level ? "" : `, kept within 0 to ${K.LEVEL_CAP}: ${c.level}`}.
      </p>
      <p className="muted">Its hit points are {K.MONSTER_HP_PCT}% of a hero's with that genome and level: {block(c.genome, c.level).hp} becomes {c.block.hp}.</p>
    </>
  );
}

function Rolls({ round }: { round: Round }) {
  const actors = [round.first, round.first === 0 ? 1 : 0] as const;
  const label = (i: number) => (i < 2 ? `${SIDES[i]} first-actor` : `${SIDES[actors[i < 6 ? 0 : 1]]} ${ROLLS[(i - 2) % 4]}`);
  return (
    <li>
      <span className="dot info" />
      <span>Round {round.round + 1}: sha256(seed ‖ u32le({round.round}))</span>
      <code className="mono hexv rolls">
        {[...round.rolls.subarray(0, 10)].map((v, i) => (
          <span key={i} className="roll"><b>{hex.encode(Uint8Array.of(v))} = {v}</b><small>{label(i)}</small></span>
        ))}
        <span className="unused">{hex.encode(round.rolls.subarray(10))}</span>
      </code>
    </li>
  );
}

function Proof({ r, link }: { r: FightReplay; link: FightLink }) {
  return (
    <details className="fight-detail">
      <summary>Proof of the fight</summary>
      <div className="kv"><div><span>Seed</span><b className="mono fight-hex">{hex.encode(link.seed)}</b></div></div>
      <p className="muted">
        Round n's 32 bytes are sha256(seed ‖ u32le(n − 1)). Bytes 0 and 1 are side A's and side B's first-actor rolls; bytes 2 to 5
        are the first actor's dodge, variance, crit and stun rolls, and bytes 6 to 9 the second actor's. The other 22 are not used.
      </p>
      <ol className="checks">{r.rounds.map((round) => <Rolls key={round.round} round={round} />)}</ol>
      <p className="status-line"><span className="dot ok" />Every number on this page was computed in your browser from the seed and the two fighters in the link.</p>
    </details>
  );
}
