import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { Mode } from "@arkade/packet-state";
import { bump } from "../../world/actions.ts";
import { duelTerms, heldKind, type DuelOrder } from "../../world/duel.ts";
import { heroBySerial } from "../../world/heroes.ts";
import { bumpDigest, orderDigest } from "../../world/kernel.ts";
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
import { SignSheet } from "../ui/SignSheet.tsx";
import {
  READ_EVERY_MS, WITHDRAW_WINDOW, acceptOf, acceptRoute, chanceOf, choicesOf, hours, lengthsOf, linkOf, orderItem, ownedBy, pct, readBoard, readChallenge,
  type Accepting, type Board, type Choice, type EntryRefusal, type Kind, type PostRefusal, type PostTerms, type Read, type Row,
} from "./challenges.ts";
import "./Arena.css";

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

/** The one item a post form or an accept sheet declares; nothing in a world without gear. */
export function ItemChoice({ choices, value, onChange }: { choices: readonly Choice[] | undefined; value: number; onChange: (kind: number) => void }) {
  if (!choices) return null;
  if (choices.length === 1) return <p className="muted">This hero carries no item. Stash one from its bag.</p>;
  return (
    <label className="field"><span>Item</span>
      <select className="wallet-input" value={value} onChange={(e) => onChange(Number(e.target.value))}>
        {choices.map((c) => <option key={c.kind} value={c.kind} disabled={c.out}>{c.out ? `${c.text}: outside the rating range` : c.text}</option>)}
      </select>
    </label>
  );
}

