import { useMemo, useState, type CSSProperties, type FormEvent } from "react";
import { hex } from "@scure/base";
import { Mode } from "@arkade/packet-state";
import { levelOf } from "../../engine/fight.ts";
import { ELEMENTS, elementOf } from "../../engine/genome.ts";
import { heroBySerial } from "../../world/heroes.ts";
import { CARRIER, ENERGY_CAP, ENERGY_RATE, XP_PER_ENERGY, energyAt, enterDigest } from "../../world/kernel.ts";
import type { Hero } from "../../world/ledger.ts";
import type { Signer } from "../../world/tx.ts";
import { HUNT_ENERGY, HUNT_LEAD, MAX_DEPTH, enterHunt, huntTerms, stockCoins } from "../../world/wilds.ts";
import { isEgg, nowSeconds } from "../game.ts";
import { nextAction } from "../modules.ts";
import { HuntSession } from "../panels/HuntSession.tsx";
import { BUSY, LENGTH, VALID_FOR, afterSubmit, follow, followed, huntOdds, huntOf, lootOf, nonceOf, refusal, type Entry } from "../panels/hunt.ts";
import { anyClaimed } from "../panels/purse.ts";
import { plain } from "../plain.ts";
import { Creature } from "../render/Creature.tsx";
import { go, sats, useGame, useNow, useSnapshot } from "../state.ts";
import { Problem, serialLabel } from "../ui/HeroCard.tsx";
import { PracticeButton } from "../ui/PracticeCard.tsx";
import { SignSheet } from "../ui/SignSheet.tsx";
import { WildsControls, WildsSite, ZONE_LIGHT } from "../ui/WildsControls.tsx";
import { useWorldContent } from "../world-content.ts";
import { genomeOf } from "./Summon.tsx";
import { HuntTrail, HuntXp } from "./HuntTrail.tsx";
import { forgeGoal, type ForgeGoal } from "./forge-goal.ts";
import { HuntGoal } from "./HuntGoal.tsx";
import "./Hunt.css";

const selection = (value: string | null, max: number) =>
  value && /^(0|[1-9]\d*)$/.test(value) && Number(value) <= max ? Number(value) : 0;
const clock = (unix: bigint) => new Date(Number(unix) * 1000).toLocaleTimeString("en-GB");
const HUNT_XP = HUNT_ENERGY * XP_PER_ENERGY;

export function Hunt({ route }: { route: string }) {
  const query = new URLSearchParams(route.split("?")[1]);
  const serial = query.get("hero");
  const goal = forgeGoal(useGame().world.manifest.gear, query);
  query.delete("forge");
  const picker = goal ? `/hunt?forge=${goal.kind}` : "/hunt";
  return (
    <>
      <header className="page-head hunt-heading">
        <h1>Hunt</h1>
        {serial && <a className="hunt-change" href={`#${picker}`}>Change hero</a>}
      </header>
      {serial && /^\d+$/.test(serial)
        ? <HuntWith key={query.toString()} serial={BigInt(serial)} query={query} goal={goal} picker={picker} />
        : <Pick goal={goal} />}
    </>
  );
}

const NotLoaded = ({ error }: { error: string | null }) => (error
  ? <p className="status-line" role="alert"><span className="dot bad" />{error}. Trying again.</p>
  : <p className="status-line"><span className="dot wait" />Reading the ledger…</p>);

function Pick({ goal }: { goal: ForgeGoal | undefined }) {
  const game = useGame();
  const snap = useSnapshot(game);
  const now = useNow();
  if (!snap.loaded) return <NotLoaded error={snap.refreshError} />;
  const hatched = snap.heroes.filter((h) => !isEgg(h));
  return (
    <>
      <div className="hunt-trailhead">
        <h2>Into the Wilds</h2>
        <p>Win TROPHY for {goal?.name ?? "the forge"}. Each hunt costs {String(HUNT_ENERGY)} energy and earns {String(HUNT_XP)} XP.</p>
      </div>
      {hatched.length === 0 ? (
        <section className="hunt-empty">
          <h2>No hero can hunt yet</h2>
          <div className="btn-row">
            {snap.heroes[0]
              ? <a className="btn primary" href={`#/hero/${snap.heroes[0].serial}`}>Watch the egg</a>
              : <a className="btn primary" href="#/summon">Summon a hero</a>}
            <a className="btn" href="#/trials">Play the trials</a>
          </div>
        </section>
      ) : (
        <div className="hunt-pick" data-testid="hunt-pick">
          <h2>Choose your hunter</h2>
          {hatched.map((h) => {
            const genome = genomeOf(h)!;
            const zone = elementOf(genome);
            return (
              <button type="button" key={h.serial.toString()} onClick={() => go(`/hunt?hero=${h.serial}${goal ? `&depth=1&forge=${goal.kind}` : ""}`)} style={{ "--wild-zone": ZONE_LIGHT[zone] } as CSSProperties}>
                <Creature genome={genome} transparent />
                <span><b>{ELEMENTS[zone]} {serialLabel(h.serial)}</b>Level {levelOf(h.state.xp as bigint)}</span>
                <span><b>{String(energyAt(h.state, now))} energy</b>{nextAction(game.world, h, now)?.text}</span>
                <span aria-hidden="true">›</span>
              </button>
            );
          })}
        </div>
      )}
    </>
  );
}

