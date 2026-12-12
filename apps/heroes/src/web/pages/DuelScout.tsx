import { useEffect, useRef, useState } from "react";
import { hex } from "@scure/base";
import type { Hero } from "../../world/ledger.ts";
import { ratingOf } from "../duels.ts";
import { matchProgress, rivalFloor } from "../mastery.ts";
import { Creature } from "../render/Creature.tsx";
import { sats, useGame } from "../state.ts";
import { chime } from "../ui/GameHud.tsx";
import { serialLabel } from "../ui/HeroCard.tsx";
import { Crest, useMastery } from "../ui/Mastery.tsx";
import { chanceOf, choicesOf, ownedBy, pct, type Row } from "./challenges.ts";
import { DuelGear } from "./DuelPlan.tsx";
import { gearPreview } from "./forge.ts";
import "./DuelScout.css";

type Match = { hero: Hero; rival: Hero; item: number; rating: number };

export function MatchReward({ hero, rival, item, rating }: Match) {
  const { world } = useGame();
  const { value, busy, error, retry } = useMastery(world, hero.serial, hero);
  const mine = ratingOf(hero, item);
  const key = ownedBy(rival, hero.sheet.ownerKey as Uint8Array) ? "" : hex.encode(rival.sheet.ownerKey as Uint8Array);
  const m = !busy && !error && !value?.older ? value : undefined;
  const mark = mine === ratingOf(hero) ? 0 : item;
  const win = m && matchProgress(m, mark, !!world.manifest.gear, { serial: rival.serial, key, rating }, mine);
  return <div className="match-reward" role="status">
    <Crest tier={m?.tier ?? 0} />
    {!key ? "No mastery against your own wallet"
      : rating < rivalFloor(mine) ? `No mastery · Need a rival rated ${rivalFloor(mine)}+`
      : busy ? "Checking battles…"
      : !win || !m ? <>{error ? "Mastery unavailable" : "Partial battle record"}
        <button type="button" className="btn sm" onClick={retry}>{error ? "Try again" : "Check older fights"}</button></>
      : <div>
        <strong key={win.scoreOnWin}>{win.scoreOnWin > m.score ? `+${win.scoreOnWin - m.score} mastery on a full win`
          : win.saved ? "Full win saves a gear mark" : "No new mastery"}</strong>
        <span>{m.rank} {m.score}{win.scoreOnWin > m.score && <> → {win.rankOnWin} {win.scoreOnWin}</>}</span>
        {win.rivalGain > 0 && <span>+{win.rivalGain} rival</span>}
        {win.gearGain > 0 && <span>+{win.gearGain} {m.items.size > m.rivals ? "saved gear" : "gear"}</span>}
        {win.saved && <span>Beat a new rival to score it</span>}
        {!!item && !mark && <span>No stat gain or gear mark</span>}
      </div>}
  </div>;
}

export function DuelScout({ row, hero, held, roundCap, pending, review }: {
  row: Row; hero: Hero; held: number; roundCap: number; pending: boolean; review: (item: number) => void;
}) {
  const { world } = useGame();
  const [picked, setPicked] = useState(0);
  const stage = useRef<HTMLElement>(null);
  useEffect(() => {
    const el = stage.current;
    if (!el) return;
    const { top, bottom } = el.getBoundingClientRect();
    if (bottom > window.innerHeight || top < 105) el.scrollIntoView({ block: "start" });
  }, []);
  const choices = choicesOf(world, hero, row.order.terms.terms);
  const item = choices?.some(c => !c.out && c.kind === picked) ? picked : 0;
  const rival = row.orderer;
  const rating = ratingOf(rival, held);
  const share = (kind: number) => chanceOf(rival, hero, roundCap, held, kind);
  const odds = share(item);
  const delta = (odds - share(0)) * 256;
  const effect = item && gearPreview(hero.sheet.genome as Uint8Array, hero.state.xp as bigint, item);
  return <section ref={stage} className="duel-scout" aria-label={`Scout ${serialLabel(hero.serial)} against ${serialLabel(rival.serial)}`}>
    <div className="scout-stage">
      <div><Creature genome={hero.sheet.genome as Uint8Array} transparent />
        <b>{serialLabel(hero.serial)} · {ratingOf(hero, item)}</b></div>
      <div className="scout-score" role="status">
        <span>Practice wins</span>
        <strong key={odds}>{odds * 256} / 256</strong>
        <div aria-hidden="true"><i style={{ width: pct(odds) }} /></div>
        <small>{item ? `${delta > 0 ? "+" : ""}${delta} vs no item` : "No item"}</small>
      </div>
      <div><Creature genome={rival.sheet.genome as Uint8Array} transparent />
        <b>{serialLabel(rival.serial)} · {rating}</b></div>
    </div>
    {choices && choices.length > 1 && <>
      <DuelGear choices={choices} item={item} odds={k => pct(share(k))} choose={k => { chime("pick"); setPicked(k); }} />
      <div className="duel-bonus">{effect ? <>
        <span>{effect.stat} {effect.before} → <b>{effect.after}</b></span>
        <span>Rating {effect.rating} → <b>{effect.equipped}</b></span>
      </> : "Pick gear to compare practice wins"}</div>
    </>}
    <MatchReward hero={hero} rival={rival} item={item} rating={rating} />
    <small>Concessions don’t count. Practice results can differ from the duel.</small>
    <div className="scout-review">
      <strong>{row.posted.stake ? `Stake ${sats(row.posted.stake)}` : "No stake"}</strong>
      <button type="button" disabled={pending} className="btn sm primary" onClick={() => review(item)}>Accept with {serialLabel(hero.serial)}</button>
    </div>
  </section>;
}
