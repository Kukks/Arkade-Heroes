import { useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Hero } from "../../world/ledger.ts";
import { rosterForms } from "../forms.ts";
import { FRAMES, pieceTier } from "../render/foundry/appearance.ts";
import { chime, Icon, Sparks } from "../ui/GameHud.tsx";
import { tierName } from "../ui/HeroCard.tsx";
import { bodyOdds, oddsLabel } from "./bodyOdds.ts";
import { lineageOf, type Pair } from "./breed.ts";
import { frameStyle } from "./Gallery.tsx";
import "./BodyForecast.css";

function distribution(dam: Hero, sire: Hero) {
  const { generation, kin } = lineageOf(dam, sire);
  return bodyOdds(sire.sheet.genome as Uint8Array, dam.sheet.genome as Uint8Array, generation, kin);
}

export function PartnerOdds({ form, dam, sire }: { form: number; dam: Hero; sire: Hero }) {
  const chance = useMemo(() => distribution(dam, sire)[form]!, [dam, sire, form]);
  return <span className="partner-odds" data-impossible={!chance}>{FRAMES[form]!.name} · {oddsLabel(chance)}</span>;
}

type Goal = { form: number | undefined; select: (form: number | undefined) => void };
type Outcome = { index: number; chance: number; owned: boolean };

function BodyArt({ index }: { index: number }) {
  return <span aria-hidden="true" className="gallery-piece-art" style={frameStyle(index)} />;
}

function OddsBook({ rows, form, select, dismiss }: Goal & { rows: Outcome[]; dismiss: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [missing, filter] = useState(false);
  const unseen = rows.filter(row => !row.owned);
  useLayoutEffect(() => { dialog.current?.showModal(); }, []);
  function choose(index?: number) {
    chime("pick");
    select(index);
    dialog.current?.close();
  }
  return <dialog ref={dialog} className="odds-book" aria-label="Body odds" onClose={dismiss}>
    <header>
      <Sparks />
      <h2><Icon name="book" /> Body odds</h2>
      <button className="btn sm" type="button" onClick={() => dialog.current?.close()}>Close</button>
      <p>Pick a body to compare partners. These chances include hidden genes and mutations. Colours and other features can vary.</p>
    </header>
    <div className="odds-filters">
      <button type="button" aria-pressed={!missing} onClick={() => filter(false)}>All {rows.length}</button>
      <button type="button" aria-pressed={missing} onClick={() => filter(true)}>Missing {unseen.length}</button>
      {form !== undefined && <button type="button" onClick={() => choose()}>Clear goal</button>}
    </div>
    <div className="odds-pages" key={String(missing)} role="group" aria-label="Choose a body">
      {(missing ? unseen : rows).map(({ index, chance, owned }) => {
        const name = FRAMES[index]!.name;
        const tier = tierName(pieceTier(index));
        return <button key={index} type="button" aria-pressed={form === index} data-impossible={!chance}
          aria-label={`${name}, ${oddsLabel(chance)}, ${tier} body, ${owned ? "in roster" : "missing"}`} onClick={() => choose(index)}>
          <BodyArt index={index} />
          <span>{name}<small className={`tag-${tier.toLowerCase()}`}>{tier}{owned ? " · In roster" : ""}</small></span>
          <b>{oddsLabel(chance)}</b>
        </button>;
      })}
      {missing && !unseen.length && <p>Every body is in your roster!</p>}
    </div>
  </dialog>;
}

export function BodyForecast({ pair, heroes, form, select }: Goal & { pair: Pair | undefined; heroes: readonly Hero[] }) {
  const [open, show] = useState(false);
  const dam = pair?.dam, sire = pair?.sire;
  const forecast = useMemo(() => {
    if (!dam || !sire) return;
    const roster = rosterForms(heroes);
    const odds = distribution(dam, sire);
    const rows = odds.map((chance, index) => ({ index, chance, owned: roster.has(index) })).sort((a, b) => b.chance - a.chance);
    const fresh = rows.reduce((sum, row) => row.owned ? sum : sum + row.chance, 0);
    return { odds, rows, fresh };
  }, [dam, sire, heroes]);
  if (!forecast && form === undefined) return null;
  const chance = form === undefined ? forecast?.fresh : forecast?.odds[form];
  const art = form !== undefined ? [form] : forecast!.rows.filter(row => !row.owned && row.chance).slice(0, 3).map(row => row.index);
  return <section className="body-forecast" aria-label="Hatch preview" data-impossible={chance === 0}>
    <div key={form ?? "new"} className="body-goal-art">
      {art.length ? art.map(i => <BodyArt key={i} index={i} />) : <Icon name="book" />}
    </div>
    <div className="body-goal" aria-live="polite">
      <strong>{form === undefined ? "New body" : FRAMES[form]!.name} {chance !== undefined && <b>{oddsLabel(chance)}</b>}</strong>
      {chance === undefined ? <small>Choose parents to check this goal</small> : <>
        <div className="body-chance" aria-hidden="true"><i key={chance} style={{ width: `${100 * chance}%` }} /></div>
        <small>{form === undefined && forecast?.rows.every(row => row.owned) ? "Every body is in your roster!"
          : chance === 0 ? "Not possible with this pair" : chance < .001
          ? `About ${(chance * 100).toPrecision(3)}% per egg`
          : form === undefined ? "Chance to add a missing form" : "Chance at hatch"}
          {form !== undefined && forecast && <> · {oddsLabel(forecast.fresh)} for any new body</>}</small>
      </>}
    </div>
    <div className="body-goal-actions">
      {form !== undefined && <a href={`#/collection?form=${form + 1}`} aria-label="View in form book">Form book ›</a>}
      {forecast ? <button type="button" className="btn sm" aria-haspopup="dialog" onClick={() => { chime("pick"); show(true); }}>
        <Icon name="book" /> Body odds
      </button> : <button type="button" className="btn sm ghost" onClick={() => select(undefined)}>Clear goal</button>}
    </div>
    {open && forecast && <OddsBook rows={forecast.rows} form={form} select={select} dismiss={() => show(false)} />}
  </section>;
}
