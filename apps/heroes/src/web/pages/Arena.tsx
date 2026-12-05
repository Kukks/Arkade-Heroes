import { useEffect, useState, type FormEvent } from "react";
import { hex } from "@scure/base";
import { Mode } from "@arkade/packet-state";
import { bump } from "../../world/actions.ts";
import { MAX_DUEL, MIN_LENGTH, acceptDuel, duelTerms, engageDuel, orderDuel, type DuelOrder } from "../../world/duel.ts";
import { heroBySerial } from "../../world/heroes.ts";
import { acceptDigest, bumpDigest, orderDigest, sessionId } from "../../world/kernel.ts";
import type { Hero } from "../../world/ledger.ts";
import { decodeOrder, encodeOrder, postedOf, type PostedOrder } from "../../world/orders.ts";
import type { Signer } from "../../world/tx.ts";
import type { World } from "../../world/world.ts";
import { listOrders, postOrder } from "../boards.ts";
import { worldServer } from "../coordination.ts";
import { ANY, acceptorChance, challenge, engageInBackground, entryRefusal, kindOf, openUntil, postRefusal, rangeText, ratingOf, setAutoConcede, when } from "../duels.ts";
import { isEgg, nowSeconds } from "../game.ts";
import { amountOf, purseOf } from "../panels/purse.ts";
import { plain } from "../plain.ts";
import { go, sats, useGame, useSnapshot } from "../state.ts";
import { HeroCard, serialLabel } from "../ui/HeroCard.tsx";
import { SignSheet } from "../ui/SignSheet.tsx";
import "./Arena.css";

const ACCEPT_WINDOW = 60n;
const WITHDRAW_WINDOW = 600n;
const READ_EVERY_MS = 10_000;
const LENGTHS = Array.from({ length: MAX_DUEL / MIN_LENGTH }, (_, i) => (i + 1) * MIN_LENGTH);

const clock = (unix: bigint | number) => new Date(Number(unix) * 1000).toLocaleTimeString("en-GB");
const hours = (seconds: bigint | number) => `${Number(seconds) / 3_600} h`;
const pct = (share: number) => `${Math.round(share * 100)}%`;
const linkOf = (text: string) => `${location.origin}${location.pathname}#/arena/accept?o=${text}`;
const ownedBy = (h: Hero | undefined, key: Uint8Array) => h !== undefined && hex.encode(h.sheet.ownerKey as Uint8Array) === hex.encode(key);

interface Row { readonly text: string; readonly posted: PostedOrder; readonly order: DuelOrder; readonly orderer: Hero }
type Read = Row | { readonly refused: string } | { readonly deathMatch: true };
type Board = { readonly rows: readonly Row[] } | { readonly error: string };
interface Taker { readonly hero: Hero; readonly refusal: string | undefined }
interface Status { readonly tone: "wait" | "ok" | "bad"; readonly text: string }

interface Post { readonly kind: "post"; readonly hero: Hero; readonly stake: bigint; readonly length: number; readonly low: number; readonly high: number; readonly expiry: bigint; readonly expected: Uint8Array; readonly auto: boolean }
interface Accept { readonly kind: "accept"; readonly row: Row; readonly orderer: Hero; readonly acceptor: Hero; readonly acceptNotAfter: bigint; readonly expected: Uint8Array; readonly auto: boolean }
interface Withdraw { readonly kind: "withdraw"; readonly hero: Hero; readonly notAfter: bigint; readonly expected: Uint8Array }
type Sheet = Post | Accept | Withdraw;

const NONE: readonly Row[] = [];

/** A challenge as the page checks it: the board only carries the text; the ledger gives the hero, and checkOrder the rest. */
async function readChallenge(world: World, text: string, now: bigint): Promise<Read> {
  let posted: PostedOrder;
  try {
    posted = decodeOrder(text);
  } catch {
    return { refused: "This is not a challenge. Check that you copied all of it." };
  }
  const kind = kindOf(world, posted);
  if (kind === "deathMatch") return { deathMatch: true };
  if (!kind) return { refused: "This challenge is not for a game of this world." };
  const orderer = await heroBySerial(world, posted.serial);
  const c = challenge(world, posted, orderer, now);
  return "refused" in c ? c : { text, posted, order: c.order, orderer: orderer! };
}

