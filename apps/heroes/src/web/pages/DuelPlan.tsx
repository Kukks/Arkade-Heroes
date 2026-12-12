import type { Hero } from "../../world/ledger.ts";
import { rangeText } from "../duels.ts";
import { duelProgress, type MasteryScore } from "../mastery.ts";
import { useGame } from "../state.ts";
import { Icon } from "../ui/GameHud.tsx";
import { GearGlyph } from "../ui/GearGlyph.tsx";
import { Crest, useMastery } from "../ui/Mastery.tsx";
import type { Choice } from "./challenges.ts";
import { gearPreview } from "./forge.ts";
import "./DuelPlan.css";

type Props = {
  hero: Hero;
  choices: readonly Choice[] | undefined;
  item: number;
  band: { low: number; high: number };
  ready: boolean;
  available: boolean;
  prepare: () => void;
  choose: (kind: number) => void;
};

function Reward({ m, item, gear }: { m: MasteryScore; item: number; gear: boolean }) {
  const { scoreOnWin, rankOnWin, nextRank, gearGain, rivalGain, repeatGain } = duelProgress(m, item, gear);
  const points = scoreOnWin - m.score;
  const banked = gear && m.items.size > m.rivals;
  return <>
    <div className="duel-reward">
      <Crest tier={m.tier} />
      <div>
        <div className="duel-ranks">
          <strong>{m.rank}{rankOnWin !== m.rank && <b> → {rankOnWin}</b>}</strong>
          <span>{points > 0 && <>{m.score} → </>}{scoreOnWin} / 100</span>
        </div>
        <div className="duel-track" aria-hidden="true">
          <i style={{ width: `${m.score}%` }} /><i style={{ width: `${points}%` }} />
          {m.next && <b style={{ left: `${m.next.at}%` }} />}
        </div>
      </div>
      <b key={points}>{points ? `+${points} mastery` : "No new points"}</b>
    </div>
    <div className="duel-points">
      {rivalGain > 0 && <span>+{rivalGain} new rival</span>}
      {gearGain > 0 && <span>+{gearGain} {banked ? "saved gear mark" : "gear"}</span>}
      {nextRank && rankOnWin === m.rank && <span>{nextRank.at - scoreOnWin} to {nextRank.name}</span>}
    </div>
    {repeatGain > 0 && <small>A repeat rival can still earn +{repeatGain} for this item.</small>}
    {!points && <small>{gear && m.equipment < 20 ? "Win with an unmarked item to earn gear points." : "All duel points earned."}</small>}
  </>;
}

export function DuelGear({ choices, item, choose, record, odds }: {
  choices: readonly Choice[]; item: number; choose: (kind: number) => void; record?: MasteryScore | undefined;
  odds?: (kind: number) => string;
}) {
  const { world } = useGame();
  const gear = world.manifest.gear;
  if (!gear || choices.length < 2) return null;
  return <div role="group" aria-label="Duel gear" className="duel-gear">
    {choices.map(c => {
      const note = c.out ? "Out of range" : odds?.(c.kind);
      return <button type="button" key={c.kind} aria-pressed={c.kind === item}
        aria-label={note ? `${c.text}, ${note}${c.out ? "" : " practice wins"}` : c.text}
        title={c.text} disabled={c.out} onClick={() => choose(c.kind)}>
        {c.kind ? <GearGlyph kind={c.kind} /> : <span aria-hidden="true">–</span>}
        {c.kind ? gear.kinds[c.kind - 1]!.name : "No item"}
        {note && <b>{note}</b>}
        {!!c.kind && record?.items.has(c.kind) && <i aria-hidden="true">★</i>}
      </button>;
    })}
  </div>;
}

export function DuelPlan({ hero, choices, item, band, available, ready, prepare, choose }: Props) {
  const { world } = useGame();
  const { value, busy, error, retry } = useMastery(world, hero.serial, hero);
  const gear = world.manifest.gear;
  const preview = item ? gearPreview(hero.sheet.genome as Uint8Array, hero.state.xp as bigint, item) : null;
  const complete = value && !value.older && !error && !busy ? value : undefined;
  return <section className="duel-plan" aria-label="Duel mastery">
    {gear && choices && <>
      <div className="duel-kit-title">
        <strong>{choices.length > 1 ? "Choose one item" : "No gear in this bag"}</strong>
        <a href={`#/hero/${hero.serial}?panel=kit${item ? "&item=" + item : ""}`}>Open kit ›</a>
      </div>
      <DuelGear choices={choices} item={item} choose={choose} record={complete} />
      {choices.length > 1 && <div className="duel-bonus" role="status">
        {preview ? <>
          <span>{preview.stat} {preview.before} → <b>{preview.after}</b></span>
          <span>Rating {preview.rating} → <b>{preview.equipped}</b></span>
        </> : <span>Base stats · Choose gear to compare</span>}
        {complete?.items.has(item) && <span>★ Won with this item</span>}
        {preview && preview.before === preview.after && <span>No gear mark{preview.next && ` until level ${preview.next.level}`}</span>}
      </div>}
    </>}
    <div className="duel-forecast" role="status" aria-atomic="true">
      <strong>Win a full duel against a {complete?.rivals === 4 ? "" : "new "}rival rated <b>{band.low}+</b></strong>
      {complete ? <Reward m={complete} item={preview && preview.before !== preview.after ? item : 0} gear={!!gear} />
        : <div className="duel-pending">
          {busy ? "Checking battles…" : <>{error ? "Mastery unavailable" : "Partial battle record"}
            <button type="button" className="btn sm" onClick={retry}>{error ? "Try again" : "Check older fights"}</button></>}
        </div>}
    </div>
    {available && <div className="duel-setup">
      <button type="button" className="btn sm" onClick={prepare}>
        <Icon name="trials" />{ready ? "Review duel setup" : complete?.rivals === 4 ? "Set up full duel" : "Set up mastery duel"}
      </button>
      <span>No stake · Ratings {rangeText(band)}<br/>{ready ? "Auto-concede off for this post" : "Turns off auto-concede"}</span>
    </div>}
    <small>{complete?.rivals !== 4 && "Face a hero and wallet you haven’t beaten before. "}Ask your rival to turn off auto-concede too.</small>
  </section>;
}
