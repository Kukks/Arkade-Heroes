import { useEffect, useId, useMemo, useRef, useState } from "react";
import { hex } from "@scure/base";
import { K as BREED_RULES } from "../../engine/breed.ts";
import { ELEMENTS, elementOf, expressed, hidden, tierOf, variantOf } from "../../engine/genome.ts";
import { breed } from "../../world/actions.ts";
import { heroBySerial } from "../../world/heroes.ts";
import { CARRIER, breedDigest, studDigest } from "../../world/kernel.ts";
import { coin, laneCoin, type Hero } from "../../world/ledger.ts";
import { checkStud, decodeStud, encodeStud, offerStud, signBreed, type SignedStud } from "../../world/stud.ts";
import { spend, type Signer } from "../../world/tx.ts";
import type { Lane } from "../../world/manifest.ts";
import type { World } from "../../world/world.ts";
import { listStuds, postStud } from "../boards.ts";
import { worldServer } from "../coordination.ts";
import { formIndex } from "../forms.ts";
import { NO_BREED, isEgg, nowSeconds, type Snapshot } from "../game.ts";
import { nextAction } from "../modules.ts";
import { amountOf, anyClaimed, purseOf } from "../panels/purse.ts";
import { plain } from "../plain.ts";
import { sats, useGame, useNow, useSnapshot } from "../state.ts";
import { Creature } from "../render/Creature.tsx";
import { CRESTS, FRAMES, MANTLES, appearanceForAllele, lookForGenome } from "../render/foundry/appearance.ts";
import { LOCI_LABELS, serialLabel as label, tierName } from "../ui/HeroCard.tsx";
import { EggSprite } from "../ui/Incubation.tsx";
import { SignSheet } from "../ui/SignSheet.tsx";
import {
  CONFIRM_SLACK, breedLines, breedRefusal, builderRefusal, hours, laneRefusal, offerRefusal, previewOf, roundFor, studLines, studProblem, when,
  type Pair, type Preview,
} from "./breed.ts";
import { HatchResult, Incubating, genomeOf } from "./Summon.tsx";
import { sampleOffspringLooks } from "./breedLooks.ts";
import { BodyForecast, PartnerOdds } from "./BodyForecast.tsx";
import "./Breed.css";

interface Row { readonly stud: SignedStud; readonly sire: Hero | undefined; readonly unread?: string }
type Board = { readonly rows: readonly Row[] } | { readonly error: string } | { readonly none: true };
interface BreedSheet { readonly kind: "breed"; readonly pair: Pair; readonly preview: Preview; readonly round: number; readonly notAfter: bigint; readonly expected: Uint8Array }
interface OfferSheet { readonly kind: "offer"; readonly sire: Hero; readonly studFee: bigint; readonly expiry: bigint; readonly expected: Uint8Array }
interface Status { readonly tone: "wait" | "ok" | "bad"; readonly text: string }

const BOARD_MS = 10_000;
const OPEN_FOR = [["1 hour", 3_600], ["1 day", 86_400], ["1 week", 604_800]] as const;
const ownedBy = (h: Hero, key: Uint8Array) => hex.encode(h.sheet.ownerKey as Uint8Array) === hex.encode(key);

async function readBoard(world: World): Promise<Board> {
  if (!(await worldServer())) return { none: true };
  const listed = await listStuds();
  if ("error" in listed) return listed;
  const rows = await Promise.all(listed.items.map(async (text): Promise<Row[]> => {
    let stud: SignedStud;
    try {
      stud = decodeStud(text);
    } catch {
      return [];
    }
    try {
      return [{ stud, sire: await heroBySerial(world, stud.serial) }];
    } catch (e) {
      return [{ stud, sire: undefined, unread: `${plain(`Could not read ${label(stud.serial)}`, e)}.` }];
    }
  }));
  return { rows: rows.flat() };
}

const Line = ({ s }: { s: Status }) =>
  <p className="status-line" role={s.tone === "bad" ? "alert" : "status"}><span className={`dot ${s.tone}`} />{s.text}</p>;

function ParentPortrait({ hero }: { hero: Hero | undefined }) {
  const genome = hero && genomeOf(hero);
  return (
    <>
      <span className="breed-portrait" data-selected={!!genome}>
        {hero && genome ? <Creature key={String(hero.serial)} genome={genome} transparent /> : <span aria-hidden="true" className="breed-empty">+</span>}
      </span>
      {hero && genome && (
        <span className="breed-parent-info">
          <strong>{FRAMES[lookForGenome(genome).frame]!.name} {label(hero.serial)}</strong>
          <span>{ELEMENTS[elementOf(genome)]} · {String(hero.state.breedsLeft)} left</span>
        </span>
      )}
    </>
  );
}

