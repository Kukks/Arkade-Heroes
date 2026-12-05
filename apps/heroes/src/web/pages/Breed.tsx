import { useEffect, useState } from "react";
import { hex } from "@scure/base";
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
import { LANE_BUSY, NO_BREED, isEgg, nowSeconds, roundOf } from "../game.ts";
import { nextAction } from "../modules.ts";
import { amountOf, anyClaimed, purseOf } from "../panels/purse.ts";
import { plain } from "../plain.ts";
import { go, sats, useGame, useNow, useSnapshot } from "../state.ts";
import { HeroCard, serialLabel as label } from "../ui/HeroCard.tsx";
import { SignSheet } from "../ui/SignSheet.tsx";
import {
  CONFIRM_SLACK, breedLines, breedRefusal, builderRefusal, hours, laneRefusal, offerRefusal, previewOf, roundFor, studLines, studProblem, when,
  type Pair, type Preview,
} from "./breed.ts";
import { EggClock, genomeOf } from "./Summon.tsx";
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

export function Breed(_: { route: string }) {
  const game = useGame();
  const lane = game.lane ?? game.busyLane;
  return lane ? <Breeding lane={lane} laneBusy={!game.lane} /> : (
    <div className="breed">
      <header className="page-head"><h1>Breed</h1></header>
      <p className="muted">{game.world.manifest.lanes.every((l) => game.closed.has(l.id)) ? NO_BREED : LANE_BUSY}</p>
    </div>
  );
}

