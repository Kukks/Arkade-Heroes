import { Mode } from "@arkade/packet-state";
import { useLayoutEffect, useRef, useState } from "react";
import { XP_PER_ENERGY } from "../../world/kernel.ts";
import { HUNT_ENERGY } from "../../world/wilds.ts";
import { NO_BREED, NO_LANE, isEgg, type Game, type Snapshot } from "../game.ts";
import { DEATH_ABSORB } from "../panels/death.ts";
import { Icon, Sparks, chime } from "../ui/GameHud.tsx";
import { GuideTrigger } from "../ui/MainNav.tsx";
import { Pip } from "../ui/Pip.tsx";
import { ShareButton } from "../ui/ShareButton.tsx";
import { useDailyTrial } from "../trial-save.ts";
import { sats, useGame, useSnapshot } from "../state.ts";
import { serialLabel } from "../ui/HeroCard.tsx";
import { forgeWhat, HALTED } from "./forge.ts";
import "./Play.css";

export const DEATH_MATCH_WHAT = `Both heroes stake sats, and the loser's hero is burned for good. The winner takes the stake, and ${DEATH_ABSORB}.`;

function hatchery(game: Game, snap: Snapshot): [string, string] {
  const cost = game.cost;
  if (snap.heroes.some(isEgg)) return ["Egg waiting", "Your egg is waiting to hatch. Watch it on the roster."];
  if (game.inFlight(snap)) return ["In progress", "Your summon is underway. Check the hatchery for progress."];
  if (snap.offers.length) return ["Check payment", "Check your last payment in the hatchery before summoning again."];
  if (cost === undefined) return ["Unavailable", snap.halted ?? game.noLane(NO_LANE)];
  const missing = snap.balance === null || snap.refreshError ? undefined : cost - BigInt(snap.balance);
  return [sats(cost), missing === undefined ? "Hatch a founder. Wait for a fresh balance before checking the cost."
    : missing > 0n ? `You need ${sats(missing)} more for a founder egg. Play Sky Trials for free while you wait.`
    : "Hatch a founder. Review the fee and the sats kept in the hero before paying."];
}

export function Play() {
  const game = useGame();
  const snap = useSnapshot(game);
  const trial = useDailyTrial();
  const score = trial.current ?? trial.best;
  const [scout, setScout] = useState<number | null>(null);
  const intel = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (scout !== null) intel.current?.scrollIntoView({ block: "nearest" });
  }, [scout]);
  if (!snap.loaded) return <><h1>Play</h1><p className="status-line"><span className="dot wait" />Reading your roster…</p></>;
  const ready = snap.heroes.find((h) => h.state.mode === Mode.IDLE);
  const active = snap.heroes.find((h) => h.state.mode === Mode.SESSION);
  const egg = snap.heroes.find(isEgg);
  const hatched = ready ?? active;
  const pending = game.inFlight(snap) || !!snap.offers.length;
  const [price, summonInfo] = hatchery(game, snap);
  const gear = game.world.manifest.gear;
  const map = [
    ["Hunt", "/hunt", `${HUNT_ENERGY} energy`, `${hatched ? "" : "Hatch a hero first. "}Earn ${HUNT_ENERGY * XP_PER_ENERGY} XP on entry, even if you lose. Win to bring home TROPHY.`],
    ["Arena", "/arena", "Duels", "Invite a rival to a duel. Both heroes survive. Choose zero stake or risk the sats you put up."],
    ["Summon", "/summon", price, summonInfo],
    ["Market", "/market", "Trade", "A sold hero takes its purse and bag to the new owner. Check both before listing."],
    ["Breed", "/breed", game.lane ? "2 parents" : "Unavailable", game.lane
      ? "Preview traits for free. The first parent pays for the egg from its purse." : snap.halted ?? game.noLane(NO_BREED)],
    ["Forge", "/forge", gear && !snap.halted ? "TROPHY" : "Unavailable", !gear ? forgeWhat(game.world)
      : snap.halted ? HALTED : "Test gear in free practice fights. Crafting spends TROPHY from your wallet."],
  ] as const;
  const selected = scout !== null ? map[scout] : undefined;
  function choose(index: number | null) {
    setScout(index);
    chime("pick");
  }

  return <div className="play-hub">
    <header className="page-head">
      <h1>Play</h1>
      <button type="button" className="btn map-mode" data-scout={!!selected}
        onClick={() => choose(selected ? null : hatched ? 0 : 2)}>
        {selected ? <><Icon name="play" />Quick travel</> : <><Pip />Scout map</>}
      </button>
      <ShareButton href={trial.challenge} label={trial.best ? "Challenge a friend" : "Invite to Trials"}
        title="Sky Trials · Arkade Heroes" text={score ? `Can you beat my ${score.score} points?` : "Can you clear all five gates?"} className="btn" />
    </header>
    {!selected && (active || !hatched) && <aside className="play-next">
      <strong>{active ? `Hero ${serialLabel(active.serial)} has a fight underway` : egg ? `Egg ${serialLabel(egg.serial)} is waiting to hatch`
        : pending ? price : game.cost === undefined ? summonInfo : "Hatch your first hero"}</strong>
      <a className="btn primary" href={active || egg ? `#/hero/${(active ?? egg)!.serial}` : "#/summon"}>
        {active ? "Resume session" : egg ? "Watch the egg" : "Open hatchery"}</a>
    </aside>}
    <nav className="realm-map" aria-label="World map" data-scout={!!selected}>
      <Sparks />
      {selected && scout !== null && <span className="map-pip" style={{
        left: `${50 + (scout % 3 - 1) * 32.33}%`, top: scout < 3 ? "17%" : "62%",
      }}><Pip /></span>}
      {map.map(([name, path, hint, what], index) => {
        const label = <b>{name}<small>{hint}</small></b>;
        return selected
          ? <button className="map-pin" type="button" key={path} aria-pressed={index === scout}
              onClick={() => choose(index)}>{label}</button>
          : <a className="map-pin" href={`#${path}`} key={path} onClick={() => chime("pick")}>
              {label}<span className="map-tip">{what}</span>
            </a>;
      })}
    </nav>
    {selected && <section className="map-intel" aria-label="Destination preview" ref={intel}>
      <div aria-live="polite" aria-atomic="true">
        <div key={selected[1]}>
          <h2>{selected[0]} <small>{selected[2]}</small></h2>
          <p>{selected[3]}</p>
        </div>
      </div>
      <div className="map-actions">
        <GuideTrigger path={selected[1]} query={new URLSearchParams()}><Icon name="book" />How it works</GuideTrigger>
        <a className="btn primary sm map-visit" href={`#${selected[1]}`}>Visit {selected[0]} ›</a>
      </div>
    </section>}
    <nav className="play-routes" aria-label="More activities">
      <a href="#/trials"><Icon name="trials" />{trial.action ?? "Daily trials"}{trial.current && <small>{trial.current.score} pts</small>}</a>
      {hatched && <a href={`#/hero/${hatched.serial}?panel=practice`}>Practice</a>}
      <a href="#/graveyard">Graveyard</a>
      <a href="#/guide"><Icon name="book" />Field guide</a>
      <a href="#/arena?mode=death" className="death-door" title={DEATH_MATCH_WHAT}>Death match <small>Permanent loss</small></a>
    </nav>
  </div>;
}