async function readBoard(world: World): Promise<Board> {
  const listed = await listOrders();
  if ("error" in listed) return listed;
  try {
    const now = BigInt(nowSeconds());
    const read = await Promise.all(listed.items.map((text) => readChallenge(world, text, now)));
    return { rows: read.filter((r): r is Row => "text" in r) };
  } catch (e) {
    return { error: plain("Could not check the open challenges against the ledger", e) };
  }
}

const chances = new Map<string, number>();
function chanceOf(orderer: Hero, acceptor: Hero): number {
  const key = [orderer, acceptor].map((h) => `${hex.encode(h.sheet.genome as Uint8Array)}.${h.state.xp}`).join(" ");
  let c = chances.get(key);
  if (c === undefined) chances.set(key, (c = acceptorChance(orderer, acceptor)));
  return c;
}

const Line = ({ status }: { status: Status | null }) =>
  status && <p className="status-line" role={status.tone === "bad" ? "alert" : "status"}><span className={`dot ${status.tone}`} />{status.text}</p>;

function Terms({ row }: { row: Row }) {
  const p = row.posted;
  return (
    <dl className="terms">
      <div><dt>Rating</dt><dd className="mono">{ratingOf(row.orderer)}</dd></div>
      <div><dt>Rating range</dt><dd className="mono">{rangeText(p)}</dd></div>
      <div><dt>Stake</dt><dd className="mono">{sats(p.stake)}</dd></div>
      <div><dt>Length</dt><dd className="mono">{hours(p.length)}</dd></div>
      <div><dt>Open until</dt><dd className="mono">{when(p.expiry)}</dd></div>
    </dl>
  );
}

