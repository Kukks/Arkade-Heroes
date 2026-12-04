import { useContext, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { hex } from "@scure/base";
import { F, K, PATTERNS, block, critOf, dodgeOf, ringPct, type Art, type FighterState, type Side } from "../../engine/fight.ts";
import { COMMON, ELEMENTS } from "../../engine/genome.ts";
import type { Hero } from "../../world/ledger.ts";
import { fightPath, parseFightLink, type FightLink, type HeroSide, type WildSide } from "../fight-link.ts";
import { PACE, outcome, replay, type Corner, type FightReplay, type Kind, type Line, type Round } from "../fight-replay.ts";
import { Creature } from "../render/Creature.tsx";
import { GameContext } from "../state.ts";
import { serialLabel, tierName } from "../ui/HeroCard.tsx";
import { genomeOf } from "./Summon.tsx";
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
        <p className="muted">A fight link reads #/fight?seed=…&amp;a=…&amp;b=…&amp;rounds=…</p>
      </section>
    );
  }
  return <Replay link={link} />;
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

function Replay({ link }: { link: FightLink }) {
  const r = useMemo(() => replay(link), [link]);
  const heroes = useHeroes();
  const ownerA = useMemo(() => ownerOf(heroes, link.a), [heroes, link]);
  const ownerB = useMemo(() => ownerOf(heroes, link.b), [heroes, link]);
  const out = outcome(r, [ownerA !== undefined, ownerB !== undefined]);
  const { lines, ends } = useMemo(() => {
    let n = 0;
    return { lines: r.rounds.flatMap((round) => round.lines), ends: r.rounds.map((round) => (n += round.lines.length)) };
  }, [r]);
  // Frames: 0 is the start, frame n shows lines 1..n, then the K.O. or the decision, then the end.
  const total = lines.length, closing = total + 1, end = total + 2;
  const [still] = useState(() => matchMedia("(prefers-reduced-motion: reduce)").matches);
  const [frame, setFrame] = useState(still ? end : 0);
  const [staged, setStaged] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(1);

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
      }, frame === 0 ? 0 : GAP);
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
  const now = done ? r.rounds[done - 1]!.state : null;
  const hp = shown ? lines[shown - 1]!.hp : [r.corners[0].block.hp, r.corners[1].block.hp] as const;
  const beat = staged && !still && frame >= 1 && frame <= total ? lines[frame - 1] : undefined;
  const fallen = r.over && frame >= closing ? foe(r.winner) : undefined;
  const names = [r.corners[0].name, r.corners[1].name] as const;

  return (
    <>
      <header className="page-head">
        <h1>Fight replay</h1>
        <span className="chip">up to {link.rounds} rounds</span>
      </header>
      <section className="card" aria-label="The fight">
        <div className="ring">
          {r.corners.map((c, s) => (
            <Frame key={s} c={c} side={s as Side} beat={beat} at={frame} fallen={fallen === s} won={frame === end && r.winner === s} />
          ))}
          <div className="callouts" aria-hidden="true">
            {beat && <span key={frame} className={`callout ${beat.kind}`} data-testid="callout">{CALLOUTS[beat.kind] ?? beat.art}</span>}
            {staged && !still && frame === closing && !r.over && <span className="callout" data-testid="callout">Decision</span>}
            {frame === end && <span className={`callout headline ${out.you ?? ""}`} data-testid="headline">{out.headline}</span>}
          </div>
          {beat?.kind === "crit" && <i key={frame} className="shock" aria-hidden="true" />}
        </div>
        <div className="corners">
          {r.corners.map((c, s) => (
            <CornerView key={s} c={c} side={s as Side} hp={hp[s]!} now={now ? now[s]! : null} serial={s ? ownerB : ownerA} />
          ))}
        </div>
        <p className="hud round-at">
          {frame === end ? `Finished after round ${r.rounds.length}` : touched ? `Round ${touched} of ${r.rounds.length}` : "Before round 1"}
        </p>
        <div className="btn-row">
          <Control off={frame === 0} onClick={() => to(0)}>Restart</Control>
          <Control off={frame === 0} onClick={() => to(stops.findLast((f) => f < frame) ?? 0)}>Step back</Control>
          <button type="button" className="btn primary" onClick={play}>{playing ? "Pause" : "Play"}</button>
          <Control off={frame === end} onClick={() => to(stops.find((f) => f > frame) ?? end)}>Step forward</Control>
          <Control off={frame === end} onClick={() => to(end)}>Jump to the end</Control>
        </div>
        <div className="btn-row" role="group" aria-labelledby="speed-label">
          <span id="speed-label" className="hud">Speed</span>
          {SPEEDS.map(([name], i) => (
            <button key={name} type="button" className="btn sm" aria-pressed={i === speed} onClick={() => setSpeed(i)}>{name}</button>
          ))}
        </div>
        <div className="fight-log" role="log" aria-live="polite" aria-label="Round log">
          <ol>
            {r.rounds.slice(0, touched).map((round, j) => (
              <li key={round.round} data-testid="log-round">
                <h3 className="hud">Round {round.round + 1} · {names[round.first]} acts first</h3>
                <ul>{round.lines.slice(0, shown - (j ? ends[j - 1]! : 0)).map((line, i) => <li key={i}>{line.text}</li>)}</ul>
              </li>
            ))}
          </ol>
          {frame === end && <p className="status-line fight-verdict" data-testid="fight-verdict"><span className={out.you === "lost" ? "dot bad" : "dot ok"} />{out.line}</p>}
        </div>
      </section>
      <div className="grid two">
        <Numbers c={r.corners[0]} foe={r.corners[1]} side={0} />
        <Numbers c={r.corners[1]} foe={r.corners[0]} side={1} />
      </div>
      <Proof r={r} link={link} />
    </>
  );
}

