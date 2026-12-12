import { Mode } from "@arkade/packet-state";
import { XP_PER_ENERGY } from "../../world/kernel.ts";
import { HUNT_ENERGY } from "../../world/wilds.ts";
import { NO_BREED, NO_LANE, isEgg } from "../game.ts";
import { DEATH_ABSORB } from "../panels/death.ts";
import { Icon, Sparks, chime } from "../ui/GameHud.tsx";
import { ShareButton } from "../ui/ShareButton.tsx";
import { useDailyTrial } from "../trial-save.ts";
import { sats, useGame, useSnapshot } from "../state.ts";
import { serialLabel } from "../ui/HeroCard.tsx";
import { forgeWhat } from "./forge.ts";
import "./Play.css";

export const DEATH_MATCH_WHAT = `Both heroes stake sats, and the loser's hero is burned for good. The winner takes the stake, and ${DEATH_ABSORB}.`;

export function Play() {
  const game = useGame();
  const snap = useSnapshot(game);
  const trial = useDailyTrial();
  const score = trial.current ?? trial.best;
  if (!snap.loaded) return <><h1>Play</h1><p className="status-line"><span className="dot wait" />Reading your roster…</p></>;
  const ready = snap.heroes.find((h) => h.state.mode === Mode.IDLE);
  const active = snap.heroes.find((h) => h.state.mode === Mode.SESSION);
  const egg = snap.heroes.find(isEgg);
  const hatched = ready ?? active;
  const summonInfo = game.cost === undefined ? game.noLane(NO_LANE) : `Summon an egg for ${sats(game.cost)}.`;
  const map = [
    ["Hunt", "#/hunt", `${HUNT_ENERGY * XP_PER_ENERGY} XP on entry. Win to take home trophies.`],
    ["Arena", "#/arena", "Find a rival or invite a friend to duel."],
    ["Summon", "#/summon", summonInfo],
    ["Market", "#/market", "Trade heroes and gear with other players."],
    ["Breed", "#/breed", game.lane ? "Pair two heroes and hatch their offspring." : game.noLane(NO_BREED)],
    ["Forge", "#/forge", forgeWhat(game.world)],
  ] as const;

  return <div className="play-hub">
    <header className="page-head">
      <h1>Play</h1>
      <ShareButton href={trial.challenge} label={trial.best ? "Challenge a friend" : "Invite to Trials"}
        title="Sky Trials · Arkade Heroes" text={score ? `Can you beat my ${score.score} points?` : "Can you clear all five gates?"} className="btn" />
    </header>
    {(active || !hatched) && <aside className="play-next">
      <strong>{active ? `Hero ${serialLabel(active.serial)} has a fight underway` : egg ? `Egg ${serialLabel(egg.serial)} is waiting to hatch` : "Hatch your first hero"}</strong>
      <a className="btn primary" href={active || egg ? `#/hero/${(active ?? egg)!.serial}` : "#/summon"}>
        {active ? "Resume session" : egg ? "Watch the egg" : "Open hatchery"}</a>
    </aside>}
    <nav className="realm-map" aria-label="World map">
      <Sparks />
      {map.map(([name, href, what]) => <a href={href} key={href} onClick={() => chime("pick")} className="map-pin">
        <b>{name}</b>
        <span>{what}</span>
      </a>)}
    </nav>
    <nav className="play-routes" aria-label="More activities">
      <a href="#/trials"><Icon name="trials" />{trial.action ?? "Daily trials"}{trial.current && <small>{trial.current.score} pts</small>}</a>
      {hatched && <a href={`#/hero/${hatched.serial}?panel=practice`}>Practice</a>}
      <a href="#/graveyard">Graveyard</a>
      <a href="#/guide"><Icon name="book" />Field guide</a>
      <a href="#/arena?mode=death" className="death-door" title={DEATH_MATCH_WHAT}>Death match <small>Permanent loss</small></a>
    </nav>
  </div>;
}