interface Terms {
  readonly hero: Hero;
  readonly element: number;
  readonly depth: number;
  readonly notAfter: bigint;
  readonly energy: bigint;
  readonly expected: Uint8Array;
}

function HuntWith({ serial, query, goal, picker }: {
  serial: bigint; query: URLSearchParams; goal: ForgeGoal | undefined; picker: string;
}) {
  const game = useGame();
  const snap = useSnapshot(game);
  const now = useNow();
  const [element, setElement] = useState(() => selection(query.get("element"), ELEMENTS.length - 1));
  const [depth, setDepth] = useState(() => selection(query.get("depth"), MAX_DEPTH));
  const [dungeon, setDungeon] = useState("");
  const { dungeons } = useWorldContent();
  const [checking, setChecking] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  const [terms, setTerms] = useState<Terms | null>(null);
  const [entry, setEntry] = useState<Entry>();
  const [from, setFrom] = useState<bigint>();
  const [planAfter, setPlanAfter] = useState<bigint>();
  const hero = snap.heroes.find((h) => h.serial === serial);
  const genome = hero && genomeOf(hero);
  const odds = useMemo(() => (hero && genome ? huntOdds(hero, element, depth) : null), [genome && hex.encode(genome), hero?.state.xp, element, depth]);
  const preset = dungeons.find((entry) => entry.name === dungeon && entry.element === element && entry.depth === depth);

  if (!hero) {
    return snap.loaded ? (
      <section className="card narrow">
        <p className="muted">Hero {serialLabel(serial)} is not in your roster.</p>
        <div className="btn-row"><button type="button" className="btn" onClick={() => go(picker)}>Pick a hero</button></div>
      </section>
    ) : <NotLoaded error={snap.refreshError} />;
  }

  const check = async (e: FormEvent) => {
    e.preventDefault();
    setChecking(true);
    setRefused(null);
    let failed = "Could not read this hero";
    try {
      const live = await heroBySerial(game.world, serial);
      if (!live || hex.encode(live.sheet.ownerKey as Uint8Array) !== hex.encode(game.player.key)) return setRefused("This hero is no longer in your wallet.");
      failed = "Could not read what the Wilds can pay";
      const stock = await stockCoins(game.world);
      failed = "Could not check this hunt";
      const at = BigInt(nowSeconds());
      const plan = { element, depth, t: at - 2n, notAfter: at + VALID_FOR };
      const why = await refusal(game.world, live, plan, stock);
      if (why) return setRefused(why);
      const expected = enterDigest({
        module: game.world.wilds.pkScript.slice(2), stake: 0n, death: 0n, energy: HUNT_ENERGY, length: LENGTH, terms: huntTerms(element, depth),
        worldId: game.world.worldId, serial, seq: live.state.seq as bigint, notAfter: plan.notAfter,
      });
      setTerms({ hero: live, element, depth, notAfter: plan.notAfter, energy: energyAt(live.state, plan.t), expected });
    } catch (err) {
      setRefused(`${plain(failed, err)}.`);
    } finally {
      setChecking(false);
    }
  };

  const start = async (sign: Signer) => {
    if (!terms) return;
    followed.delete(serial);
    setPlanAfter(undefined);
    setFrom(nonceOf(terms.hero));
    setEntry({ kind: "signing" });
    let built = false;
    try {
      const s = await enterHunt(game.world, terms.hero, {
        element: terms.element, depth: terms.depth, length: LENGTH, t: BigInt(nowSeconds() - 2), notAfter: terms.notAfter, sign,
      });
      built = true;
      await game.submit(s);
      setEntry({ kind: "sent" });
    } catch (e) {
      setEntry(afterSubmit(built && await anyClaimed(game.world, [terms.hero.coin]), e));
    }
    setTerms(null);
    void game.refresh();
  };

  const label = serialLabel(serial);
  const level = levelOf(hero.state.xp as bigint);
  const huntLevel = levelOf((hero.state.xp as bigint) + HUNT_XP);
  const readyAt = (hero.state.energyAt as bigint) + HUNT_ENERGY * ENERGY_RATE + 2n;
  const waiting = readyAt > BigInt(now);
  const sent = entry?.kind === "sent" && nonceOf(hero) === from;
  const problem = snap.problems.get(serial);
  const canPlan = hero.state.mode === Mode.IDLE && !sent;
  const planning = canPlan && planAfter === nonceOf(hero);
  const watching = follow(game.world, followed.get(serial), hero);
  const chooseDepth = (value: number) => { setDepth(value); setDungeon(""); setRefused(null); };
  const planNext = () => {
    if (watching && !query.has("element") && !query.has("depth")) {
      setElement(watching.hunt.element);
      chooseDepth(watching.hunt.depth);
    }
    setPlanAfter(nonceOf(hero));
  };
  const chooseGoal = (kind: number) => {
    const next = new URLSearchParams(query);
    if (kind) next.set("forge", String(kind));
    go(`/hunt?${next}`);
  };
  return (
    <>
      <div className="hunt-camp">
        <div className="hunt-hero">
          <a href={`#/hero/${serial}`}>Open hero {label}</a>
          <span>Level <b>{level}</b></span>
          <span>Energy <b data-testid="energy">{energyAt(hero.state, now).toString()} of {ENERGY_CAP.toString()}</b></span>
        </div>
        {problem && <Problem text={problem} />}
        <div className="hunt-body">
          {!planning && <HuntSession hero={hero} entry={entry} goal={goal} onNext={canPlan ? planNext : undefined} />}
          {!genome ? <section className="card"><p className="muted">This hero has not hatched yet.</p></section>
            : !canPlan ? !sent && !huntOf(game.world, hero) && <section className="card"><p className="status-line"><span className="dot wait" />{BUSY}</p></section>
            : (!watching || planning) && (
              <section className="hunt-planner" aria-label="Plan your hunt" style={{ "--wild-zone": ZONE_LIGHT[element] } as CSSProperties}>
                <div className="hunt-target">
                  <WildsSite genome={genome} element={element} depth={depth} title={preset?.name ?? `${ELEMENTS[element]} Wilds`} lore={preset?.lore} />
                  <div className="hunt-stakes">
                    <div className="hunt-chance">
                      <span>Estimated win chance</span><b className="mono" data-testid="odds">{odds === null ? "…" : `${Math.round(odds * 100)}%`}</b>
                      <meter className="hunt-odds" min={0} max={1} value={odds ?? 0} aria-label="Estimated win chance" title="Based on 256 practice fights" />
                    </div>
                    <div><span>Victory loot</span><b key={depth} data-testid="loot">{sats(CARRIER)} and {lootOf(depth).toString()} TROPHY</b></div>
                    <div><span>Entry</span><b>{HUNT_ENERGY.toString()} energy for +{HUNT_XP.toString()} XP</b></div>
                    <HuntXp genome={genome} xp={hero.state.xp as bigint} gain={HUNT_XP} />
                    {game.world.manifest.gear && <HuntGoal gear={game.world.manifest.gear} serial={serial} goal={goal}
                      depth={depth} disabled={checking} chooseDepth={chooseDepth} choose={chooseGoal} />}
                  </div>
                </div>
                <form onSubmit={(e) => void check(e)}>
                  {dungeons.length > 0 && <div className="hunt-dungeons" role="group" aria-label="Dungeon presets">
                    {dungeons.map((entry) => (
                      <button key={entry.name} type="button" className="btn ghost" aria-pressed={entry === preset} disabled={checking}
                        onClick={() => { setDungeon(entry.name); setElement(entry.element); setDepth(entry.depth); setRefused(null); }}>
                        {entry.name}
                      </button>
                    ))}
                  </div>}
                  <WildsControls genome={genome} element={element} depth={depth} level={huntLevel} maxDepth={MAX_DEPTH} disabled={checking}
                    onElement={(value) => { setElement(value); setDungeon(""); setRefused(null); }}
                    onDepth={chooseDepth} renderStops={presets =>
                      <HuntTrail hero={hero} element={element} depth={depth} level={huntLevel} choose={chooseDepth}>
                        {presets}
                      </HuntTrail>} />
                  {refused && <p className="status-line" role="alert"><span className="dot bad" />{refused}</p>}
                  {waiting && <p className="status-line" role="status">Resting until {clock(readyAt)}. Scout for free while you wait.</p>}
                  <div className="btn-row">
                    <button type="submit" className="btn primary wilds-start" disabled={checking || waiting}>{checking ? "Checking…" : "Start the hunt"}</button>
                    <PracticeButton genome={genome} level={huntLevel} element={element} depth={depth} scout disabled={checking} />
                  </div>
                  <p className="muted hunt-terms">Win or lose, your hero returns alive and keeps the XP.</p>
                </form>
              </section>
            )}
        </div>
      </div>
      {terms && (
        <SignSheet action="Hunt with" serial={serial} expected={terms.expected} failed="The hunt did not start"
          facts={{
            lose: `${HUNT_ENERGY} energy`, die: false, endsBy: terms.notAfter + LENGTH,
            energy: `${terms.energy} → ${terms.energy - HUNT_ENERGY} (+${HUNT_XP} XP)`,
          }}
          lines={[
            `Hero ${label} hunts a creature of the ${ELEMENTS[terms.element]} zone at depth ${terms.depth}.`,
            `A win pays ${sats(CARRIER)} and ${lootOf(terms.depth)} TROPHY to your wallet. You earn ${HUNT_XP} XP on entry regardless of the result.`,
            `The first drand round at least ${HUNT_LEAD} s after the start decides the fight.`,
            "If nobody settles the hunt by its end time, the hero returns without loot.",
            `The signature can be used until ${clock(terms.notAfter)}, for this hunt only.`,
          ]}
          onConfirm={start} onCancel={() => setTerms(null)} />
      )}
    </>
  );
}
