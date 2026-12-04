import { useEffect, useMemo, useState, type ReactNode } from "react";
import { hex } from "@scure/base";
import { F, K, PATTERNS, block, critOf, dodgeOf, ringPct, type Art, type FighterState, type Side } from "../../engine/fight.ts";
import { COMMON, ELEMENTS } from "../../engine/genome.ts";
import { fightPath, parseFightLink, type FightLink } from "../fight-link.ts";
import { replay, type Corner, type FightReplay, type Round } from "../fight-replay.ts";
import { Creature } from "../render/Creature.tsx";
import { tierName } from "../ui/HeroCard.tsx";
import "./Fight.css";

const SIDES = ["A", "B"] as const;
const SPEEDS = [["Slow", 1600], ["Normal", 900], ["Fast", 400]] as const;
const ROLLS = ["dodge", "variance", "crit", "stun"] as const;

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

function Replay({ link }: { link: FightLink }) {
  const r = useMemo(() => replay(link), [link]);
  const end = r.rounds.length;
  const [pos, setPos] = useState(() => (matchMedia("(prefers-reduced-motion: reduce)").matches ? end : 0));
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(1);

  useEffect(() => {
    if (!playing) return;
    if (pos >= end) {
      setPlaying(false);
      return;
    }
    const t = setTimeout(() => setPos(pos + 1), SPEEDS[speed]![1]);
    return () => clearTimeout(t);
  }, [playing, pos, end, speed]);

  const to = (p: number) => {
    setPlaying(false);
    setPos(p);
  };
  const play = () => {
    if (playing) return setPlaying(false);
    if (pos === end) setPos(0);
    setPlaying(true);
  };
  const now = pos ? r.rounds[pos - 1]!.state : null;
  const names = [r.corners[0].name, r.corners[1].name] as const;

  return (
    <>
      <header className="page-head">
        <h1>Fight replay</h1>
        <span className="chip">up to {link.rounds} rounds</span>
      </header>
      <section className="card" aria-label="The fight">
        <div className="corners">
          {r.corners.map((c, s) => <CornerView key={s} c={c} side={s as Side} now={now ? now[s]! : null} />)}
        </div>
        <p className="hud round-at">{pos ? `Round ${pos} of ${end}` : "Before round 1"}</p>
        <div className="btn-row">
          <Control off={pos === 0} onClick={() => to(0)}>Restart</Control>
          <Control off={pos === 0} onClick={() => to(pos - 1)}>Step back</Control>
          <button type="button" className="btn primary" onClick={play}>{playing ? "Pause" : "Play"}</button>
          <Control off={pos === end} onClick={() => to(pos + 1)}>Step forward</Control>
          <Control off={pos === end} onClick={() => to(end)}>Jump to the end</Control>
        </div>
        <div className="btn-row" role="group" aria-labelledby="speed-label">
          <span id="speed-label" className="hud">Speed</span>
          {SPEEDS.map(([name], i) => (
            <button key={name} type="button" className="btn sm" aria-pressed={i === speed} onClick={() => setSpeed(i)}>{name}</button>
          ))}
        </div>
        <div className="fight-log" role="log" aria-live="polite" aria-label="Round log">
          <ol>
            {r.rounds.slice(0, pos).map((round) => (
              <li key={round.round} data-testid="log-round">
                <h3 className="hud">Round {round.round + 1} · {names[round.first]} acts first</h3>
                <ul>{round.lines.map((line, i) => <li key={i}>{line.text}</li>)}</ul>
              </li>
            ))}
          </ol>
          {pos === end && <p className="status-line fight-verdict" data-testid="fight-verdict"><span className="dot ok" />{r.verdict}</p>}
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

function CornerView({ c, side, now }: { c: Corner; side: Side; now: FighterState | null }) {
  const hp = now ? now.hp : c.block.hp;
  const marks = [
    now && now.burn > 0 && `Burning, ${now.burn} round${now.burn === 1 ? "" : "s"} left`,
    now && now.shield > 0 && "Shielded",
    now && now.stun > 0 && "Stunned",
  ].filter((m): m is string => typeof m === "string");
  return (
    <div className="corner">
      <Creature genome={c.genome} label={c.title} />
      <span className="hud">Side {SIDES[side]}</span>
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