function Challenge({ row, chip, takers, preferredHero, status, onAccept }: {
  row: Row; chip: ReactNode; takers: readonly Taker[] | undefined; preferredHero: string;
  status: Status | null; onAccept: (row: Row, h: Hero) => void;
}) {
  const { world } = useGame();
  const item = heldKind(world, row.orderer, row.posted.item);
  const { roundCap } = orderRules(row.entry);
  const preferred = takers?.find((taker) => !taker.refusal && taker.hero.serial.toString() === preferredHero);
  const choices = preferred && takers ? [preferred, ...takers.filter((taker) => taker !== preferred)] : takers;
  return (
    <li className="challenge" aria-label={`Challenge from hero ${serialLabel(row.orderer.serial)}`}>
      <div className="challenge-fighter">
        <Creature genome={row.orderer.sheet.genome as Uint8Array} transparent />
        <b>Hero {serialLabel(row.orderer.serial)}</b>
        {chip}
      </div>
      <div className="challenge-body">
        <Terms row={row} />
        <h3>Choose your fighter</h3>
        {!choices ? <p className="status-line"><span className="dot wait" />Checking your heroes…</p>
          : choices.length === 0 ? <p className="muted">You have no hatched hero to send.</p> : (
            <ul className="takers">
              {choices.map(({ hero, refusal }) => {
                const k = serialLabel(hero.serial);
                const share = refusal ? 0 : chanceOf(row.orderer, hero, roundCap, item);
                return (
                  <li key={hero.serial.toString()} className={refusal ? "taker out" : "taker"}>
                    <span className="taker-fighter"><Creature genome={hero.sheet.genome as Uint8Array} transparent /><span><b>{k}</b><small>Rating {ratingOf(hero)}</small></span></span>
                    {refusal ? <span>{row.entry.id}: {refusal}</span> : (
                      <>
                        <span className="chance" title={`${k} won ${pct(share)} of 256 practice fights against this hero`}>
                          <span className="chance-bar" aria-hidden="true"><i style={{ width: pct(share) }} /></span>
                          <b className="mono">{pct(share)}</b> to win
                        </span>
                        <button type="button" className="btn primary sm" onClick={() => onAccept(row, hero)}>Accept with {k}</button>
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
  const theirs = rows.filter((r) => !ownedBy(r.orderer, player.key));
  const yours = rows.filter((r) => ownedBy(r.orderer, player.key));
  const linkRow = link && "text" in link ? link : null;

  useEffect(() => {
    let live = true;
    const now = BigInt(nowSeconds());
    const all = [...rows.filter((r) => !ownedBy(r.orderer, player.key)), ...(linkRow ? [linkRow] : [])];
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

  return { kind, game, world, player, served, takers, link, linked, theirs, yours, mine, idle, preferredHero, reading, reread, say, setStatus, statusAt, openAccept, publish };
}
export type ArenaState = ReturnType<typeof useArena>;

interface BoardProps {
  readonly arena: ArenaState;
  readonly post: PostRefusal;
  /** Marks each challenge of this tab. */
  readonly chip?: ReactNode;
  /** The tab's own fields, after the post form's shared ones. */
  readonly extra?: ReactNode;
  readonly onAccept: (a: Accepting) => void;
  readonly onPost: (p: Posting) => void;
}

/** The parts both arena tabs share: a challenge from a link, the open challenges, your own, and the post form. */
export function ArenaBoard({ arena, post, chip, extra, onAccept, onPost }: BoardProps) {
  const { kind, game, world, player, served, takers, link, linked, theirs, yours, mine, idle, preferredHero, reading, reread, say, setStatus, statusAt } = arena;
  const [form, setForm] = useState({ entryId: "", stake: "0", low: "", high: "", length: 0, item: 0 });
  const [pickedHero, setPickedHero] = useState<{ routeHero: string; serial: string }>();
  const [withdrawing, setWithdrawing] = useState<Withdraw | null>(null);
  const entries = openOrderEntries(world, kind);
  const entry = entries.find((m) => m.id === form.entryId) ?? entries[0];
  const lengths = entry ? lengthsOf(entry) : [];
  const length = lengths.includes(form.length) ? form.length : lengths[0];
  const requestedHero = pickedHero?.routeHero === preferredHero ? pickedHero.serial : preferredHero;
  const poster = idle.find((h) => h.serial.toString() === requestedHero) ?? (preferredHero ? undefined : idle[0]);
  const serial = poster?.serial.toString() ?? "";
  const choices = poster && choicesOf(world, poster);
  const item = choices?.some((c) => c.kind === form.item) ? form.item : 0;
  const accepting = (r: Row, h: Hero) => void arena.openAccept(r, h, onAccept);

  const openPost = async (e: FormEvent) => {
    e.preventDefault();
    if (!poster || !entry || length === undefined) return;
    const refuse = (why: string) => say("post", "bad", `${entry.id}: ${why}`);
    const stake = amountOf(form.stake);
    const rating = (text: string, none: number) => (text.trim() === "" ? none : /^\d+$/.test(text.trim()) ? Number(text.trim()) : NaN);
    const low = rating(form.low, ANY.low), high = rating(form.high, ANY.high);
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

  const copy = async (row: Row) => {
    try {
      await navigator.clipboard.writeText(linkOf(kind, row.text));
      say(row.text, "ok", "Link copied. Whoever opens it can accept this challenge.");
    } catch (e) {
      say(row.text, "bad", plain("Could not copy the link", e));
    }
  };

  return (
    <>
      {linked !== null && (
        <section className="card" aria-labelledby="link-title">
          <h2 id="link-title">Challenge from a link</h2>
          {!link || "elsewhere" in link ? <p className="status-line"><span className="dot wait" />Checking the challenge against the ledger…</p>
            : "refused" in link ? <p className="status-line" role="alert"><span className="dot bad" />{link.refused}</p>
            : <ul className="challenges"><Challenge row={link} chip={chip} takers={takers.get(link.text)} preferredHero={preferredHero} status={statusAt(link.text)} onAccept={accepting} /></ul>}
        </section>
      )}

      {served === null ? <p className="status-line"><span className="dot wait" />Looking for the world's server…</p>
        : !served ? <section className="card"><h2>Open challenges</h2><p className="muted">This page runs without the world's server, so there is no board. A challenge link still opens here.</p></section> : (
          <div className="arena-board-layout">
            <div className="arena-board-feed">
            <section className="arena-board-section" aria-labelledby="open-title">
              <h2 id="open-title">Open challenges</h2>
              {reading ?? (theirs.length === 0 ? <p className="muted">No other player has a challenge open. Post one below, or send a link.</p>
                : <ul className="challenges">{theirs.map((r) => <Challenge key={r.text} row={r} chip={chip} takers={takers.get(r.text)} preferredHero={preferredHero} status={statusAt(r.text)} onAccept={accepting} />)}</ul>)}
            </section>
            {(yours.length > 0 || statusAt("yours")) && <section className="arena-board-section" aria-labelledby="yours-title">
              <h2 id="yours-title">Your open challenges</h2>
              {reading ?? (yours.length === 0 ? <p className="muted">You have no challenge on the board.</p> : (
                <ul className="yours">
                  {yours.map((r) => {
                    const n = serialLabel(r.orderer.serial);
                    return (
                      <li key={r.text} aria-label={`Your challenge with hero ${n}`}>
                        <b className="yours-name">{n}</b>
                        <Terms row={r} />
                        <div className="btn-row">
                          <button type="button" className="btn sm" onClick={() => void copy(r)}>Copy link</button>
                          <button type="button" className="btn ghost sm" onClick={() => void openWithdraw(r)}>Withdraw all for {n}</button>
                        </div>
                        <Line status={statusAt(r.text)} />
                      </li>
                    );
                  })}
                </ul>
              ))}
              <Line status={statusAt("yours")} />
            </section>}
            </div>
            <section className="card challenge-post" aria-labelledby="post-title">
              <h2 id="post-title">Post a challenge</h2>
              {!entry ? <p className="muted">No module version on this tab takes new challenges.</p>
                : idle.length === 0 ? <p className="muted">{mine.length ? "Your heroes are all in sessions. A hero can post once its session ends." : "You have no hatched hero yet."}</p> : (
                <form className="form post-form" onSubmit={(e) => void openPost(e)}>
                  <label className="field"><span>Hero</span>
                    <select className="wallet-input" value={serial} onChange={(e) => setPickedHero({ routeHero: preferredHero, serial: e.target.value })}>
                      {!poster && <option value="" disabled>Choose an available hero</option>}
                      {idle.map((h) => <option key={h.serial.toString()} value={h.serial.toString()}>{serialLabel(h.serial)}, rating {ratingOf(h)}, purse {sats(purseOf(h))}</option>)}
                    </select>
                  </label>
                  <label className="field"><span>Module version</span>
                    <select className="wallet-input" value={entry.id} onChange={(e) => setForm({ ...form, entryId: e.target.value })}>
                      {entries.map((m) => <option key={m.id} value={m.id}>{m.id}</option>)}
                    </select>
                  </label>
                  <label className="field"><span>Stake in sats</span>
                    <input className="wallet-input" inputMode="numeric" autoComplete="off" value={form.stake} onChange={(e) => setForm({ ...form, stake: e.target.value })} />
                    <small className="muted">0, or 330 up to the hero's purse.</small>
                  </label>
                  <fieldset className="field rating-range">
                    <legend>Rating range</legend>
                    <input className="wallet-input" inputMode="numeric" placeholder="any" aria-label="Lowest rating" value={form.low} onChange={(e) => setForm({ ...form, low: e.target.value })} />
                    <span aria-hidden="true">to</span>
                    <input className="wallet-input" inputMode="numeric" placeholder="any" aria-label="Highest rating" value={form.high} onChange={(e) => setForm({ ...form, high: e.target.value })} />
                  </fieldset>
                  <label className="field"><span>Length</span>
                    <select className="wallet-input" value={length} onChange={(e) => setForm({ ...form, length: Number(e.target.value) })}>
                      {lengths.map((s) => <option key={s} value={s}>{hours(s)}</option>)}
                    </select>
                  </label>
                  <ItemChoice choices={choices} value={item} onChange={(k) => setForm({ ...form, item: k })} />
                  {extra}
                  <div className="btn-row"><button type="submit" className="btn primary" disabled={!poster}>Post challenge</button><span className="muted">It stays open for up to 24 hours, as long as the hero's coin allows.</span></div>
                </form>
              )}
              <Line status={statusAt("post")} />
            </section>
          </div>
        )}

      {withdrawing && (
        <SignSheet action="Withdraw all for" serial={withdrawing.hero.serial} expected={withdrawing.expected} failed="Nothing was withdrawn"
          lines={[`Withdraws every open challenge and stud offer of ${serialLabel(withdrawing.hero.serial)} at once.`]}
          onConfirm={(sign) => withdraw(withdrawing, sign)} onCancel={() => setWithdrawing(null)} />
      )}
    </>
  );
}
