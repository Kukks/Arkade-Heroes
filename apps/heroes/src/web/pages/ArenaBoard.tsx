import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Mode } from "@arkade/packet-state";
import { levelOf } from "../../engine/fight.ts";
import { ELEMENTS, elementOf } from "../../engine/genome.ts";
import { bump } from "../../world/actions.ts";
import { duelTerms, heldKind, type DuelOrder } from "../../world/duel.ts";
import { heroBySerial } from "../../world/heroes.ts";
import { CARRIER, bumpDigest, orderDigest } from "../../world/kernel.ts";
import type { Hero } from "../../world/ledger.ts";
import { encodeOrder, openOrderEntries, orderRules, postedOf, type OrderEntry } from "../../world/orders.ts";
import type { Signer } from "../../world/tx.ts";
import { postOrder } from "../boards.ts";
import { worldServer } from "../coordination.ts";
import { ANY, fightRule, openUntil, rangeText, ratingOf, when } from "../duels.ts";
import { isEgg, nowSeconds } from "../game.ts";
import { amountOf, purseOf } from "../panels/purse.ts";
import { plain } from "../plain.ts";
import { Creature } from "../render/Creature.tsx";
import { sats, useGame, useSnapshot } from "../state.ts";
import { serialLabel } from "../ui/HeroCard.tsx";
import { GearGlyph } from "../ui/GearGlyph.tsx";
import { chime, Icon, Sparks } from "../ui/GameHud.tsx";
import { ShareButton } from "../ui/ShareButton.tsx";
import { SignSheet } from "../ui/SignSheet.tsx";
import { DuelPlan } from "./DuelPlan.tsx";
import { DuelScout } from "./DuelScout.tsx";
import {
  READ_EVERY_MS, WITHDRAW_WINDOW, acceptOf, acceptRoute, chanceOf, choicesOf, choosing, hours, lengthsOf, linkOf, matchedRange, orderItem, ownedBy, pct, readBoard, readChallenge,
  type Accepting, type Board, type Choice, type EntryRefusal, type Kind, type PostRefusal, type PostTerms, type Read, type Row,
} from "./challenges.ts";
import "./Arena.css";
import "./ArenaStage.css";

interface Taker { readonly hero: Hero; readonly refusal: string | undefined }
interface Status { readonly tone: "wait" | "ok" | "bad"; readonly text: string }
export interface Posting extends PostTerms { readonly hero: Hero; readonly expected: Uint8Array; readonly entry: OrderEntry }
interface Withdraw { readonly hero: Hero; readonly notAfter: bigint; readonly expected: Uint8Array }

const NONE: readonly Row[] = [];

const Line = ({ status }: { status: Status | null }) =>
  status && <p className="status-line" role={status.tone === "bad" ? "alert" : "status"}><span className={`dot ${status.tone}`} />{status.text}</p>;

function Terms({ row }: { row: Row }) {
  const { world } = useGame();
  const p = row.posted, item = orderItem(world, row);
  return (
    <dl className="terms">
      <div><dt>Stake per hero</dt><dd className="mono">{sats(p.stake)}</dd></div>
      <div><dt>Rating</dt><dd className="mono">{ratingOf(row.orderer, heldKind(world, row.orderer, p.item))}</dd></div>
      <div><dt>Opponent rating</dt><dd className="mono">{rangeText(p)}</dd></div>
      <div><dt>Time limit</dt><dd className="mono">{hours(p.length)}</dd></div>
      {item && <div><dt>Item</dt><dd>{item}</dd></div>}
      <div><dt>Open until</dt><dd className="mono">{when(p.expiry)}</dd></div>
      <div><dt>Rules</dt><dd><b className="mono">{row.entry.id}</b><br /><span>{fightRule(row.entry)}</span></dd></div>
    </dl>
  );
}

