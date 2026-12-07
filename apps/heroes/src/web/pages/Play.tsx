import { Mode } from "@arkade/packet-state";
import { CARRIER } from "../../world/kernel.ts";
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
  const showHero = ready ?? active;
  const places = [
    { name: "Breed", href: "#/breed", what: game.lane ? "Pair parents and trace what their child could inherit." : game.noLane(NO_BREED) },
    { name: "Forge", href: "#/forge", what: forgeWhat(game.world) },
    { name: "Market", href: "#/market", what: "Trade heroes and gear with other players." },
    { name: "Summon", href: "#/summon", what: game.cost === undefined ? game.noLane(NO_LANE) : `${sats(game.cost)} for a new egg.` },
  ];

  const summonInfo = game.cost === undefined ? game.noLane(NO_LANE) : `Summon an egg for ${sats(game.cost)}.`;
  return (
    <div className="play-hub">
      <header className="page-head"><h1>Play</h1></header>
      <div className="play-floor">
        <section className="play-feature">
          <div className="play-feature-art" aria-hidden="true">
            {showHero ? <Creature genome={showHero.sheet.genome as Uint8Array} transparent /> : <EggSprite />}
          </div>
          <div className="play-feature-copy">
            <h2>{ready ? "Wilds" : active ? `Hero ${serialLabel(active.serial)}` : egg ? "Hatchery" : "Your first hero"}</h2>
            <p>{ready ? `Hunt with hero ${serialLabel(ready.serial)}. Spend ${HUNT_ENERGY} energy for a chance at ${sats(CARRIER)} and TROPHY.`
              : active ? "Return to the session already in progress."
              : egg ? `Egg ${serialLabel(egg.serial)} is waiting to hatch.` : summonInfo}</p>
            <a className="btn primary" href={ready ? `#/hunt?hero=${ready.serial}` : active ? `#/hero/${active.serial}` : egg ? `#/hero/${egg.serial}` : "#/summon"}>
              {ready ? "Choose a hunt" : active ? "Resume session" : egg ? "Watch the egg" : "Open hatchery"}
            </a>
          </div>
        </section>
        <section className="play-arena" aria-labelledby="play-arena-title">
          <h2 id="play-arena-title">Arena</h2>
          <a className="play-destination" href="#/arena">
            <b>Duel</b><span>Fight another hero. Sats can be staked.</span>
          </a>
          <a className="play-destination death-door" href="#/arena?mode=death">
            <b>Death match</b><span>The loser is burned permanently.</span>
          </a>
          {showHero && <a className="play-destination" href={`#/hero/${showHero.serial}?panel=practice`}>
            <b>Practice</b><span>Free fight against a wild creature.</span>
          </a>}
        </section>
      </div>
      <section className="play-town" aria-label="Town">
        {places.map(({ href, name, what }) => <a className="play-destination" href={href} key={href}><b>{name}</b><span>{what}</span></a>)}
      </section>
      <a className="play-graves" href="#/graveyard">Visit the graveyard <span aria-hidden="true">↗</span></a>
    </div>
  );
}
