import { useState } from "react";
import { NO_LANE, type Snapshot } from "../game.ts";
import { go, sats, useGame } from "../state.ts";
import { useDailyTrial } from "../trial-save.ts";
import { CHAMPIONS, CHAMPION_STYLES, GATES, trialSkin } from "../trials.ts";
import { chime, Icon, Sparks } from "../ui/GameHud.tsx";
import { EggSprite, HatchPortrait } from "../ui/Incubation.tsx";

function PracticeHatch() {
  const [index, pick] = useState(-1);
  const { marks, cleared } = useDailyTrial();
  const champion = CHAMPIONS[index];
  const hatch = () => {
    chime("mark");
    pick(i => (i + 1) % CHAMPIONS.length);
  };
  return <>
    <div className="sanctuary-art">
      {champion ? <HatchPortrait key={index} genome={trialSkin(marks, index)} label={champion.name} reveal />
        : <EggSprite />}
      <button type="button" className="practice-hatch" onClick={hatch}>
        <span className="btn primary"><Icon name="star" />{champion ? "Hatch another" : "Practice hatch"}</span>
      </button>
    </div>
    <div className="sanctuary-copy">
      <div aria-live="polite" aria-atomic="true">
        <span className="hud">Free practice · Sky Trials{champion && ` · ${index + 1}/${CHAMPIONS.length}`}</span>
        <h2>{champion?.name ?? "No heroes yet"}</h2>
        <p>{champion ? CHAMPION_STYLES[index] : "Crack the egg to meet a trial champion."}</p>
      </div>
      <p className="muted">Trial champions don’t join your roster.</p>
      <a className="btn" href={champion ? `#/trials?hero=${index}` : "#/trials"}>
        <Icon name="trials" />{cleared === GATES.length ? "View victory" : champion ? `Play as ${champion.name}` : "Play free trials"}
      </a>
    </div>
  </>;
}

function SummonPath({ snap }: { snap: Snapshot }) {
  const game = useGame();
  const cost = game.cost;
  const missing = cost === undefined || snap.balance === null || snap.refreshError ? undefined : cost - BigInt(snap.balance);
  return <div className="summon-path">
    <div>
      <strong>Summon your own hero{cost !== undefined && <> · <span>{sats(cost)}</span></>}</strong>
      <p className="muted" role="status">
        {snap.refreshError ? "Waiting for a fresh balance…" : cost === undefined ? game.noLane(NO_LANE)
          : missing === undefined ? "Reading your balance…" : missing === cost ? "Fund your wallet to summon an egg."
          : missing > 0n ? `Add ${sats(missing)} to cover the summon.` : "Review the cost before you pay."}
      </p>
    </div>
    <a href="#/guide?chapter=summon"><Icon name="book" />How summoning works</a>
    {cost === undefined ? <a className="btn" href="#/summon">Open hatchery</a>
      : missing !== undefined && (missing > 0n
        ? <button type="button" className="btn" onClick={() => go("/wallet")}>Go to your wallet</button>
        : <button type="button" className="btn primary" onClick={() => go("/summon")}>Summon a hero</button>)}
  </div>;
}

export function FirstHatch({ snap }: { snap: Snapshot }) {
  const pending = useGame().inFlight(snap);
  if (pending || snap.offers.length) return <section className="incubation">
    <div className="incubation-field"><EggSprite phase="waiting" /></div>
    <div className="incubation-copy">
      <h2>{pending ? "Summoning your egg" : "Check your payment"}</h2>
      <div className="btn-row">
        {pending && <a className="btn" href="#/summon">Open hatchery</a>}
        <a className="btn" href="#/trials">Play free trials</a>
      </div>
    </div>
  </section>;
  return <section className="roster-sanctuary">
    <Sparks />
    <PracticeHatch />
    <SummonPath snap={snap} />
  </section>;
}