/** The item declared on an accept sheet or death match post. */
export function ItemChoice({ choices, value, onChange }: { choices: readonly Choice[] | undefined; value: number; onChange: (kind: number) => void }) {
  if (!choices || choices.length === 1) return null;
  return (
    <label className="arena-loadout">
      {value > 0 && <GearGlyph kind={value} />}
      <select className="wallet-input" aria-label="Item" value={value} onChange={(e) => onChange(Number(e.target.value))}>
        {choices.map((c) => <option key={c.kind} value={c.kind} disabled={c.out}>{c.out ? `${c.text}: outside the rating range` : c.text}</option>)}
      </select>
    </label>
  );
}

function Challenge({ row, chip, takers, preferredHero, status, onAccept }: {
  row: Row; chip: ReactNode; takers: readonly Taker[] | undefined; preferredHero: string;
  status: Status | null; onAccept: (row: Row, h: Hero, gear?: number) => void;
}) {
  const { world } = useGame();
  const [scout, setScout] = useState<bigint>();
  const duel = row.entry.kind === "duel";
  const item = heldKind(world, row.orderer, row.posted.item);
  const { roundCap } = orderRules(row.entry);
  const preferred = takers?.find((taker) => !taker.refusal && taker.hero.serial.toString() === preferredHero);
  const choices = preferred && takers ? [preferred, ...takers.filter((taker) => taker !== preferred)] : takers;
  return (
    <li className={duel ? "challenge duel-rival" : "challenge"} aria-label={`Challenge from hero ${serialLabel(row.orderer.serial)}`}>
      <div className="challenge-fighter">
        <Creature genome={row.orderer.sheet.genome as Uint8Array} transparent />
        <a href={`#/hero/${row.orderer.serial}?panel=record`}>Hero {serialLabel(row.orderer.serial)}</a>
        {chip}
      </div>
      <div className="challenge-body">
        <Terms row={row} />
        <h3>Choose your fighter</h3>
        {!choices ? <p className="status-line"><span className="dot wait" />Checking your heroes…</p>
          : choices.length === 0 ? <a className="btn primary" href="#/summon">Hatch a fighter</a> : (
            <ul className="takers">
              {choices.map(({ hero, refusal }) => {
                const k = serialLabel(hero.serial);
                const share = refusal ? 0 : chanceOf(row.orderer, hero, roundCap, item);
                return (
                  <li key={hero.serial.toString()} className={refusal ? "taker out" : "taker"}>
                    <a className="taker-fighter" href={`#/compare/${hero.serial}?with=${row.orderer.serial}`}>
                      <Creature genome={hero.sheet.genome as Uint8Array} transparent />
                      <span><b>{k}</b><small>{scout === hero.serial ? "Base" : "Rating"} {ratingOf(hero)}</small>Compare</span>
                    </a>
                    {refusal ? <span>{row.entry.id}: {refusal}</span> : (
                      <>
                        <span className="chance" title={`${k} won ${pct(share)} of 256 practice fights against this hero`}>
                          <span className="chance-bar" aria-hidden="true"><i style={{ width: pct(share) }} /></span>
                          <b className="mono">{pct(share)}</b> {scout === hero.serial ? "without gear" : "practice wins"}
                        </span>
                        {duel ? <>
                          <button type="button" className="btn sm scout-toggle" aria-expanded={scout === hero.serial}
                            onClick={() => { chime("pick"); setScout(scout === hero.serial ? undefined : hero.serial); }}>
                            {scout === hero.serial ? "Close" : `Scout ${k}`}
                          </button>
                          {scout === hero.serial && <DuelScout row={row} hero={hero} held={item} roundCap={roundCap}
                            pending={status?.tone === "wait"} review={gear => onAccept(row, hero, gear)} />}
                        </> : <button type="button" className="btn primary sm" onClick={() => onAccept(row, hero)}>Accept with {k}</button>}
                      </>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        <Line status={status} />
      </div>
    </li>
  );
}

export const ArenaTabs = ({ kind, preferredHero }: { kind: Kind; preferredHero: string }) => (
  <nav className="arena-tabs" aria-label="Arena games">
    <a href={preferredHero ? `#/arena?hero=${preferredHero}` : "#/arena"} aria-current={kind === "duel" ? "page" : undefined}>Duels</a>
    <a href={preferredHero ? `#/arena?mode=death&hero=${preferredHero}` : "#/arena?mode=death"} aria-current={kind === "deathMatch" ? "page" : undefined}>Death matches</a>
  </nav>
);

/** One arena tab's board, link, checks and statuses; `entry` is the tab's own refusal for an acceptor. */
export function useArena(kind: Kind, route: string, entry: EntryRefusal) {
  const game = useGame();
  const { world, player } = game;
  const snap = useSnapshot(game);
  const [served, setServed] = useState<boolean | null>(null);
  const [board, setBoard] = useState<Board | null>(null);
  const [reads, setReads] = useState(0);
  const [takers, setTakers] = useState<ReadonlyMap<string, readonly Taker[]>>(new Map());
  const [status, setStatus] = useState<{ at: string; status: Status } | null>(null);
  const [link, setLink] = useState<Read | null>(null);
  const query = new URLSearchParams(route.split("?")[1]);
  const requestedHero = query.get("hero") ?? "";
  const preferredHero = /^[1-9]\d*$/.test(requestedHero) ? requestedHero : "";
  const preferredItem = preferredHero && kind === "duel" && /^\d+$/.test(query.get("item") ?? "") ? Number(query.get("item")) : 0;
  const linked = /^\/arena\/accept(\?|$)/.test(route) ? query.get("o") ?? "" : null;
  const reread = () => setReads((n) => n + 1);
  const say = (at: string, tone: Status["tone"], text: string) => setStatus({ at, status: { tone, text } });
  const statusAt = (at: string) => (status?.at === at ? status.status : null);

  const mine = snap.heroes.filter((h) => !isEgg(h));
  const idle = mine.filter((h) => h.state.mode === Mode.IDLE);

  useEffect(() => {
    let live = true;
    void worldServer().then((s) => live && setServed(s));
    return () => { live = false; };
  }, []);

  useEffect(() => {
    if (!served) return;
    let live = true;
    const read = () => void readBoard(world, kind).then((b) => live && setBoard(b));
    read();
    const t = setInterval(read, READ_EVERY_MS);
    return () => { live = false; clearInterval(t); };
  }, [world, kind, served, reads]);

  useEffect(() => {
    setLink(null);
    if (linked === null) return;
    let live = true;
    readChallenge(world, linked, BigInt(nowSeconds()), kind).then(
      (r) => live && setLink(r),
      (e: unknown) => live && setLink({ refused: plain("Could not read this challenge's hero", e) }),
    );
    return () => { live = false; };
  }, [world, kind, linked, reads]);

  useEffect(() => {
    if (link && "elsewhere" in link && linked !== null) {
      location.replace(`#${acceptRoute(link.elsewhere, linked)}${preferredHero ? `&hero=${preferredHero}` : ""}`);
    }
  }, [link, linked, preferredHero]);

  const rows = board && "rows" in board ? board.rows : NONE;
  const theirs = rows.filter((r) => r.text !== linked && !ownedBy(r.orderer, player.key));
  const yours = rows.filter((r) => ownedBy(r.orderer, player.key));
  const linkRow = link && "text" in link ? link : null;

  useEffect(() => {
    let live = true;
    const now = BigInt(nowSeconds());
    const all = [...rows.filter((r) => r.text !== linkRow?.text && !ownedBy(r.orderer, player.key)), ...(linkRow ? [linkRow] : [])];
    const heroes = snap.heroes.filter((h) => !isEgg(h));
    void Promise.all(all.map(async (r) => [r.text, await Promise.all(heroes.filter((h) => h.serial !== r.orderer.serial)
      .map(async (hero) => ({ hero, refusal: await entry(world, r.entry, r.order, r.orderer, hero, now) })))] as const))
      .then((list) => live && setTakers(new Map(list)));
    return () => { live = false; };
  }, [world, player, rows, snap.heroes, linkRow, entry]);

  const openAccept = async (row: Row, hero: Hero, open: (a: Accepting) => void) => {
    const at = row.text;
    say(at, "wait", "Checking the challenge against the ledger…");
    try {
      const a = await acceptOf(world, row, hero, player.key, entry);
      if ("refused" in a) return say(at, "bad", a.refused);
      setStatus(null);
      open(a);
    } catch (e) {
      say(at, "bad", plain("Could not check this challenge", e));
    }
  };

  const publish = async (order: DuelOrder, hero: Hero) => {
    await postOrder(encodeOrder(postedOf(order, hero)));
    say("post", "ok", `Posted. Hero ${serialLabel(hero.serial)}'s challenge is on the board.`);
    reread();
  };

  const reading = !board ? <p className="status-line"><span className="dot wait" />Reading the board…</p>
    : "error" in board ? <p className="status-line" role="alert"><span className="dot bad" />{board.error}.</p> : null;

  return { kind, game, world, player, served, loaded: snap.loaded, takers, link, linked, theirs, yours, mine, idle, preferredHero, preferredItem, reading, reread, say, setStatus, statusAt, openAccept, publish };
}
export type ArenaState = ReturnType<typeof useArena>;

interface BoardProps {
  readonly arena: ArenaState;
  readonly post: PostRefusal;
  /** Marks each challenge of this tab. */
  readonly chip?: ReactNode;
  readonly tip?: ReactNode;
  readonly duel?: { auto: boolean; playFull: () => void };
  /** The tab's own fields, after the post form's shared ones. */
  readonly extra?: ReactNode;
  readonly onAccept: (a: Accepting) => void;
  readonly onPost: (p: Posting) => void;
}

function ArenaStage({ fighter, rating, idle, choose, item, opponent, children }: {
  fighter: Hero | undefined;
  rating: number;
  item: number;
  opponent: string;
  children?: ReactNode;
  idle: readonly Hero[];
  choose: (serial: string) => void;
}) {
  return (
    <>
      <div className="arena-stage">
        <Sparks />
        <div className="arena-fighter" key={fighter?.serial.toString()}>
          {fighter ? <>
            <Creature genome={fighter.sheet.genome as Uint8Array} transparent />
            {item > 0 && <span className="arena-equipped" key={item}><GearGlyph kind={item} /></span>}
            <b>Hero {serialLabel(fighter.serial)}</b>
            <small>{ELEMENTS[elementOf(fighter.sheet.genome as Uint8Array)]} · Lv {levelOf(fighter.state.xp as bigint)} · {rating} rating</small>
          </> : <><span className="arena-blank" aria-hidden="true">+</span><b>Choose a fighter</b></>}
        </div>
        <strong className="arena-versus" aria-hidden="true">VS</strong>
        <div className="arena-fighter arena-unknown">
          {fighter ? <Creature genome={fighter.sheet.genome as Uint8Array} transparent /> : <span className="arena-blank" aria-hidden="true">?</span>}
          <b>Open slot</b><small>{opponent}</small>
        </div>
      </div>
      {(idle.length > 1 || !fighter) && <div className="arena-roster" role="group" aria-label="Choose a fighter">
        {idle.map((h) => (
          <button type="button" key={String(h.serial)} aria-pressed={h.serial === fighter?.serial}
            onClick={() => choose(String(h.serial))}>
            <Creature genome={h.sheet.genome as Uint8Array} transparent />
            <span>{serialLabel(h.serial)}<small>Lv {levelOf(h.state.xp as bigint)}</small></span>
          </button>
        ))}
      </div>}
      {children}
      {fighter && <div className="arena-practice">
        <a href={`#/compare/${fighter.serial}`}>Compare or spar</a>
        <ShareButton href={`#/compare/${fighter.serial}`} title="Arkade Heroes · Free spar"
          label="Invite to spar" text={`Pick a rival for hero ${serialLabel(fighter.serial)}. No stake or energy needed.`} />
      </div>}
    </>
  );
}

/** The parts both arena tabs share: a challenge from a link, the open challenges, your own, and the post form. */
export function ArenaBoard({ arena, post, chip, tip, extra, duel, onAccept, onPost }: BoardProps) {
  const { kind, game, world, player, served, takers, link, linked, theirs, yours, mine, idle, preferredHero, reading, reread, say, setStatus, statusAt } = arena;
  const [form, setForm] = useState({ entryId: "", stake: "0", low: "", high: "", length: 0, item: arena.preferredItem });
  const [range, setRange] = useState<"all" | "matched" | "custom">("all");
  const [customStake, setCustomStake] = useState(false);
  const [pickedHero, setPickedHero] = useState(preferredHero);
  const [withdrawing, setWithdrawing] = useState<Withdraw | null>(null);
  const entries = openOrderEntries(world, kind);
  const entry = entries.find((m) => m.id === form.entryId) ?? entries[0];
  const lengths = entry ? lengthsOf(entry) : [];
  const length = lengths.includes(form.length) ? form.length : lengths[0];
  const poster = idle.find((h) => h.serial.toString() === pickedHero) ?? (pickedHero ? undefined : idle[0]);
  const choices = poster && choicesOf(world, poster);
  const item = choices?.some((c) => c.kind === form.item) ? form.item : 0;
  const power = poster ? ratingOf(poster, item) : 0;
  const band = matchedRange(power);
  const postTitle = useRef<HTMLHeadingElement>(null);
  const boardTitle = useRef<HTMLHeadingElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const ready = !!duel && !duel.auto && range === "matched" && form.stake === "0" && !customStake;
  const prepare = () => {
    if (!duel || !poster || !served || !entry) return;
    setRange("matched");
    setCustomStake(false);
    setForm({ ...form, stake: "0" });
    duel.playFull();
    chime("fight");
    postTitle.current?.focus({ preventScroll: true });
    postTitle.current?.scrollIntoView({ block: "start" });
  };
  const selectHero = (serial: string) => {
    chime("pick");
    setPickedHero(serial);
    setCustomStake(false);
    setForm({ ...form, item: 0, stake: "0" });
  };
  const accepting = (r: Row, h: Hero, gear = 0) => void arena.openAccept(r, h, a => {
    if (!gear) return onAccept(a);
    const live = choicesOf(world, a.acceptor, a.row.order.terms.terms);
    if (!live?.some(c => c.kind === gear && !c.out)) {
      return say(r.text, "bad", "That item is no longer available for this duel. Choose another loadout.");
    }
    onAccept(choosing(world, a, gear));
  });

  const openPost = async (e: FormEvent) => {
    e.preventDefault();
    if (!poster || !entry || length === undefined) return;
    const refuse = (why: string) => say("post", "bad", `${entry.id}: ${why}`);
    const stake = amountOf(form.stake);
    const rating = (text: string, none: number) => (text.trim() === "" ? none : /^\d+$/.test(text.trim()) ? Number(text.trim()) : NaN);
    const { low, high } = range === "all" ? ANY : range === "matched" ? band
      : { low: rating(form.low, ANY.low), high: rating(form.high, ANY.high) };
    if (stake === undefined) return refuse("Write the stake as a whole number of sats.");
    if (!Number.isSafeInteger(low) || !Number.isSafeInteger(high) || high > ANY.high) return refuse("Write each rating as a whole number, or leave it empty for any.");
    say("post", "wait", "Reading the ledger…");
    try {
      const hero = await heroBySerial(world, poster.serial);
      if (!hero || !ownedBy(hero, player.key)) return refuse("This hero is no longer in your wallet.");
      const now = BigInt(nowSeconds());
      const terms = { stake, length, low, high, expiry: openUntil(world, hero, length, now), item };
      const refused = await post(world, entry, hero, terms, now);
      if (refused) return refuse(refused);
      const { program, death } = orderRules(entry);
      const expected = orderDigest({
        module: program, stake, death, energy: 0n,
        length: BigInt(terms.length), terms: duelTerms(low, high, item),
        worldId: world.worldId, serial: hero.serial, epoch: hero.state.epoch as bigint, nonce: (hero.state.sessionNonce as bigint) + 1n, expiry: terms.expiry,
      });
      setStatus(null);
      onPost({ hero, entry, ...terms, expected });
    } catch (err) {
      refuse(plain("Could not read this hero", err));
    }
  };

  const openWithdraw = async (row: Row) => {
    say(row.text, "wait", "Reading the ledger…");
    try {
      const hero = await heroBySerial(world, row.orderer.serial);
      if (!hero || !ownedBy(hero, player.key)) return say(row.text, "bad", "This hero is no longer in your wallet.");
      if (hero.state.mode !== Mode.IDLE) return say(row.text, "bad", "This hero has entered a session, which voided its challenge.");
      const notAfter = BigInt(nowSeconds()) + WITHDRAW_WINDOW;
      setStatus(null);
      setWithdrawing({ hero, notAfter, expected: bumpDigest({ worldId: world.worldId, serial: hero.serial, seq: hero.state.seq as bigint, notAfter }) });
    } catch (e) {
      say(row.text, "bad", plain("Could not read this hero", e));
    }
  };

  const withdraw = async (s: Withdraw, sign: Signer) => {
    await game.submit(bump(world, s.hero, { notAfter: s.notAfter, sig: await sign(s.expected) }));
    setWithdrawing(null);
    say("yours", "ok", `Withdrawn. No open challenge or stud offer of hero ${serialLabel(s.hero.serial)} can start any more.`);
    await game.refresh();
    reread();
  };

  return (
    <>
      {linked !== null && (
        <section className="arena-invite" aria-labelledby="link-title">
          <h2 id="link-title">Challenge from a link</h2>
          {link && "text" in link && tip}
          {!link || "elsewhere" in link ? <p className="status-line"><span className="dot wait" />Checking the challenge against the ledger…</p>
            : "refused" in link ? <p className="status-line" role="alert"><span className="dot bad" />{link.refused}</p>
            : <ul className="challenges"><Challenge row={link} chip={chip} takers={takers.get(link.text)} preferredHero={preferredHero} status={statusAt(link.text)} onAccept={accepting} /></ul>}
        </section>
      )}

      <div className="arena-board-layout" data-empty={!theirs.length && !yours.length && !statusAt("yours")}>
        <div className="challenge-stage" ref={stage}>
          {duel && theirs.length > 0 && <button className="scout-board" type="button" onClick={() => {
            chime("pick");
            boardTitle.current?.focus({ preventScroll: true });
            boardTitle.current?.scrollIntoView({ block: "start" });
          }}>
            <Icon name="trials" /> Scout {theirs.length} open {theirs.length === 1 ? "duel" : "duels"} <Icon name="arrow" />
          </button>}
          <ArenaStage fighter={poster} rating={power} idle={idle} choose={selectHero} item={duel ? item : 0}
            opponent={duel && poster && range === "matched" ? `Ratings ${rangeText(band)}` : "Any eligible rival"}>
            {duel && poster && <DuelPlan key={String(poster.serial)} hero={poster} choices={choices} item={item}
              band={band} ready={ready} available={!!served && !!entry} prepare={prepare}
              choose={k => { chime("pick"); setForm({ ...form, item: k }); }} />}
          </ArenaStage>
          {(!duel || !poster) && (!link || !("text" in link)) && tip}
        </div>
        <div className="arena-board-feed">
          {(yours.length > 0 || statusAt("yours")) && <section className="arena-board-section" aria-labelledby="yours-title">
            <h2 id="yours-title">Your open challenges</h2>
            <ul className="yours">
              {yours.map((r) => {
                const n = serialLabel(r.orderer.serial);
                const href = linkOf(kind, r.text);
                return (
                  <li key={r.text} aria-label={`Your challenge with hero ${n}`}>
                    <h3>Invite a rival to face {n}</h3>
                    <Terms row={r} />
                    <div className="btn-row">
                      {typeof navigator.share === "function" && (
                        <ShareButton href={href} title={kind === "duel" ? "Arkade Heroes · Duel" : "Arkade Heroes · Death match"}
                          className="btn primary sm" label="Invite a rival"
                          text={`Face hero ${n}. Stake per hero ${sats(r.posted.stake)}. ${kind === "duel" ? "Both heroes survive." : "The losing hero is destroyed forever."}`} />
                      )}
                      <ShareButton href={href} title="Arkade Heroes" className="btn sm" copyOnly copied="Link copied. Whoever opens it can accept this challenge." />
                      <button type="button" className="btn ghost sm" onClick={() => void openWithdraw(r)}>Withdraw all for {n}</button>
                    </div>
                    <Line status={statusAt(r.text)} />
                  </li>
                );
              })}
            </ul>
            <Line status={statusAt("yours")} />
          </section>}
          <section className="arena-board-section" aria-labelledby="open-title">
            <h2 id="open-title" ref={boardTitle} tabIndex={-1}>Open challenges</h2>
            {served === null ? <p className="status-line"><span className="dot wait" />Finding opponents…</p>
              : !served ? <p className="muted">The board is offline. You can still open a challenge link.</p>
              : reading ?? (theirs.length === 0 ? <p className="muted">No other challenges yet. Post one and share its link with a friend.</p>
                : <ul className="challenges">{theirs.map((r) => <Challenge key={r.text} row={r} chip={chip} takers={takers.get(r.text)} preferredHero={preferredHero} status={statusAt(r.text)} onAccept={accepting} />)}</ul>)}
          </section>
        </div>
        <section className="challenge-post" aria-labelledby="post-title">
          <h2 id="post-title" ref={postTitle} tabIndex={-1}>Post a challenge</h2>
          {ready && poster && served && entry && <p className="duel-ready" role="status">
            <GearGlyph kind={0} />Full duel · No stake · Auto-concede off
          </p>}
          {!arena.loaded ? <p className="muted">Checking your roster…</p> : idle.length === 0 ? <>
            <p className="muted">{mine.length ? "Your heroes are all in sessions. Return when a fighter is ready." : "Hatch a hero to challenge other players."}</p>
            {mine.length ? <a className="btn primary" href="#/">View roster</a> : <a className="btn primary" href="#/summon">Open hatchery</a>}
          </> : served === null ? <p className="muted">Checking the board…</p>
            : !served || !entry ? <p className="muted">Posting is closed. You can still practice a matchup.</p> : (
            <form className="form post-form" onSubmit={(e) => void openPost(e)}>
              <div className="arena-pick">
                <div className="arena-post-hero" data-testid="challenge-hero" data-serial={poster?.serial.toString()}>
                  {poster ? <><b>Hero {serialLabel(poster.serial)}</b><span>Purse {sats(purseOf(poster))}</span></> : "Choose an available hero"}
                </div>
                {duel ? choices && choices.length > 1 && <button className="arena-kit-change" type="button" onClick={() => {
                  const picked = stage.current?.querySelector<HTMLButtonElement>(".duel-gear [aria-pressed=true]");
                  picked?.focus({ preventScroll: true });
                  picked?.scrollIntoView({ block: "center" });
                }}>
                  {item > 0 && <GearGlyph kind={item} />}
                  {choices.find(c => c.kind === item)?.text}<b>Change</b>
                </button> : <ItemChoice choices={choices} value={item} onChange={(k) => setForm({ ...form, item: k })} />}
              </div>

              <fieldset className="arena-presets">
                <legend>Stake per hero</legend>
                <div>
                  <button type="button" aria-pressed={!customStake && form.stake === "0"} onClick={() => {setCustomStake(false); setForm({ ...form, stake: "0" });}}>No stake</button>
                  <button type="button" aria-pressed={!customStake && form.stake === String(CARRIER)} disabled={!poster || purseOf(poster) < CARRIER}
                    onClick={() => {setCustomStake(false); setForm({ ...form, stake: String(CARRIER) });}}>{sats(CARRIER)}</button>
                  {customStake ? <label className="arena-amount">
                    <input autoFocus aria-label="Stake in sats" inputMode="numeric" autoComplete="off" value={form.stake} onFocus={(e) => e.currentTarget.select()} onChange={(e) => setForm({ ...form, stake: e.target.value })} />
                    sat
                  </label> : <button type="button" onClick={() => {setCustomStake(true); setForm({ ...form, stake: "" });}}>Custom stake</button>}
                </div>
              </fieldset>

              <fieldset className="arena-presets">
                <legend>Opponent rating</legend>
                <div>
                  <button type="button" aria-pressed={range === "all"} onClick={() => setRange("all")}>Anyone</button>
                  <button type="button" aria-pressed={range === "matched"} onClick={() => setRange("matched")}>Within 10%</button>
                  <button type="button" aria-pressed={range === "custom"} onClick={() => setRange("custom")}>Custom</button>
                </div>
                {range === "matched" && <small className="muted">Ratings {rangeText(band)}</small>}
                {range === "custom" && <div className="rating-range">
                  <input className="wallet-input" inputMode="numeric" placeholder="any" aria-label="Lowest rating" value={form.low} onChange={(e) => setForm({ ...form, low: e.target.value })} />
                  <span aria-hidden="true">to</span>
                  <input className="wallet-input" inputMode="numeric" placeholder="any" aria-label="Highest rating" value={form.high} onChange={(e) => setForm({ ...form, high: e.target.value })} />
                </div>}
              </fieldset>
              <div className="arena-limits">
                {entries.length === 1 ? <span>Up to {orderRules(entry).roundCap} rounds</span> : (
                  <select className="wallet-input" aria-label="Module version" value={entry.id} onChange={(e) => setForm({ ...form, entryId: e.target.value })}>
                    {entries.map((m) => <option key={m.id} value={m.id}>{orderRules(m).roundCap} rounds · {m.id}</option>)}
                  </select>
                )}
                <select className="wallet-input" aria-label="Length" value={length} onChange={(e) => setForm({ ...form, length: Number(e.target.value) })}>
                  {lengths.map((s) => <option key={s} value={s}>{hours(s)} limit</option>)}
                </select>
              </div>
              {extra}
              <button type="submit" className={kind === "deathMatch" ? "btn danger" : "btn primary"} disabled={!poster || statusAt("post")?.tone === "wait"}>Post challenge</button>
              <small className="muted">Anyone eligible can accept. <span>It stays open for up to 24 hours, as long as the hero's coin allows.</span></small>
            </form>
          )}
          <Line status={statusAt("post")} />
        </section>
      </div>

      {withdrawing && (
        <SignSheet action="Withdraw all for" serial={withdrawing.hero.serial} expected={withdrawing.expected} failed="Nothing was withdrawn"
          lines={[`Withdraws every open challenge and stud offer of ${serialLabel(withdrawing.hero.serial)} at once.`]}
          onConfirm={(sign) => withdraw(withdrawing, sign)} onCancel={() => setWithdrawing(null)} />
      )}
    </>
  );
}
