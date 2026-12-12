import { useEffect, useMemo, useState, type CSSProperties } from "react";
import { ELEMENTS, elementOf } from "../../engine/genome.ts";
import { historyOf, type History } from "../../world/graves.ts";
import { publicHeroBySerial } from "../../world/heroes.ts";
import type { Hero } from "../../world/ledger.ts";
import type { World } from "../../world/world.ts";
import { extendHistory, masteryHunt, masteryOf } from "../mastery.ts";
import { plain } from "../plain.ts";
import { GearGlyph } from "./GearGlyph.tsx";
import { Rune, ZONE_LIGHT } from "./WildsControls.tsx";
import "./Mastery.css";

type Subject = { world: World; serial: bigint; hero?: Hero };
type Checked = { coin: string; history: History; xp: bigint };
const checked = new WeakMap<World, Map<bigint, Checked>>();

export function useMastery(world: World, serial: bigint, hero?: Hero) {
  const coin = hero?.coin.txid;
  const [request, setRequest] = useState<{ earlier?: Checked }>({});
  const [last, setLast] = useState<{
    world: World; serial: bigint; coin: string | undefined; result?: Checked; error?: string; busy?: boolean;
  }>();
  const current = last?.world === world && last.serial === serial && last.coin === coin ? last : undefined;
  useEffect(() => {
    let live = true;
    const target = { world, serial, coin };
    const cache = checked.get(world) ?? new Map<bigint, Checked>();
    checked.set(world, cache);
    const previous = cache.get(serial);
    const earlier = request.earlier && request.earlier === previous && (!coin || coin === previous.coin) ? previous : undefined;
    async function read() {
      const shown = hero ?? await publicHeroBySerial(world, serial);
      if (!shown || shown.serial !== serial) throw new Error("Missing hero");
      if (!earlier && previous?.coin === shown.coin.txid) return previous;
      const page = await historyOf(world, serial, 10, earlier?.history.cursor);
      let history = page;
      if (earlier) history = extendHistory(earlier.history, page);
      else if (page.older && previous && page.outings.some((o) => previous.history.outings.some((p) => p.txid === o.txid))) {
        history = extendHistory(page, previous.history);
      }
      return { coin: shown.coin.txid, xp: shown.state.xp as bigint, history };
    }
    setLast({ ...target, busy: true, ...(earlier && { result: earlier }) });
    void read().then((result) => {
      if (!live) return;
      if (cache.size >= 32 && !cache.has(serial)) cache.delete(cache.keys().next().value!);
      cache.set(serial, result);
      setLast({ ...target, result });
    }, (reason: unknown) => {
      if (live) setLast({ ...target, error: plain("Could not read the battle record", reason), ...(earlier && { result: earlier }) });
    });
    return () => { live = false; };
  }, [world, serial, coin, request]);

  const result = current?.result;
  const value = useMemo(() => result && masteryOf(result.xp, result.history, !!world.manifest.gear), [result, world]);
  return {
    value, history: result?.history, error: current?.error, busy: current?.busy ?? !current,
    retry: () => setRequest(result ? { earlier: result } : {}),
  };
}

export type MasteryRead = ReturnType<typeof useMastery>;

export function Crest({ tier }: { tier: number }) {
  return (
    <svg className="mastery-crest" viewBox="0 0 42 39" shapeRendering="crispEdges" aria-hidden="true">
      <path fill="currentColor" d="M1 7h8v4h24V7h8v6h-3v4h-3v4h-4v4H11v-4H7v-4H4v-4H1z" />
      <path fill="var(--bg)" d="M8 3h7V1h12v2h7v22h-3v4h-4v3h-3v3h-6v-3h-3v-3h-4v-4H8z"/>
      <path fill="currentColor" d="M10 5h7V3h8v2h7v18h-3v4h-4v3h-3v2h-2v-2h-3v-3h-4v-4h-3z"/>
      <path fill="var(--bg)" opacity=".7" d="M13 8h6V6h4v2h6v13h-3v4h-4v3h-2v-3h-4v-4h-3z"/>
      <path fill="currentColor" d="M20 9h2v3h2v2h3v2h-3v2h-2v4h-2v-4h-2v-2h-3v-2h3v-2h2z"/>
      {Array.from({ length: tier }, (_, i) => <rect key={i} x={16 + i * 5 - (tier - 3) * 2.5 - 1} y="36" width="3" height="3" fill="currentColor" />)}
    </svg>
  );
}