function Challenge({ row, takers, status, onAccept }: { row: Row; takers: readonly Taker[] | undefined; status: Status | null; onAccept: (row: Row, h: Hero) => void }) {
  return (
    <li className="challenge" aria-label={`Challenge from hero ${serialLabel(row.orderer.serial)}`}>
      <HeroCard serial={row.orderer.serial} generation={Number(row.orderer.sheet.generation)} genome={row.orderer.sheet.genome as Uint8Array} />
      <div className="challenge-body">
        <Terms row={row} />
        <h3>Your heroes</h3>
        {!takers ? <p className="status-line"><span className="dot wait" />Checking your heroes…</p>
          : takers.length === 0 ? <p className="muted">You have no hatched hero to send.</p> : (
            <ul className="takers">
              {takers.map(({ hero, refusal }) => {
                const k = serialLabel(hero.serial);
                const share = refusal ? 0 : chanceOf(row.orderer, hero);
                return (
                  <li key={hero.serial.toString()} className={refusal ? "taker out" : "taker"}>
                    <span><b>{k}</b> <span className="mono muted">rating {ratingOf(hero)}</span></span>
                    {refusal ? <span>{refusal}</span> : (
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

export function Arena({ route }: { route: string }) {
  const game = useGame();
  const { world, player } = game;
  const snap = useSnapshot(game);
  const [served, setServed] = useState<boolean | null>(null);
  const [board, setBoard] = useState<Board | null>(null);
  const [reads, setReads] = useState(0);
  const [takers, setTakers] = useState<ReadonlyMap<string, readonly Taker[]>>(new Map());
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [status, setStatus] = useState<{ at: string; status: Status } | null>(null);
  const [acceptAuto, setAcceptAuto] = useState(true);
  const [link, setLink] = useState<Read | null>(null);
  const [form, setForm] = useState({ serial: "", stake: "0", low: "", high: "", length: String(MIN_LENGTH), auto: true });
  const linked = /^\/arena\/accept(\?|$)/.test(route) ? new URLSearchParams(route.split("?")[1] ?? "").get("o") ?? "" : null;
  const reread = () => setReads((n) => n + 1);
  const say = (at: string, tone: Status["tone"], text: string) => setStatus({ at, status: { tone, text } });
  const statusAt = (at: string) => (status?.at === at ? status.status : null);

  const mine = snap.heroes.filter((h) => !isEgg(h));
  const idle = mine.filter((h) => h.state.mode === Mode.IDLE);
  const serial = idle.some((h) => h.serial.toString() === form.serial) ? form.serial : idle[0]?.serial.toString() ?? "";

  useEffect(() => {
    let live = true;
    void worldServer().then((s) => live && setServed(s));
    return () => { live = false; };
  }, []);

  useEffect(() => {
    if (!served) return;
    let live = true;
    const read = () => void readBoard(world).then((b) => live && setBoard(b));
    read();
    const t = setInterval(read, READ_EVERY_MS);
    return () => { live = false; clearInterval(t); };
  }, [world, served, reads]);

  useEffect(() => {
    setLink(null);
    if (linked === null) return;
    let live = true;
    readChallenge(world, linked, BigInt(nowSeconds())).then(
      (r) => live && setLink(r),
      (e: unknown) => live && setLink({ refused: plain("Could not read this challenge's hero", e) }),
    );
    return () => { live = false; };
  }, [world, linked, reads]);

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
      .map(async (hero) => ({ hero, refusal: await entryRefusal(world, r.order, r.orderer, hero, now) })))] as const))
      .then((list) => live && setTakers(new Map(list)));
    return () => { live = false; };
  }, [world, player, rows, snap.heroes, linkRow]);

  const openAccept = async (row: Row, hero: Hero) => {
    const at = row.text;
    say(at, "wait", "Checking the challenge against the ledger…");
    try {
      const [orderer, acceptor] = await Promise.all([heroBySerial(world, row.posted.serial), heroBySerial(world, hero.serial)]);
      if (!acceptor || !ownedBy(acceptor, player.key)) return say(at, "bad", "This hero is no longer in your wallet.");
      const now = BigInt(nowSeconds());
      const c = challenge(world, row.posted, orderer, now);
      if ("refused" in c) return say(at, "bad", c.refused);
      const refusal = await entryRefusal(world, c.order, orderer!, acceptor, now);
      if (refusal) return say(at, "bad", refusal);
      const acceptNotAfter = now + ACCEPT_WINDOW;
      const expected = acceptDigest({
        worldId: world.worldId, serial: acceptor.serial, seq: acceptor.state.seq as bigint, orderDigest: c.order.digest, acceptTerms: new Uint8Array(32),
        ordererSheet: orderer!.sheet, ordererState: orderer!.state, acceptNotAfter,
      });
      setStatus(null);
      setSheet({ kind: "accept", row: { ...row, order: c.order }, orderer: orderer!, acceptor, acceptNotAfter, expected, auto: acceptAuto });
    } catch (e) {
      say(at, "bad", plain("Could not check this challenge", e));
    }
  };

  const accept = async (s: Accept, sign: Signer) => {
    if (BigInt(nowSeconds()) >= s.acceptNotAfter) {
      setSheet(null);
      return say(s.row.text, "bad", "This sheet was open for more than a minute, so its signature could no longer start the duel. Accept again.");
    }
    const acceptance = await acceptDuel(world, s.row.order, s.orderer, s.acceptor, s.acceptNotAfter, sign, BigInt(nowSeconds()));
    setAutoConcede(sessionId(s.orderer.serial, s.row.order.nonce), s.auto);
    void engageInBackground(game, engageDuel(world, s.orderer, s.acceptor, s.row.order, acceptance, BigInt(nowSeconds() - 2)), s.orderer, s.acceptor);
    go(`/hero/${s.acceptor.serial}`);
  };

  const openPost = async (e: FormEvent) => {
    e.preventDefault();
    const stake = amountOf(form.stake);
    const rating = (text: string, none: number) => (text.trim() === "" ? none : /^\d+$/.test(text.trim()) ? Number(text.trim()) : NaN);
    const low = rating(form.low, ANY.low), high = rating(form.high, ANY.high);
    if (stake === undefined) return say("post", "bad", "Write the stake as a whole number of sats.");
    if (!Number.isSafeInteger(low) || !Number.isSafeInteger(high) || high > ANY.high) return say("post", "bad", "Write each rating as a whole number, or leave it empty for any.");
    say("post", "wait", "Reading the ledger…");
    try {
      const hero = await heroBySerial(world, BigInt(serial));
      if (!hero || !ownedBy(hero, player.key)) return say("post", "bad", "This hero is no longer in your wallet.");
      const now = BigInt(nowSeconds());
      const terms = { stake, length: Number(form.length), low, high, expiry: openUntil(world, hero, Number(form.length), now) };
      const refused = await postRefusal(world, hero, terms, now);
      if (refused) return say("post", "bad", refused);
      const expected = orderDigest({
        module: world.duel.pkScript.slice(2), stake, death: 0n, energy: 0n, length: BigInt(terms.length), terms: duelTerms(low, high),
        worldId: world.worldId, serial: hero.serial, epoch: hero.state.epoch as bigint, nonce: (hero.state.sessionNonce as bigint) + 1n, expiry: terms.expiry,
      });
      setStatus(null);
      setSheet({ kind: "post", hero, ...terms, expected, auto: form.auto });
    } catch (err) {
      say("post", "bad", plain("Could not read this hero", err));
    }
  };

  const post = async (s: Post, sign: Signer) => {
    const order = await orderDuel(world, s.hero, s, sign);
    await postOrder(encodeOrder(postedOf(order, s.hero)));
    setAutoConcede(sessionId(s.hero.serial, order.nonce), s.auto);
    setSheet(null);
    say("post", "ok", `Posted. Hero ${serialLabel(s.hero.serial)}'s challenge is on the board.`);
    reread();
  };

  const openWithdraw = async (row: Row) => {
    say(row.text, "wait", "Reading the ledger…");
    try {
      const hero = await heroBySerial(world, row.orderer.serial);
      if (!hero || !ownedBy(hero, player.key)) return say(row.text, "bad", "This hero is no longer in your wallet.");
      if (hero.state.mode !== Mode.IDLE) return say(row.text, "bad", "This hero has entered a session, which voided its challenge.");
      const notAfter = BigInt(nowSeconds()) + WITHDRAW_WINDOW;
      setStatus(null);
      setSheet({ kind: "withdraw", hero, notAfter, expected: bumpDigest({ worldId: world.worldId, serial: hero.serial, seq: hero.state.seq as bigint, notAfter }) });
    } catch (e) {
      say(row.text, "bad", plain("Could not read this hero", e));
    }
  };

  const withdraw = async (s: Withdraw, sign: Signer) => {
    await game.submit(bump(world, s.hero, { notAfter: s.notAfter, sig: await sign(s.expected) }));
    setSheet(null);
    say("yours", "ok", `Withdrawn. No open challenge or stud offer of hero ${serialLabel(s.hero.serial)} can start any more.`);
    await game.refresh();
    reread();
  };

  const copy = async (row: Row) => {
    try {
      await navigator.clipboard.writeText(linkOf(row.text));
      say(row.text, "ok", "Link copied. Whoever opens it can accept this challenge.");
    } catch (e) {
      say(row.text, "bad", plain("Could not copy the link", e));
    }
  };

  const reading = !board ? <p className="status-line"><span className="dot wait" />Reading the board…</p>
    : "error" in board ? <p className="status-line" role="alert"><span className="dot bad" />{board.error}.</p> : null;
  const accepting = (r: Row, h: Hero) => void openAccept(r, h);

  return (
    <>
      <header className="page-head"><h1>Arena</h1></header>
      <nav className="arena-tabs" aria-label="Arena games">
        <a href="#/arena" aria-current="page">Duels</a>
        <a href="#/arena?mode=death">Death matches</a>
      </nav>
      <p className="muted arena-intro">Both heroes in a duel stake the same sats from their purses. The winner's wallet takes the loser's stake, and neither hero can die.</p>
      <label className="check accept-auto">
        <input type="checkbox" checked={acceptAuto} onChange={(e) => setAcceptAuto(e.target.checked)} />
        Auto-concede in duels I accept
      </label>

      {linked !== null && (
        <section className="card" aria-labelledby="link-title">
          <h2 id="link-title">Challenge from a link</h2>
          {!link ? <p className="status-line"><span className="dot wait" />Checking the challenge against the ledger…</p>
            : "deathMatch" in link ? <p>This challenge is a death match. It belongs to the <a href="#/arena?mode=death">death-match tab</a>.</p>
            : "refused" in link ? <p className="status-line" role="alert"><span className="dot bad" />{link.refused}</p>
            : <ul className="challenges"><Challenge row={link} takers={takers.get(link.text)} status={statusAt(link.text)} onAccept={accepting} /></ul>}
        </section>
      )}

      {served === null ? <p className="status-line"><span className="dot wait" />Looking for the world's server…</p>
        : !served ? <section className="card"><h2>Open challenges</h2><p className="muted">This page runs without the world's server, so there is no board. A challenge link still opens here.</p></section> : (
          <>
            <section className="card" aria-labelledby="open-title">
              <h2 id="open-title">Open challenges</h2>
              {reading ?? (theirs.length === 0 ? <p className="muted">No other player has a challenge open. Post one below, or send a link.</p>
                : <ul className="challenges">{theirs.map((r) => <Challenge key={r.text} row={r} takers={takers.get(r.text)} status={statusAt(r.text)} onAccept={accepting} />)}</ul>)}
            </section>
            <section className="card" aria-labelledby="yours-title">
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
            </section>
            <section className="card" aria-labelledby="post-title">
              <h2 id="post-title">Post a challenge</h2>
              {idle.length === 0 ? <p className="muted">{mine.length ? "Your heroes are all in sessions. A hero can post once its session ends." : "You have no hatched hero yet."}</p> : (
                <form className="form post-form" onSubmit={(e) => void openPost(e)}>
                  <label className="field"><span>Hero</span>
                    <select className="wallet-input" value={serial} onChange={(e) => setForm({ ...form, serial: e.target.value })}>
                      {idle.map((h) => <option key={h.serial.toString()} value={h.serial.toString()}>{serialLabel(h.serial)}, rating {ratingOf(h)}, purse {sats(purseOf(h))}</option>)}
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
                    <select className="wallet-input" value={form.length} onChange={(e) => setForm({ ...form, length: e.target.value })}>
                      {LENGTHS.map((s) => <option key={s} value={s}>{hours(s)}</option>)}
                    </select>
                  </label>
                  <label className="check">
                    <input type="checkbox" checked={form.auto} onChange={(e) => setForm({ ...form, auto: e.target.checked })} />
                    Auto-concede in this challenge
                  </label>
                  <div className="btn-row"><button type="submit" className="btn primary">Post challenge</button><span className="muted">It stays open for up to 24 hours, as long as the hero's coin allows.</span></div>
                </form>
              )}
              <Line status={statusAt("post")} />
            </section>
          </>
        )}

      {sheet?.kind === "post" && (() => {
        const n = serialLabel(sheet.hero.serial);
        const who = sheet.low === ANY.low && sheet.high === ANY.high ? "Anyone" : `Anyone whose hero rates ${sheet.low}–${sheet.high}`;
        const staked = sheet.stake > 0n ? `Stake ${sats(sheet.stake)} from ${n}'s purse. If ${n} loses: −${sats(sheet.stake)}.` : "Nothing is staked.";
        return (
          <SignSheet action="Post a challenge for" serial={sheet.hero.serial} expected={sheet.expected} failed="The challenge was not posted"
            lines={[
              `${who} can start this duel with ${n} until ${when(sheet.expiry)}, until ${n} enters any session, or until you withdraw.`,
              `Once started, ${n} is locked up to ${hours(sheet.length)}. ${staked} ${n} cannot die. It spends no energy.`,
              ...(sheet.auto ? [`Auto-concede: your page signs ${n}'s concession without asking again, only if its own check of the drand round says ${n} lost.`] : []),
            ]}
            onConfirm={(sign) => post(sheet, sign)} onCancel={() => setSheet(null)} />
        );
      })()}
      {sheet?.kind === "accept" && (() => {
        const k = serialLabel(sheet.acceptor.serial), stake = sheet.row.posted.stake, ends = sheet.acceptNotAfter + sheet.row.posted.length;
        return (
          <SignSheet action="Accept with" serial={sheet.acceptor.serial} expected={sheet.expected} failed="The duel did not start"
            facts={{ lose: sats(stake), die: false, energy: "None", endsBy: ends }}
            lines={[
              stake > 0n ? `${k} accepts: stake ${sats(stake)} from ${k}'s purse.` : `${k} accepts: nothing is staked.`,
              `${k} is locked until ${when(ends)}.`,
              `Anyone holding both signatures can start it until ${clock(sheet.acceptNotAfter)}; this page starts it now.`,
              ...(sheet.auto ? [`Auto-concede: your page signs ${k}'s concession without asking again, only if its own check of the drand round says ${k} lost.`] : []),
            ]}
            onConfirm={(sign) => accept(sheet, sign)} onCancel={() => setSheet(null)} />
        );
      })()}
      {sheet?.kind === "withdraw" && (
        <SignSheet action="Withdraw all for" serial={sheet.hero.serial} expected={sheet.expected} failed="Nothing was withdrawn"
          lines={[`Withdraws every open challenge and stud offer of ${serialLabel(sheet.hero.serial)} at once.`]}
          onConfirm={(sign) => withdraw(sheet, sign)} onCancel={() => setSheet(null)} />
      )}
    </>
  );
}