interface HeroChoice {
  readonly hero: Hero;
  readonly value: string;
  readonly cost?: string;
  readonly note?: string;
  readonly blocked?: boolean;
}

function HeroChoices({ choices, selected, onPick, form, dam, sire }: {
  choices: readonly HeroChoice[];
  selected: string;
  onPick: (value: string) => void;
  form?: number | undefined;
  dam?: Hero | undefined;
  sire?: Hero | undefined;
}) {
  const group = useId();
  return (
    <ul className="breed-choices">
      {choices.map(({ hero, value, cost, note, blocked }, index) => {
        const genome = genomeOf(hero);
        const number = label(hero.serial);
        const detail = `${group}-${index}`;
        return (
          <li key={value}>
            <button type="button" className="breed-choice" aria-label={`Select hero ${number}`} aria-pressed={selected === value}
              aria-describedby={detail} disabled={blocked} onClick={() => onPick(value)}>
              <span className="breed-choice-art">{genome && <Creature genome={genome} transparent />}</span>
              <span className="breed-choice-copy">
                <strong>{number}</strong>
                <span className="breed-choice-facts" id={detail}>
                  <span>{genome ? `${ELEMENTS[elementOf(genome)]} · Gen ${hero.sheet.generation}` : "Hatching"}</span>
                  <span>{String(hero.state.breedsLeft)} left{cost && <> · {cost}</>}</span>
                  {note && <span className="breed-choice-note">{note}</span>}
                  {!blocked && form !== undefined && (dam || sire) && hero.serial !== (dam ?? sire)?.serial &&
                    <PartnerOdds form={form} dam={dam ?? hero} sire={sire ?? hero} />}
                </span>
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

const geneName = (locus: number, a: number) => `${tierName(tierOf(a))} ${appearanceForAllele(locus, a) ?? variantOf(a)}`;

function OffspringLooks({ pair, generation, kin }: { pair: Pair; generation: number; kin: boolean }) {
  const sire = genomeOf(pair.sire);
  const dam = genomeOf(pair.dam);
  const examples = useMemo(() => sire && dam ? sampleOffspringLooks(sire, dam, generation, kin) : [], [sire, dam, generation, kin]);
  const { MUT_BASE, MUT_PER_GEN, MUT_CAP, KIN_MUL, AWAKEN_FROM, PRIMAL_FROM } = BREED_RULES;
  const mutation = Math.min(MUT_BASE + MUT_PER_GEN * generation, MUT_CAP) * (kin ? KIN_MUL : 1);
  if (!examples.length) return null;
  return (
    <section className="breed-looks" aria-labelledby="breed-looks-title">
      <div className="breed-looks-heading">
        <h2 id="breed-looks-title">Possible offspring</h2>
        <p>Sample looks only. Repeated portraits don’t show the odds.</p>
      </div>
      <ul className="breed-looks-grid">
        {examples.map(({ genome, look }) => (
          <li key={Object.values(look).join("-")}>
            <Creature genome={genome} transparent label={`${ELEMENTS[elementOf(genome)]} offspring example`} />
            <strong>{FRAMES[look.frame]!.name}</strong>
            <small>{MANTLES[look.mantle]!.name} · {CRESTS[look.crest]!.name}</small>
          </li>
        ))}
      </ul>
      <p className="breed-mutations">
        <strong>{(100 * mutation / 256).toFixed(1)}% mutation chance per gene</strong>
        <span>{generation < AWAKEN_FROM ? `Hidden traits can rise a tier from generation ${AWAKEN_FROM}.`
          : generation < PRIMAL_FROM ? `Awakening unlocked. Primal mutations start at generation ${PRIMAL_FROM}.`
          : "Primal mutations can give a visible trait legendary rarity."}</span>
      </p>
    </section>
  );
}

function Inheritance({ pair }: { pair: Pair }) {
  const dam = pair.dam.sheet.genome as Uint8Array;
  const sire = pair.sire.sheet.genome as Uint8Array;
  return (
    <details className="breed-details">
      <summary>Inspect parent genes</summary>
      <p className="muted">Each parent passes one variant at each locus. Its visible variant is more likely to pass than its carried variant. The hatch can also introduce mutations.</p>
      <div className="table-wrap">
        <table className="loci">
          <thead><tr><th scope="col">Locus</th><th scope="col">Dam (visible / carried)</th><th scope="col">Sire (visible / carried)</th></tr></thead>
          <tbody>{LOCI_LABELS.map(([name], i) => (
            <tr key={name}>
              <th scope="row">{name}</th>
              <td>{geneName(i, expressed(dam, i))} / {geneName(i, hidden(dam, i))}</td>
              <td>{geneName(i, expressed(sire, i))} / {geneName(i, hidden(sire, i))}</td>
            </tr>
          ))}</tbody>
        </table>
      </div>
    </details>
  );
}

export function Breed({ route }: { route: string }) {
  const game = useGame();
  const snap = useSnapshot(game);
  const query = new URLSearchParams(route.split("?")[1]);
  const requested = query.get("hero") ?? "";
  const preset = /^[1-9]\d*$/.test(requested) ? requested : "";
  const studView = query.get("tab") === "stud";
  const target = formIndex(query);
  const plan = target === undefined ? "" : `&form=${target + 1}`;
  const [seen, setSeen] = useState<ReadonlySet<bigint>>(new Set());
  const lane = game.lane ?? game.busyLane;
  const eggs = snap.heroes.filter((h) => isEgg(h) && h.sheet.generation !== 0n);
  const hatched = snap.heroes.filter((h) => !isEgg(h) && seen.has(h.serial));

  useEffect(() => {
    if (eggs.some((h) => !seen.has(h.serial))) setSeen(new Set([...seen, ...eggs.map((h) => h.serial)]));
  }, [eggs, seen]);

  return (
    <div className="breed">
      <header className="page-head breed-head">
        <h1>Breed</h1>
        <nav aria-label="Breeding">
          <a href={preset ? `#/breed?hero=${preset}${plan}` : target === undefined ? "#/breed" : `#/breed?form=${target + 1}`}
            aria-current={!studView ? "page" : undefined}>Pair heroes</a>
          <a href={`#/breed?tab=stud${preset ? `&hero=${preset}` : ""}${plan}`} aria-current={studView ? "page" : undefined}>Offer a stud</a>
        </nav>
      </header>
      {eggs.map((h) => <Incubating key={String(h.serial)} hero={h} parents />)}
      {hatched.map((h) => <HatchResult key={String(h.serial)} hero={h} bred />)}
      {lane ? <Breeding key={`${preset}:${studView}:${target}`} lane={lane} laneBusy={!game.lane} snap={snap} preset={preset} studView={studView} target={target} />
        : <p className="muted">{snap.halted ?? game.noLane(NO_BREED)}</p>}
    </div>
  );
}

function Breeding({ lane: open, laneBusy, snap, preset, studView, target }: {
  lane: Lane;
  laneBusy: boolean;
  snap: Snapshot;
  preset: string;
  studView: boolean;
  target: number | undefined;
}) {
  const game = useGame();
  const { world, player } = game;
  const now = useNow();
  const fee = open.breedPrice;
  const [board, setBoard] = useState<Board | null>(null);
  const [reads, setReads] = useState(0);
  const [damPick, setDam] = useState(studView ? "" : preset);
  const [sirePick, setSire] = useState("");
  const [form, setForm] = useState(target);
  const [offerPick, setOfferPick] = useState(studView ? preset : "");
  const [picker, setPicker] = useState<"dam" | "sire" | null>(null);
  const [feeText, setFeeText] = useState(String(CARRIER));
  const [openFor, setOpenFor] = useState(String(OPEN_FOR[1][1]));
  const [sheet, setSheet] = useState<BreedSheet | OfferSheet | null>(null);
  const [status, setStatus] = useState<Status | null>(null);
  const [offerStatus, setOfferStatus] = useState<Status | null>(null);
  const [busy, setBusy] = useState(false);
  const reread = () => setReads((n) => n + 1);
  const pickerTitle = useRef<HTMLHeadingElement>(null);
  const pairTitle = useRef<HTMLElement>(null);

  useEffect(() => {
    let live = true;
    const read = () => void readBoard(world).then((b) => { if (live) setBoard(b); });
    read();
    const t = setInterval(read, BOARD_MS);
    return () => { live = false; clearInterval(t); };
  }, [world, reads]);

  const mine = snap.heroes.filter((h) => !isEgg(h));
  const rows = board && "rows" in board ? board.rows : [];
  const theirs = rows.filter((r) => !r.sire || !ownedBy(r.sire, player.key));
  const ours = rows.filter((r) => r.sire && ownedBy(r.sire, player.key));
  const [kind, picked] = sirePick.split(":");
  const dam = mine.find((h) => String(h.serial) === damPick);
  const offered = kind === "stud" ? theirs.find((r) => String(r.stud.serial) === picked) : undefined;
  const sire = kind === "own" ? mine.find((h) => String(h.serial) === picked) : offered?.sire;
  const pair: Pair | undefined = dam && sire && dam.serial !== sire.serial ? { dam, sire, ...(offered && { stud: offered.stud }) } : undefined;
  const preview = pair && previewOf(fee, pair);
  const refusal = pair && breedRefusal(world, pair, fee, now, label);
  const offering = mine.find((hero) => String(hero.serial) === offerPick) ?? mine[0];
  const offerSerial = offering ? String(offering.serial) : "";
  const activePicker = picker ?? (dam ? "sire" : "dam");
  const choosing = !pair || picker !== null;
  const unread = board === null ? "Reading the stud board…" : "none" in board ? "This world has no stud board" : "error" in board ? "The stud board could not be read" : null;
  const chooseParent = (parent: "dam" | "sire") => {
    setPicker(parent);
    requestAnimationFrame(() => pickerTitle.current?.focus());
  };
  const reviewPair = () => {
    setPicker(null);
    requestAnimationFrame(() => {
      pairTitle.current?.focus({ preventScroll: true });
      pairTitle.current?.scrollIntoView({ block: "start" });
    });
  };
  const pickDam = (serial: string) => {
    setDam(serial);
    if (sirePick === `own:${serial}`) setSire("");
    if (!sire || String(sire.serial) === serial) chooseParent("sire");
    else reviewPair();
    setStatus(null);
  };
  const selectSire = (serial: string) => {
    setSire(serial);
    if (!dam) chooseParent("dam");
    else reviewPair();
    setStatus(null);
  };

  const openBreed = async (p: Pair) => {
    setBusy(true);
    setStatus({ tone: "wait", text: "Reading the ledger…" });
    try {
      const [d, s, lane] = await Promise.all([heroBySerial(world, p.dam.serial), heroBySerial(world, p.sire.serial), laneCoin(world, open.id)]);
      if (!d || !ownedBy(d, player.key)) return setStatus({ tone: "bad", text: `${label(p.dam.serial)} is no longer in your wallet.` });
      if (!s || (!p.stud && !ownedBy(s, player.key))) return setStatus({ tone: "bad", text: `${label(p.sire.serial)} is no longer ${p.stud ? "on the ledger" : "in your wallet"}.` });
      const live: Pair = { dam: d, sire: s, ...(p.stud && { stud: p.stud }) };
      const t = nowSeconds();
      const { round, notAfter } = roundFor(t);
      const studFee = p.stud?.studFee ?? 0n;
      const refused = breedRefusal(world, live, fee, t, label) ?? laneRefusal(world, lane, t)
        ?? builderRefusal(world, live, lane, { t: BigInt(t), round, fee, studFee, notAfter, ...(p.stud && { stud: { expiry: p.stud.expiry, sig: p.stud.sig } }) });
      if (refused) return setStatus({ tone: "bad", text: refused });
      const expected = breedDigest({ worldId: world.worldId, dam: d.serial, seq: d.state.seq as bigint, sire: s.serial, sireSheet: s.sheet, round: BigInt(round), fee, studFee, notAfter });
      setStatus(null);
      setSheet({ kind: "breed", pair: live, preview: previewOf(fee, live), round, notAfter, expected });
    } catch (e) {
      setStatus({ tone: "bad", text: `${plain("Could not read this pair", e)}.` });
    } finally {
      setBusy(false);
    }
  };

  const breedNow = (b: BreedSheet) => async (sign: Signer) => {
    if (nowSeconds() + CONFIRM_SLACK >= Number(b.notAfter)) {
      setSheet(null);
      return setStatus({ tone: "bad", text: `Round ${b.round} is too close now. Open the sheet again for a later round.` });
    }
    const lane = await laneCoin(world, open.id);
    const terms = await signBreed(world, b.pair.dam, b.pair.sire, lane,
      { t: BigInt(nowSeconds()), round: b.round, notAfter: b.notAfter, ...(b.pair.stud && { stud: b.pair.stud }) }, sign);
    const s = breed(world, b.pair.dam, b.pair.sire, lane, terms);
    let arkTxid: string;
    try {
      ({ arkTxid } = await spend(world, s.legs, s.spec));
    } catch (e) {
      if (!(await anyClaimed(world, [b.pair.dam.coin]))) throw e;
      setSheet(null);
      return setStatus({ tone: "wait", text: "Sent. The operator holds it, and the egg shows here once it completes." });
    }
    setSheet(null);
    setStatus({ tone: "wait", text: "Sent. Waiting for the ledger to list the egg…" });
    try {
      await coin(world.manifest.operator, arkTxid, 2);
      await game.refresh();
      reread();
      setStatus({ tone: "ok", text: `Bred. The egg hatches at round ${b.round}.` });
    } catch (e) {
      setStatus({ tone: "wait", text: `${plain("Sent. The ledger has not listed the egg yet", e)}.` });
    }
  };

  const openOffer = async () => {
    if (!offering) return;
    const studFee = amountOf(feeText);
    if (studFee === undefined) return setOfferStatus({ tone: "bad", text: "Enter a whole number of sats." });
    setBusy(true);
    setOfferStatus({ tone: "wait", text: "Reading the ledger…" });
    try {
      const live = await heroBySerial(world, offering.serial);
      if (!live || !ownedBy(live, player.key)) return setOfferStatus({ tone: "bad", text: `${label(offering.serial)} is no longer in your wallet.` });
      const t = nowSeconds(), expiry = BigInt(t + Number(openFor));
      const refused = offerRefusal(live, studFee, expiry, BigInt(t), label);
      if (refused) return setOfferStatus({ tone: "bad", text: refused });
      setOfferStatus(null);
      setSheet({ kind: "offer", sire: live, studFee, expiry, expected: studDigest({ worldId: world.worldId, serial: live.serial, epoch: live.state.epoch as bigint, studFee, expiry }) });
    } catch (e) {
      setOfferStatus({ tone: "bad", text: `${plain("Could not read this hero", e)}.` });
    } finally {
      setBusy(false);
    }
  };

  const offerNow = (o: OfferSheet) => async (sign: Signer) => {
    const s = await offerStud(world, o.sire, { studFee: o.studFee, expiry: o.expiry }, sign);
    checkStud(world, s, o.sire, BigInt(nowSeconds()));
    await postStud(encodeStud(s));
    setSheet(null);
    reread();
    setOfferStatus({ tone: "ok", text: `Offered. ${label(o.sire.serial)} is on the stud board until ${when(o.expiry)}.` });
  };

  const pickSire = (serial: bigint) => {
    selectSire(`stud:${serial}`);
    if (!dam) pairTitle.current?.scrollIntoView({ block: "start" });
  };

  const rowStatus = (r: Row): Status => {
    if (r.unread) return { tone: "bad", text: r.unread };
    if (!r.sire) return { tone: "bad", text: `${label(r.stud.serial)} is no longer on the ledger.` };
    const problem = studProblem(world, r.stud, r.sire, BigInt(now), label);
    if (problem) return { tone: "bad", text: problem };
    const next = nextAction(world, r.sire, now);
    return { tone: next.tone === "ok" ? "ok" : "wait", text: next.text };
  };

  const ownChoice = (hero: Hero, role: "dam" | "sire" | "offer"): HeroChoice => {
    const action = nextAction(world, hero, now);
    const sameHero = role === "sire" && hero.serial === dam?.serial;
    const spent = (hero.state.breedsLeft as bigint) < 1n;
    return {
      hero,
      value: role === "sire" ? `own:${hero.serial}` : String(hero.serial),
      ...(role === "dam" && { cost: `Purse ${sats(purseOf(hero))}` }),
      blocked: sameHero || spent || (role !== "offer" && action.tone !== "ok"),
      note: sameHero ? "Already your dam" : spent ? "No breeds left" : action.tone === "ok" ? "" : action.text,
    };
  };

  const studChoices = activePicker === "sire" ? theirs.flatMap((row): HeroChoice[] => {
    if (!row.sire) return [];
    const status = rowStatus(row);
    return [{
      hero: row.sire, value: `stud:${row.stud.serial}`, cost: `Stud fee ${sats(row.stud.studFee)}`,
      note: status.tone === "ok" ? "" : status.text, blocked: status.tone !== "ok",
    }];
  }) : [];

  const boardBody = (list: readonly Row[], own: boolean) => {
    if (board === null) return <Line s={{ tone: "wait", text: "Reading the stud board…" }} />;
    if ("none" in board) return <p className="muted">This world runs no server, so it has no stud board.</p>;
    if ("error" in board) {
      return (
        <p className="status-line" role="alert">
          <span className="dot bad" />{board.error}.
          <button type="button" className="btn sm" onClick={reread}>Try again</button>
        </p>
      );
    }
    if (list.length === 0) return <p className="muted">{own ? "You offer no stud yet." : "No one else offers a stud right now."}</p>;
    return (
      <ul className="breed-list">
        {list.map((r) => {
          const st = rowStatus(r);
          const genome = r.sire && genomeOf(r.sire);
          return (
            <li key={String(r.stud.serial)} data-testid={own ? "own-stud" : "stud"}>
              <b className="who">{genome && <Creature genome={genome} transparent size={34} />}
                <span>{label(r.stud.serial)}{r.sire && <small> GEN·{String(r.sire.sheet.generation)}</small>}</span>
              </b>
              <span className="facts">Stud fee <b>{sats(r.stud.studFee)}</b></span>
              {r.sire && <span className="facts"><b>{String(r.sire.state.breedsLeft)}</b> breeds left</span>}
              <span className="facts">Open until {when(r.stud.expiry)}</span>
              <span className="status-line" data-testid="stud-status"><span className={`dot ${st.tone}`} />{st.text}</span>
              {own
                ? <a className="btn sm ghost" href={`#/hero/${r.stud.serial}?panel=close-listing`}>Withdraw all on {label(r.stud.serial)}'s page</a>
                : st.tone !== "bad" && <button type="button" className="btn sm" onClick={() => pickSire(r.stud.serial)}>Use as sire</button>}
            </li>
          );
        })}
      </ul>
    );
  };

  return (
    <>
      {!studView && <section className="breed-workbench" id="pair-title" ref={pairTitle} tabIndex={-1} aria-label="Pair two heroes">
          <div className="breed-tableau" data-paired={!!pair}>
            {(["dam", "sire"] as const).map((role) => {
              const parent = role === "dam" ? dam : sire;
              return (
                <button key={role} type="button" className={`breed-slot breed-${role}`} aria-label={`Choose ${role}`}
                  aria-describedby={`breed-${role}-details`}
                  aria-expanded={choosing && activePicker === role} aria-controls="breed-parent-picker" onClick={() => chooseParent(role)}>
                  <ParentPortrait hero={parent} />
                  <strong className="breed-slot-action">{parent ? "Change" : "Choose"} {role}</strong>
                  <small id={`breed-${role}-details`}>{parent && <span className="sr-only">{label(parent.serial)}. </span>}
                    {role === "dam" ? "Pays from its purse and keeps the egg" : "Your hero or another player’s stud"}</small>
                </button>
              );
            })}
            <div key={pair && `${pair.dam.serial}:${pair.sire.serial}`} className="breed-output">
              <EggSprite />
              <strong>{preview ? <>Generation <span data-testid="preview-generation">{preview.generation}</span> egg</> : "Pair two heroes"}</strong>
              <span>{preview ? "Uses revealed at hatch" : `From ${sats(fee + CARRIER)}`}</span>
            </div>
          </div>
          <BodyForecast key={pair && !choosing ? `${pair.dam.serial}:${pair.sire.serial}` : "choosing"}
            pair={choosing ? undefined : pair} heroes={snap.heroes} form={form} select={setForm} />
          <div className="breed-picker" id="breed-parent-picker" role="group" hidden={!choosing} aria-label={activePicker === "dam" ? "Dam choices" : "Sire choices"}>
            {pair && <button className="btn ghost breed-back" type="button" onClick={reviewPair}>Keep this pair</button>}
            <h2 tabIndex={-1} ref={pickerTitle}>{activePicker === "dam" ? "Choose a dam" : "Choose a sire"}</h2>
            {activePicker === "sire" && <h3>Your heroes</h3>}
            {mine.length > 0
              ? <HeroChoices choices={mine.map((hero) => ownChoice(hero, activePicker))} selected={activePicker === "dam" ? damPick : sirePick}
                form={choosing ? form : undefined} dam={activePicker === "sire" ? dam : undefined} sire={activePicker === "dam" ? sire : undefined}
                onPick={activePicker === "dam" ? pickDam : selectSire} />
              : <p className="muted">{snap.loaded ? "You have no hatched heroes." : "Reading your heroes…"}</p>}
            {activePicker === "sire" && (
              <>
                <h3>Offered studs</h3>
                {studChoices.length ? <HeroChoices choices={studChoices} selected={sirePick} onPick={selectSire} dam={dam} form={choosing ? form : undefined} />
                  : <p className="muted">{unread ?? "No studs offered right now."}</p>}
                {mine.length === 1 && dam && <a className="btn ghost" href="#/summon">Summon a partner</a>}
              </>
            )}
          </div>
          <div className="breed-controls">
            {preview?.kin && <p className="status-line"><span className="dot wait" />Related parents increase mutations and lower the egg's starting vitality.</p>}
            {refusal && <p className="status-line" role="alert" data-testid="refusal"><span className="dot bad" />{refusal}</p>}
            {pair && preview && preview.after < 0n && <p className="muted"><a href={`#/hero/${pair.dam.serial}?panel=kit`}>Deposit into {label(pair.dam.serial)}</a> to cover the {sats(-preview.after)} it lacks.</p>}
            {laneBusy && <p className="status-line" role="status"><span className="dot wait" />{game.noLane(NO_BREED)}</p>}
            {status && <Line s={status} />}
            <div className="breed-action">
              {mine.length === 0 && snap.loaded
                ? <a className="btn primary" href="#/summon">Summon a hero</a>
                : pair && preview && !choosing && <button type="button" className="btn primary" disabled={!!refusal || busy || laneBusy} onClick={() => void openBreed(pair)}>
                  Breed for {sats(preview.fee + preview.studFee + CARRIER)}
                </button>}
              {preview && !choosing && <span className="muted">Each parent spends one breeding use and rests.</span>}
            </div>
            {pair && preview && !choosing && <OffspringLooks pair={pair} generation={preview.generation} kin={preview.kin} />}
            <details className="breed-details">
              <summary>How breeding uses work</summary>
              <p className="muted">Rest lets a parent breed again if it has uses left. Spent uses are permanent. A hero with zero uses can still hunt.</p>
              <p className="muted">Higher Vitality can give a hatchling more uses. At the same Vitality, the starting count drops every {BREED_RULES.BREEDS_GEN_DIV} generations until it reaches one.</p>
              <p className="muted">When each hatchling starts with one use, it takes two heroes to make one egg. A bloodline can run out of breeding uses. Summoning adds founders while stock lasts.</p>
            </details>
            {pair && preview && (
              <>
                <details className="breed-details">
                  <summary>Costs and recovery time</summary>
                  <div className="kv" data-testid="preview">
                    <div><span>Related parents</span><b data-testid="preview-kin">{preview.kin ? "Yes" : "No"}</b></div>
                    <div><span>Lane fee</span><b className="mono" data-testid="preview-fee">{sats(preview.fee)}</b></div>
                    <div><span>Stud fee</span><b className="mono" data-testid="preview-stud">{preview.studFee > 0n ? `${sats(preview.studFee)} to ${label(pair.sire.serial)}'s owner` : "None"}</b></div>
                    <div><span>The egg's own coin</span><b className="mono">{sats(CARRIER)}</b></div>
                    <div><span>Purse now</span><b className="mono" data-testid="preview-purse">{sats(preview.purse)}</b></div>
                    <div><span>Purse after</span><b className="mono" data-testid="preview-after">{preview.after < 0n ? `${sats(-preview.after)} short` : sats(preview.after)}</b></div>
                    <div><span>Rest</span><b>{preview.damRest === preview.sireRest ? `Both ${hours(preview.damRest)}` : `${label(pair.dam.serial)} ${hours(preview.damRest)}, ${label(pair.sire.serial)} ${hours(preview.sireRest)}`}</b></div>
                  </div>
                </details>
                <Inheritance pair={pair} />
              </>
            )}
          </div>
      </section>}
      {!studView ? <div className="grid two breed-secondary">
        <section className="breed-section" aria-labelledby="mine-title">
          <h2 id="mine-title">Your heroes</h2>
          {!snap.loaded ? <Line s={{ tone: "wait", text: "Reading the ledger…" }} />
            : mine.length === 0 ? <p className="muted">You have no hatched hero yet.</p> : (
              <ul className="breed-list">
                {mine.map((h) => {
                  const next = nextAction(world, h, now);
                  return (
                    <li key={String(h.serial)} data-testid="breeder">
                      <a className="who" href={`#/hero/${h.serial}`}><Creature genome={h.sheet.genome as Uint8Array} transparent size={44} />
                        <span>{label(h.serial)}<small> GEN·{String(h.sheet.generation)}</small></span>
                      </a>
                      <span className="facts"><b>{String(h.state.breedsLeft)}</b> breeds left</span>
                      <span className="facts">Purse <b>{sats(purseOf(h))}</b></span>
                      <span className="status-line"><span className={`dot ${next.tone}`} />{next.text}</span>
                    </li>
                  );
                })}
              </ul>
            )}
        </section>
        <section className="breed-section" aria-labelledby="board-title">
          <h2 id="board-title">Stud board</h2>
          <p className="muted">Choose another player’s hero as your sire. Check their fee before breeding.</p>
          {boardBody(theirs, false)}
        </section>
      </div> : (
        <section className="breed-section breed-offer" aria-labelledby="offer-title">
          {!offering ? <><h2 id="offer-title">Offer a stud</h2><p className="muted">You need a hatched hero to offer.</p><a className="btn primary" href="#/summon">Summon a hero</a></> : (
            <form className="form" onSubmit={(e) => { e.preventDefault(); void openOffer(); }}>
              <div className="breed-offer-stage">
                <Creature key={offerSerial} genome={offering.sheet.genome as Uint8Array} transparent />
                <div>
                  <h2 id="offer-title">Offer {label(offering.serial)} as a stud</h2>
                  <p>Other players can breed with your hero whenever it’s rested. You earn the fee each time. They keep the egg.</p>
                  <strong>{String(offering.state.breedsLeft)} breeding uses left</strong>
                </div>
              </div>
              <div role="group" aria-label="Choose a stud">
                <HeroChoices choices={mine.map((hero) => ownChoice(hero, "offer"))} selected={offerSerial}
                  onPick={(value) => { setOfferPick(value); setOfferStatus(null); }} />
              </div>
              <div className="breed-pickers">
                <div role="group" aria-label="Stud fee">
                  <label htmlFor="stud-fee">Stud fee in sats</label>
                  <div className="breed-presets">
                    {[0n, CARRIER, 1000n].map((n) => <button key={String(n)} type="button" className="btn" aria-pressed={feeText === String(n)}
                      onClick={() => { setFeeText(String(n)); setOfferStatus(null); }}>{n ? sats(n) : "Free"}</button>)}
                    <input id="stud-fee" className="wallet-input" inputMode="numeric" autoComplete="off" placeholder="Custom" value={feeText} onChange={(e) => { setFeeText(e.target.value); setOfferStatus(null); }} />
                  </div>
                </div>
                <div role="group" aria-label="Open for">
                  <span>Open for</span>
                  <div className="breed-presets">
                    {OPEN_FOR.map(([text, s]) => <button key={s} type="button" className="btn" aria-pressed={openFor === String(s)}
                      onClick={() => { setOpenFor(String(s)); setOfferStatus(null); }}>{text}</button>)}
                  </div>
                </div>
              </div>
              <div className="btn-row"><button type="submit" className="btn primary" disabled={busy || (offering.state.breedsLeft as bigint) < 1n}>Offer {label(offering.serial)} as a stud</button></div>
            </form>
          )}
          {offerStatus && <Line s={offerStatus} />}
          <h3>Your stud offers</h3>
          {boardBody(ours, true)}
        </section>
      )}
      {sheet?.kind === "breed" && (
        <SignSheet action="Breed" serial={sheet.pair.dam.serial} expected={sheet.expected} failed="The breeding did not go through"
          lines={breedLines(sheet.pair, sheet.preview, sheet.round, sheet.notAfter, label)}
          onConfirm={breedNow(sheet)} onCancel={() => setSheet(null)} />
      )}
      {sheet?.kind === "offer" && (
        <SignSheet action="Offer breeding with" serial={sheet.sire.serial} expected={sheet.expected} failed="The stud offer was not posted"
          lines={studLines(sheet.sire, sheet.studFee, sheet.expiry, label)}
          onConfirm={offerNow(sheet)} onCancel={() => setSheet(null)} />
      )}
    </>
  );
}