function Control({ off, onClick, children }: { off: boolean; onClick: () => void; children: ReactNode }) {
  // aria-disabled, not disabled: a disabled button drops the keyboard focus that just pressed it.
  return <button type="button" className="btn" aria-disabled={off} onClick={off ? undefined : onClick}>{children}</button>;
}

const sideClass = (side: Side) => `side-${SIDES[side].toLowerCase()}`;

/** A fighter's portrait: the effects of the event on stage, then the K.O. or the win once the fight is decided. */
function Frame({ c, side, beat, at, fallen, won }: { c: Corner; side: Side; beat: Line | undefined; at: number; fallen: boolean; won: boolean }) {
  const kind = beat?.kind, mine = beat?.who === side;
  const acts = mine && (kind === "hit" || kind === "crit" || kind === "dodge");
  const struck = kind === "burn" ? mine : !mine && (kind === "hit" || kind === "crit");
  const fx = [acts && "act", struck && "hit", struck && kind === "crit" && "crit", !mine && kind === "dodge" && "dodge", fallen && "ko", won && "win"];
  return (
    <div className={["frame", sideClass(side), ...fx].filter(Boolean).join(" ")}>
      <Creature genome={c.genome} label={c.title} />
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
    <div className={`corner ${sideClass(side)}`}>
      <p className="corner-tags">
        <span className="side-tag">Side {SIDES[side]}</span>
        {serial !== undefined && <span className="chip mine">Your hero {serialLabel(serial)}</span>}
      </p>
      <h2>{c.title}</h2>
      <div className="hp-bar" aria-hidden="true"><span style={{ width: `${(100 * hp) / c.block.hp}%` }} /></div>
      <p className="hp-num mono"><b data-testid={`hp-${SIDES[side].toLowerCase()}`}>{hp}</b> / {c.block.hp} hit points</p>
      {marks.length
        ? <ul className="chips marks" aria-label={`${c.name}: in force`}>{marks.map((m) => <li key={m} className="chip">{m}</li>)}</ul>
        : <p className="muted marks">No effects in force</p>}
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
  const url = `${location.origin}${location.pathname}#${fightPath(link)}`;
  const [copied, setCopied] = useState("");
  const copy = () => Promise.resolve()
    .then(() => navigator.clipboard.writeText(url))
    .then(() => "Link copied.", () => "Could not copy. Select the link and copy it.")
    .then(setCopied);
  return (
    <section className="card" aria-labelledby="fight-proof-title">
      <h2 id="fight-proof-title">Proof of the fight</h2>
      <div className="kv"><div><span>Seed</span><b className="mono fight-hex">{hex.encode(link.seed)}</b></div></div>
      <p className="muted">
        Round n's 32 bytes are sha256(seed ‖ u32le(n − 1)). Bytes 0 and 1 are side A's and side B's first-actor rolls; bytes 2 to 5
        are the first actor's dodge, variance, crit and stun rolls, and bytes 6 to 9 the second actor's. The other 22 are not used.
      </p>
      <ol className="checks">{r.rounds.map((round) => <Rolls key={round.round} round={round} />)}</ol>
      <p className="status-line"><span className="dot ok" />Every number on this page was computed in your browser from the seed and the two fighters in the link.</p>
      <div className="addr-box">
        <span className="addr mono">{url}</span>
        <button type="button" className="btn sm" onClick={() => void copy()}>Copy link</button>
      </div>
      <p className="status-line" role="status">{copied}</p>
    </section>
  );
}
