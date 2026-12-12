import { memo, type CSSProperties } from "react";
import { CARRIER } from "../../world/kernel.ts";
import { replay, type FightReplay } from "../fight-replay.ts";
import { huntProgression } from "../pages/hunt-growth.ts";
import { StatGains } from "../pages/HuntTrail.tsx";
import { sats } from "../state.ts";
import { Icon, chime } from "../ui/GameHud.tsx";
import { count } from "./hero.ts";
import { fightOf, type Outcome, type Tracked } from "./hunt.ts";
import "./HuntRewards.css";

function Finish({ battle, label }: { battle: FightReplay; label: string }) {
  const [hero, foe] = battle.rounds.at(-1)!.state;
  return <tr>
    <th scope="row">{label} · Lv {battle.corners[0].level}</th>
    <td>{hero.hp}/{battle.corners[0].block.hp}</td>
    <td>{foe.hp}/{battle.corners[1].block.hp}</td>
    <td data-win={battle.winner === 0}>{battle.winner === 0 ? "Win" : "Loss"}</td>
  </tr>;
}

function Comparison({ t, outcome, from }: { t: Tracked; outcome: Outcome; from: number }) {
  const link = fightOf(t, outcome.seed);
  const actual = replay(link);
  if ((actual.winner === 0) !== outcome.won) return null;
  const prior = replay({ ...link, a: { ...link.a, level: from } });
  return <div className="hunt-impact">
    <h3>{actual.winner === 0 && prior.winner === 1 ? "That level-up won the fight" : "What changed in battle?"}</h3>
    <p>Same creature and rolls. Only your level changes.</p>
    <table aria-label="Final HP at each level">
      <thead><tr><th scope="col">Fight</th><th scope="col">Your HP</th><th scope="col">Foe HP</th><th scope="col">Result</th></tr></thead>
      <tbody><Finish battle={prior} label="What if" /><Finish battle={actual} label="Hunt" /></tbody>
    </table>
  </div>;
}

export const HuntRewards = memo(function HuntRewards({ t, gain, outcome }: { t: Tracked; gain: bigint; outcome?: Outcome }) {
  const { beforeLevel, level, beforePercent, percent, remaining, growth, earned } =
    huntProgression(t.hunter.sheet.genome as Uint8Array, t.hunter.state.xp as bigint, gain);
  const up = level > beforeLevel;
  const ribbon = <>
    <span className="hunt-emblem" aria-hidden="true"><Icon name={up ? "crown" : "star"} /></span>
    <span className="hunt-tally">
      <span><strong>{up ? `Level up! ${beforeLevel} → ${level}` : `Level ${level}`}</strong><b>+{count(gain)} XP</b></span>
      <span className="hunt-meter" aria-hidden="true">
        <i style={{ "--prior": beforePercent / 100, "--now": percent / 100 } as CSSProperties} />
      </span>
      <span>{remaining === null ? "Max level" : `${count(remaining)} XP to level ${level + 1}`}
        {growth && <b>{earned ? "See gains" : `Preview Lv ${growth.target}`}</b>}
      </span>
    </span>
    {outcome?.won && <span className="hunt-payout">
      <span><Icon name="trials" />+{count(outcome.reward)} TROPHY</span><span><Icon name="wallet" />+{sats(CARRIER)}</span>
    </span>}
  </>;
  return <section className="hunt-rewards" aria-label="Hunt progress" data-up={up}>
    {growth ? <details onToggle={event => { if (event.currentTarget.open) chime(earned ? "mark" : "pick"); }}>
      <summary>{ribbon}</summary>
      <div className="hunt-breakdown">
        <div className="hunt-xp">
          <h3>{earned ? "Gained on entry" : "Next stat gains"} · Level {earned ? beforeLevel : level} → {growth.target}</h3>
          {up && !earned && <p>Your base stats stayed the same at level {level}.</p>}
          <StatGains growth={growth} />
        </div>
        {earned && outcome && <Comparison t={t} outcome={outcome} from={beforeLevel} />}
      </div>
    </details> : <div>{ribbon}</div>}
  </section>;
});
