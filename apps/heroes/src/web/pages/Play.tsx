import { Mode } from "@arkade/packet-state";
import { XP_PER_ENERGY } from "../../world/kernel.ts";
import { HUNT_ENERGY } from "../../world/wilds.ts";
import { NO_BREED, NO_LANE, isEgg } from "../game.ts";
import { DEATH_ABSORB } from "../panels/death.ts";
import { Creature } from "../render/Creature.tsx";
import { sats, useGame, useSnapshot } from "../state.ts";
import { serialLabel } from "../ui/HeroCard.tsx";
import { EggSprite } from "../ui/Incubation.tsx";
import { forgeWhat } from "./forge.ts";
import "./Play.css";

export const DEATH_MATCH_WHAT = `Both heroes stake sats, and the loser's hero is burned for good. The winner takes the stake, and ${DEATH_ABSORB}.`;

export function Play() {
  const game = useGame();
  const snap = useSnapshot(game);
  if (!snap.loaded) return <><h1>Play</h1><p className="status-line"><span className="dot wait" />Reading your roster…</p></>;
  const ready = snap.heroes.find((h) => h.state.mode === Mode.IDLE);
  const active = snap.heroes.find((h) => h.state.mode === Mode.SESSION);
  const egg = snap.heroes.find(isEgg);
  const hatched = ready ?? active;
  const summonInfo = game.cost === undefined ? game.noLane(NO_LANE) : `Summon an egg for ${sats(game.cost)}.`;
  const places = [
    { name: "Hunt", href: "#/hunt", what: `Earn ${HUNT_ENERGY * XP_PER_ENERGY} XP on entry and loot on a win.` },
    ...(hatched ? [{ name: "Practice", href: `#/hero/${hatched.serial}?panel=practice`, what: "Try a free fight against a wild creature." }] : []),
    { name: "Death match", href: "#/arena?mode=death", what: "The loser is burned permanently." },
    { name: "Forge", href: "#/forge", what: forgeWhat(game.world) },
    { name: "Market", href: "#/market", what: "Trade heroes and gear with other players." },
    ...(hatched ? [{ name: "Summon", href: "#/summon", what: summonInfo }] : []),
  ];

  return (
    <div className="play-hub">
      <header className="page-head"><h1>Play</h1></header>
      {active ? (
        <aside className="play-next">
          <strong>Hero {serialLabel(active.serial)} has a fight underway</strong>
          <a className="btn primary" href={`#/hero/${active.serial}`}>Resume session</a>
        </aside>
      ) : !hatched && (
        <aside className="play-next">
          <div>
            <strong>{egg ? `Egg ${serialLabel(egg.serial)} is waiting to hatch` : "Hatch your first hero"}</strong>
            {!egg && <p>{summonInfo}</p>}
          </div>
          <a className="btn primary" href={egg ? `#/hero/${egg.serial}` : "#/summon"}>{egg ? "Watch the egg" : "Open hatchery"}</a>
        </aside>
      )}
      <nav className="play-choices" aria-label="Main activities">
        <a className="play-choice play-choice-breed" href="#/breed">
          <span>
            <strong>Breed heroes</strong>
            <span>{game.lane ? "Pair heroes and hatch their offspring." : game.noLane(NO_BREED)}</span>
          </span>
          <span className="play-choice-art" aria-hidden="true"><EggSprite /></span>
        </a>
        <a className="play-choice" href="#/arena">
          <span>
            <strong>Challenge players</strong>
            <span>Post or accept a duel in the Arena.</span>
          </span>
          <span className="play-choice-art" aria-hidden="true">
            {hatched && <Creature genome={hatched.sheet.genome as Uint8Array} transparent />}
          </span>
        </a>
      </nav>
      <nav className="play-town" aria-label="More activities">
        {places.map(({ href, name, what }) => (
          <a className={name === "Death match" ? "play-destination death-door" : "play-destination"} href={href} key={href}>
            <b>{name}</b><span>{what}</span>
          </a>
        ))}
      </nav>
      <a className="play-graves" href="#/graveyard">Visit the graveyard <span aria-hidden="true">↗</span></a>
    </div>
  );
}
