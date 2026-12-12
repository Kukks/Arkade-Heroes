import { useEffect, useId, useRef, useState } from "react";
import { itemsOf, kindId } from "../../world/forge.ts";
import type { GearSection } from "../../world/manifest.ts";
import { count } from "../panels/hero.ts";
import { useGame, useSnapshot } from "../state.ts";
import { chime, Sparks } from "../ui/GameHud.tsx";
import { GearGlyph } from "../ui/GearGlyph.tsx";
import { effectOf, unitsOf, walletCoins } from "./forge.ts";
import { forgeHref, trophyPlan, type ForgeGoal } from "./forge-goal.ts";
import "./HuntGoal.css";

type Props = {
  gear: GearSection;
  serial: bigint;
  goal: ForgeGoal | undefined;
  depth: number;
  disabled: boolean;
  chooseDepth: (at: number) => void;
  choose: (kind: number) => void;
};

const winsAt = (wins: bigint) => `${count(wins)} ${wins === 1n ? "win" : "wins"}`;

function useTrophies(active: boolean, gear: GearSection) {
  const game = useGame();
  const { balance, heroes } = useSnapshot(game);
  const [attempt, retry] = useState(0);
  const [read, setRead] = useState<{ held: bigint; owned: Set<number> } | "failed">();
  useEffect(() => {
    setRead(undefined);
    if (!active) return;
    let live = true;
    void walletCoins(game.player).then(coins => {
      if (!live) return;
      const held = unitsOf(coins, game.world.manifest.wilds.trophy);
      const owned = new Set(gear.kinds.flatMap((_, i) => unitsOf(coins, kindId(gear, i + 1)) > 0n ? [i + 1] : []));
      setRead({ held, owned });
    }).catch(() => { if (live) setRead("failed"); });
    return () => { live = false; };
  }, [game, gear, active, balance, attempt]);
  const bagged = new Set(heroes.flatMap(hero => itemsOf(gear, hero.coin).map(item => item.kind)));
  const wallet = active && read && read !== "failed" ? read : undefined;
  const owns = (kind: number) => bagged.has(kind) || wallet?.owned.has(kind);
  const notice = read === "failed"
    ? <button className="goal-retry" type="button" onClick={() => retry(n => n + 1)}>Balance unavailable · Retry</button>
    : <span role="status">Counting trophies…</span>;
  return { held: wallet?.held, owns, notice };
}

export function HuntGoal({ gear, serial, goal, depth, disabled, chooseDepth, choose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const title = useId();
  const [open, setOpen] = useState(false);
  const { held, owns, notice } = useTrophies(open || !!goal, gear);
  const plan = goal && held !== undefined ? trophyPlan(goal.price, held, depth) : undefined;
  const target = plan?.targetDepth;
  const percent = (n: bigint) => goal && n < goal.price ? `${100 * Number(n) / Number(goal.price)}%` : "100%";
  const pick = (kind: number) => {
    dialog.current?.close();
    chime("pick");
    choose(kind);
  };
  const edit = <button ref={trigger} className="goal-edit" type="button" aria-haspopup="dialog" disabled={disabled}
    aria-label={goal ? "Change gear goal" : "Choose gear goal"} onClick={() => { setOpen(true); dialog.current?.showModal(); }}>
    {goal ? "Change" : <><span>{gear.kinds.map((_, i) => <GearGlyph key={i} kind={i + 1} />)}</span>Choose gear goal ›</>}
  </button>;
  return <>
    {goal ? <section className="hunt-goal" aria-label="Forge goal">
      <a href={forgeHref(goal, serial)}><GearGlyph key={goal.kind} kind={goal.kind} />{goal.name} ›</a>
      {held !== undefined && <span>{count(held)}{held < goal.price && ` / ${count(goal.price)}`} TROPHY</span>}
      {edit}
      {plan && held !== undefined ? <>
        <div className="goal-track" aria-hidden="true">
          <i style={{ width: percent(plan.after) }} /><i style={{ width: percent(held) }} />
        </div>
        <div className="goal-next" aria-live="polite">
          {owns(goal.kind) ? <span>Already collected · Duplicates don’t stack</span>
            : !plan.missing ? <span>Price covered · Check the forge</span>
            : <>
              <span>After a win <strong>{count(plan.after)} TROPHY</strong></span>
              <span>{plan.left ? `${winsAt(plan.wins)} at this depth` : "1 win away"}</span>
              {plan.left > 0n && target !== undefined && <button type="button" disabled={disabled}
                onClick={() => { chime("pick"); chooseDepth(target); }}>Try depth {target} to finish in one win ›</button>}
            </>}
        </div>
      </> : notice}
    </section> : edit}
    <dialog className="goal-book" aria-labelledby={title} ref={dialog}
      onClose={() => { setOpen(false); trigger.current?.focus({ preventScroll: true }); }}>
      <header>
        <Sparks />
        <div><h2 id={title}>Choose gear goal</h2>
          {held === undefined ? notice : <span>{count(held)} TROPHY in your wallet</span>}
        </div>
        <button type="button" className="btn sm" onClick={() => dialog.current?.close()}>Close</button>
      </header>
      <div className="goal-recipes">
        {gear.kinds.map(({ name, price }, i) => {
          const kind = i + 1;
          const wins = held !== undefined ? trophyPlan(price, held, depth).wins : undefined;
          return <button key={kind} type="button" aria-pressed={kind === goal?.kind} onClick={() => pick(kind)}>
            <GearGlyph kind={kind} />
            <b>{name}</b>
            <span>{effectOf(kind)}</span>
            <strong>{count(price)} TROPHY</strong>
            <small>{owns(kind) ? "✓ Collected" : wins === undefined ? "View goal" : wins ? winsAt(wins) : "Price covered"}</small>
          </button>;
        })}
      </div>
      <p>Wins needed at depth {depth}. Tracking a recipe is free. Gear has no effect on hunts.</p>
      {goal && <button className="btn ghost" type="button" onClick={() => pick(0)}>Clear goal</button>}
    </dialog>
  </>;
}