function Breeding({ lane: open, laneBusy }: { lane: Lane; laneBusy: boolean }) {
  const game = useGame();
  const { world, player } = game;
  const snap = useSnapshot(game);
  const now = useNow();
  const fee = open.breedPrice;
  const [board, setBoard] = useState<Board | null>(null);
  const [reads, setReads] = useState(0);
  const [damPick, setDam] = useState("");
  const [sirePick, setSire] = useState("");
  const [offerPick, setOfferPick] = useState("");
  const [feeText, setFeeText] = useState(String(CARRIER));
  const [openFor, setOpenFor] = useState(String(OPEN_FOR[1][1]));
  const [sheet, setSheet] = useState<BreedSheet | OfferSheet | null>(null);
  const [status, setStatus] = useState<Status | null>(null);
  const [offerStatus, setOfferStatus] = useState<Status | null>(null);
  const [busy, setBusy] = useState(false);
  const [seen, setSeen] = useState<ReadonlySet<bigint>>(new Set());
  const reread = () => setReads((n) => n + 1);

  useEffect(() => {
    let live = true;
    const read = () => void readBoard(world).then((b) => { if (live) setBoard(b); });
    read();
    const t = setInterval(read, BOARD_MS);
    return () => { live = false; clearInterval(t); };
  }, [world, reads]);

  const eggs = snap.heroes.filter((h) => isEgg(h) && h.sheet.generation !== 0n);
  const hatched = snap.heroes.filter((h) => !isEgg(h) && seen.has(h.serial));
  useEffect(() => {
    if (eggs.some((h) => !seen.has(h.serial))) setSeen(new Set([...seen, ...eggs.map((h) => h.serial)]));
  }, [eggs, seen]);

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
  const offerSerial = offerPick || (mine[0] ? String(mine[0].serial) : "");
  const unread = board === null ? "Reading the stud board…" : "none" in board ? "This world has no stud board" : "error" in board ? "The stud board could not be read" : null;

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
    const studFee = amountOf(feeText);
    if (studFee === undefined) return setOfferStatus({ tone: "bad", text: "Enter a whole number of sats." });
    setBusy(true);
    setOfferStatus({ tone: "wait", text: "Reading the ledger…" });
    try {
      const live = await heroBySerial(world, BigInt(offerSerial));
      if (!live || !ownedBy(live, player.key)) return setOfferStatus({ tone: "bad", text: `${label(BigInt(offerSerial))} is no longer in your wallet.` });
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
    setSire(`stud:${serial}`);
    setStatus(null);
    document.getElementById("pair-title")?.scrollIntoView({ block: "start" });
  };

  const rowStatus = (r: Row): Status => {
    if (r.unread) return { tone: "bad", text: r.unread };
    if (!r.sire) return { tone: "bad", text: `${label(r.stud.serial)} is no longer on the ledger.` };
    const problem = studProblem(world, r.stud, r.sire, BigInt(now), label);
    if (problem) return { tone: "bad", text: problem };
    const next = nextAction(world, r.sire, now);
    return { tone: next.tone === "ok" ? "ok" : "wait", text: next.text };
  };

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
          return (
            <li key={String(r.stud.serial)} data-testid={own ? "own-stud" : "stud"}>
              <b className="who">{label(r.stud.serial)}{r.sire && <small> GEN·{String(r.sire.sheet.generation)}</small>}</b>
              <span className="facts">Stud fee <b>{sats(r.stud.studFee)}</b></span>
              {r.sire && <span className="facts"><b>{String(r.sire.state.breedsLeft)}</b> breeds left</span>}
              <span className="facts">Open until {when(r.stud.expiry)}</span>
              <span className="status-line" data-testid="stud-status"><span className={`dot ${st.tone}`} />{st.text}</span>
              {own
                ? <a className="btn sm ghost" href={`#/hero/${r.stud.serial}`}>Withdraw all on {label(r.stud.serial)}'s page</a>
                : st.tone !== "bad" && <button type="button" className="btn sm" onClick={() => pickSire(r.stud.serial)}>Use as sire</button>}
            </li>
          );
        })}
      </ul>
    );
  };

  return (
    <div className="breed">
      <header className="page-head">
        <h1>Breed</h1>
        <span className="chip">Lane fee <b>{sats(fee)}</b></span>
      </header>
      {eggs.length > 0 && (
        <div className="grid cols">
          {eggs.map((h) => (
            <div key={h.serial.toString()} className="roster-item" data-testid="bred-egg">
              <p className="status-line" role="status"><span className="dot wait" />Your egg of {label(h.sheet.dam as bigint)} and {label(h.sheet.sire as bigint)} waits for drand round {roundOf(h)}.</p>
              <HeroCard serial={h.serial} generation={Number(h.sheet.generation)} genome={null} round={roundOf(h)} />
              <EggClock hero={h} />
            </div>
          ))}
        </div>
      )}
      {hatched.length > 0 && (
        <div className="grid cols reveal-row">
          {hatched.map((h) => (
            <div key={h.serial.toString()} className="roster-item" data-testid="bred-hatched">
              <p className="status-line" role="status"><span className="dot ok" />Hatched.</p>
              <HeroCard serial={h.serial} generation={Number(h.sheet.generation)} genome={genomeOf(h)} reveal />
              <div className="btn-row"><button type="button" className="btn primary" onClick={() => go(`/hero/${h.serial}`)}>Open this hero</button></div>
            </div>
          ))}
        </div>
      )}
      <div className="grid two">
        <section className="card" aria-labelledby="pair-title">
          <h2 id="pair-title">Pair</h2>
          <div className="breed-pickers">
            <label className="field"><span>Dam</span>
              <select className="wallet-input" value={damPick} onChange={(e) => { setDam(e.target.value); setStatus(null); }}>
                <option value="">Choose a hero</option>
                {mine.map((h) => <option key={String(h.serial)} value={String(h.serial)}>{label(h.serial)}, purse {sats(purseOf(h))}</option>)}
              </select>
            </label>
            <label className="field"><span>Sire</span>
              <select className="wallet-input" value={sirePick} onChange={(e) => { setSire(e.target.value); setStatus(null); }}>
                <option value="">Choose a hero</option>
                <optgroup label="Your heroes">
                  {mine.filter((h) => h !== dam).map((h) => <option key={String(h.serial)} value={`own:${h.serial}`}>{label(h.serial)}, generation {String(h.sheet.generation)}</option>)}
                </optgroup>
                <optgroup label="Stud board">
                  {unread ? <option disabled>{unread}</option>
                    : theirs.filter((r) => r.sire).map((r) => <option key={String(r.stud.serial)} value={`stud:${r.stud.serial}`}>{label(r.stud.serial)}, stud fee {sats(r.stud.studFee)}</option>)}
                </optgroup>
              </select>
            </label>
          </div>
          {pair && preview ? (
            <>
              <p className="cross" aria-hidden="true">
                <b className="dam">{label(pair.dam.serial)}</b><i>×</i><b className={pair.stud ? "sire theirs" : "sire"}>{label(pair.sire.serial)}</b>
                <span className="egg">GEN·{preview.generation} egg</span>
              </p>
              <div className="kv" data-testid="preview">
                <div><span>Child's generation</span><b className="mono" data-testid="preview-generation">{preview.generation}</b></div>
                <div><span>Kin</span><b data-testid="preview-kin">{preview.kin ? "Yes" : "No"}</b></div>
                <div><span>Lane fee</span><b className="mono" data-testid="preview-fee">{sats(preview.fee)}</b></div>
                <div><span>Stud fee</span><b className="mono" data-testid="preview-stud">{preview.studFee > 0n ? `${sats(preview.studFee)} to ${label(pair.sire.serial)}'s owner` : "None"}</b></div>
                <div><span>The egg's own coin</span><b className="mono">{sats(CARRIER)}</b></div>
                <div><span>Purse now</span><b className="mono" data-testid="preview-purse">{sats(preview.purse)}</b></div>
                <div><span>Purse after</span><b className="mono" data-testid="preview-after">{preview.after < 0n ? `${sats(-preview.after)} short` : sats(preview.after)}</b></div>
                <div><span>Rest</span><b>{preview.damRest === preview.sireRest ? `Both ${hours(preview.damRest)}` : `${label(pair.dam.serial)} ${hours(preview.damRest)}, ${label(pair.sire.serial)} ${hours(preview.sireRest)}`}</b></div>
              </div>
              {preview.kin && <p className="muted">The parents are related, so the egg mutates more often and its vitality starts lower.</p>}
              {refusal && <p className="status-line" role="alert" data-testid="refusal"><span className="dot bad" />{refusal}</p>}
              {preview.after < 0n && <p className="muted"><a href={`#/hero/${pair.dam.serial}`}>Deposit into {label(pair.dam.serial)}</a> to cover the {sats(-preview.after)} it lacks.</p>}
            </>
          ) : <p className="muted">{mine.length === 0 ? "Breeding takes a hatched hero of yours as the dam." : "Choose a dam of yours and a sire: another of yours, or one from the stud board."}</p>}
          {status && <Line s={status} />}
          <div className="btn-row">
            <button type="button" className="btn primary" disabled={!pair || !!refusal || busy || laneBusy} onClick={() => pair && void openBreed(pair)}>
              {preview ? `Breed for ${sats(preview.fee + preview.studFee + CARRIER)}` : "Breed"}
            </button>
          </div>
        </section>
        <section className="card" aria-labelledby="mine-title">
          <h2 id="mine-title">Your heroes</h2>
          {!snap.loaded ? <Line s={{ tone: "wait", text: "Reading the ledger…" }} />
            : mine.length === 0 ? (
              <>
                <p className="muted">You have no hatched hero yet.</p>
                <div className="btn-row"><button type="button" className="btn" onClick={() => go("/summon")}>Summon a hero</button></div>
              </>
            ) : (
              <ul className="breed-list">
                {mine.map((h) => {
                  const next = nextAction(world, h, now);
                  return (
                    <li key={String(h.serial)} data-testid="breeder">
                      <b className="who">{label(h.serial)}<small> GEN·{String(h.sheet.generation)}</small></b>
                      <span className="facts"><b>{String(h.state.breedsLeft)}</b> breeds left</span>
                      <span className="facts">Purse <b>{sats(purseOf(h))}</b></span>
                      <span className="status-line"><span className={`dot ${next.tone}`} />{next.text}</span>
                    </li>
                  );
                })}
              </ul>
            )}
        </section>
      </div>
      <div className="grid two">
        <section className="card" aria-labelledby="board-title">
          <h2 id="board-title">Stud board</h2>
          <p className="muted">Other players' heroes, offered for a fee. This page checks each offer against the ledger.</p>
          {boardBody(theirs, false)}
        </section>
        <section className="card" aria-labelledby="offer-title">
          <h2 id="offer-title">Offer a stud</h2>
          {mine.length === 0 ? <p className="muted">You need a hatched hero to offer.</p> : (
            <form className="form" onSubmit={(e) => { e.preventDefault(); void openOffer(); }}>
              <label className="field"><span>Hero</span>
                <select className="wallet-input" value={offerSerial} onChange={(e) => { setOfferPick(e.target.value); setOfferStatus(null); }}>
                  {mine.map((h) => <option key={String(h.serial)} value={String(h.serial)}>{label(h.serial)}, {String(h.state.breedsLeft)} breeds left</option>)}
                </select>
              </label>
              <div className="breed-pickers">
                <label className="field"><span>Stud fee in sats</span>
                  <input className="wallet-input" inputMode="numeric" autoComplete="off" value={feeText} onChange={(e) => { setFeeText(e.target.value); setOfferStatus(null); }} />
                </label>
                <label className="field"><span>Open for</span>
                  <select className="wallet-input" value={openFor} onChange={(e) => setOpenFor(e.target.value)}>
                    {OPEN_FOR.map(([text, s]) => <option key={s} value={String(s)}>{text}</option>)}
                  </select>
                </label>
              </div>
              <div className="btn-row"><button type="submit" className="btn" disabled={busy}>Offer {label(BigInt(offerSerial))} as a stud</button></div>
            </form>
          )}
          {offerStatus && <Line s={offerStatus} />}
          <h3>Your stud offers</h3>
          {boardBody(ours, true)}
        </section>
      </div>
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
    </div>
  );
}