export function MasteryView({ read, world, serial, hero, owned = false, compact = false }: Subject & {
  read: MasteryRead; compact?: boolean; owned?: boolean;
}) {
  const { value: m, busy, error, retry } = read;
  const more = error || m?.older;
  const foot = <div className="mastery-source">
    {error ? <span role="alert">{error}</span> : m && <span>{m.outings} {m.outings === 1 ? "outing" : "outings"} checked{m.older && " · Partial score"}</span>}
    {busy ? <span role="status">Reading battles…</span> : more &&
      <button type="button" onClick={retry}>{error ? "Try again" : "Check older fights"}</button>}
  </div>;
  if (!m) return foot;
  const gear = world.manifest.gear;
  const target = hero && masteryHunt(m, elementOf(hero.sheet.genome as Uint8Array));
  const hunt = (element: number, depth: number) => `#/hunt?hero=${serial}&element=${element}&depth=${depth}`;
  const arena = `#/arena?hero=${serial}`;
  const goal = target
    ? <a href={hunt(target.element, target.depth)}><Rune element={target.element} /> Hunt {ELEMENTS[target.element]} at depth {target.depth} · {m.older && "up to "}+{target.gain} on win →</a>
    : m.rivals < 4 ? <a href={arena}>Beat a new rival →</a>
    : gear && m.equipment < 20 ? <a href={`#/hero/${serial}?panel=kit`}>Choose another item →</a>
    : m.nextLevel ? <a href={`#/hunt?hero=${serial}`}>Reach level {m.nextLevel} →</a> : null;

  return (
    <section className={compact ? "mastery mastery-mini" : "mastery"} data-tier={m.tier} aria-label="Mastery">
      <div className="mastery-head">
        <Crest tier={m.tier} />
        <div className="mastery-title"><span>Mastery</span><strong>{m.rank}</strong></div>
        <div className="mastery-meter">
          <div><b>{m.score}{m.older && "+"} / 100</b>{!compact && m.next && <span>{m.next.at - m.score} to {m.next.name}</span>}</div>
          <div aria-hidden="true"><i style={{ width: `${m.score}%` }} /></div>
        </div>
        {!compact && owned && goal && <div className="mastery-goal">{goal}</div>}
      </div>
      {!compact && <details>
        <summary>Mastery goals</summary>
        <div className="mastery-track">
          <strong>Wilds <b>{m.wilds}/{m.depths.length * ELEMENTS.length}</b></strong>
          <span>Win at depths {m.depths.join(", ")} in each zone. Deeper wins count for every lower mark.</span>
          <div className="mastery-zones">
            {m.zones.map(({ element, points, next }) => {
              const name = ELEMENTS[element];
              const style = { "--zone": ZONE_LIGHT[element] } as CSSProperties;
              const contents = <><Rune element={element} /> {name}
                <span aria-hidden="true">{m.depths.map((d, i) => <i key={d} data-on={i < points} />)}</span>
                <span className="sr-only">{points} of {m.depths.length} marks</span></>;
              return owned && next
                ? <a key={element} style={style} href={hunt(element, next)} aria-label={`Hunt ${name} at depth ${next}, ${points} of ${m.depths.length} marks`}>{contents}</a>
                : <span key={element} style={style}>{contents}</span>;
            })}
          </div>
        </div>
        <div className="mastery-track">
          <strong>Arena <b>{m.arena}/{gear ? 28 : 40}</b></strong>
          <span>Beat four heroes from four other wallets, each at least 90% of your equipped rating. Both players should turn off auto-concede. No stake needed.</span>
          {owned && m.rivals < 4 && <a href={arena}>Find a rival →</a>}
        </div>
        {gear && <div className="mastery-track">
          <strong>Equipment <b>{m.equipment}/20</b></strong>
          <span>Win qualifying duels with each item active. Each distinct rival unlocks credit for one item.</span>
          <div className="mastery-gear">{gear.kinds.map((kind, i) =>
            <span key={i} data-complete={m.items.has(i + 1)}><GearGlyph kind={i + 1} />{kind.name} {m.items.has(i + 1) && "✓"}</span>)}</div>
          {owned && m.equipment < 20 && <a href={`#/hero/${serial}?panel=kit`}>Open kit →</a>}
        </div>}
        <div className="mastery-track">
          <strong>Training <b>{m.training}/20</b></strong>
          <span>{m.nextLevel ? `Reach level ${m.nextLevel} for another point.` : "Maximum training reached."} Mastery awards a title and leaves combat stats unchanged.</span>
        </div>
      </details>}
      {foot}
    </section>
  );
}

export function Mastery({ world, serial, hero, compact = false }: Subject & { compact?: boolean }) {
  const read = useMastery(world, serial, hero);
  return <MasteryView world={world} serial={serial} compact={compact} read={read} />;
}
