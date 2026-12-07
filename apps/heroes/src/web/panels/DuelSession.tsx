import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { hex } from "@scure/base";
import { EVMNET, fetchRound, verifyBeacon } from "@arkade/beacon";
import { Mode } from "@arkade/packet-state";
import { duelRound, duelSeed } from "../../engine/duel.ts";
import { challengerOf, type Pair } from "../../world/duel.ts";
import type { Hero } from "../../world/ledger.ts";
import { decodeOrder } from "../../world/orders.ts";
import { withPartner } from "../../world/sessions.ts";
import { duelCap, type Derived, type World } from "../../world/world.ts";
import { listOrders } from "../boards.ts";
import { worldServer } from "../coordination.ts";
import {
  REFUSED, autoConcede, challenge, decided, declaredOf, engagementOf, fightEntryOf, forgetEngagement, freedNow, itemLine, kindOf, liveOf, onEngagement, pairBefore, rangeOf, rangeText,
  rememberDuel, replayOf, settledOf, when, type Engagement, type Settled,
} from "../duels.ts";
import { nowSeconds } from "../game.ts";
import { sessionOf } from "../modules.ts";
import { plain } from "../plain.ts";
import { Creature } from "../render/Creature.tsx";
import { go, sats, useGame, useNow, useSnapshot } from "../state.ts";
import { serialLabel } from "../ui/HeroCard.tsx";
import "../pages/Arena.css";

type Tone = "ok" | "wait" | "info" | "bad";
type Beacon = { readonly sig: Uint8Array } | { readonly error: string } | null;
type After =
  | { readonly kind: "settled"; readonly settled: Settled; readonly round: number; readonly sig: Uint8Array | undefined }
  | { readonly kind: "freed" }
  | { readonly kind: "none" };
interface Check { readonly label: string; readonly value: string; readonly ok: boolean | null }

const bytes = (v: unknown) => v as Uint8Array;
const sidOf = (pair: Pair) => bytes(pair[0].state.sessionId);
const termsOf = (h: Hero) => bytes(h.roll!.data).subarray(1, 33);
const signatureOf = (round: number) => fetchRound(round).then((r) => hex.decode(r.signature));

export function useBeacon(round: number | undefined): Beacon {
  const [got, setGot] = useState<Beacon>(null);
  useEffect(() => {
    setGot(null);
    if (round === undefined) return;
    let live = true;
    signatureOf(round).then(
      (sig) => live && setGot({ sig }),
      (e: unknown) => live && setGot({ error: plain(`Could not fetch drand round ${round}`, e) }),
    );
    return () => { live = false; };
  }, [round]);
  return got;
}

export const Status = ({ tone, children }: { tone: Tone; children: ReactNode }) =>
  <p className="status-line" role={tone === "bad" ? "alert" : "status"}><span className={`dot ${tone}`} /><span>{children}</span></p>;

const Panel = ({ title, children }: { title: string; children: ReactNode }) =>
  <section className="card duel" data-testid="duel" aria-label={title}><h2>{title}</h2>{children}</section>;

export function Matchup({ pair, waiting }: { pair: Pair; waiting?: { left: number; total: number } | undefined }) {
  return (
    <div className="duel-matchup" aria-hidden="true">
      {pair.map((h) => (
        <div key={h.serial.toString()} className="duel-contender">
          <Creature genome={h.sheet.genome as Uint8Array} transparent />
          <b>{serialLabel(h.serial)}</b>
        </div>
      ))}
      <span className="duel-versus">VS</span>
      {waiting && <div className="duel-wait-track"><span style={{ width: `${100 * Math.max(0, Math.min(1, 1 - waiting.left / Math.max(1, waiting.total)))}%` }} /></div>}
    </div>
  );
}

/** A row for each side of `pair` that declared an item: held, or no longer held and fighting with none. */
export function Items({ pair }: { pair: Pair }) {
  const { world } = useGame();
  return <>{declaredOf(world, pair).map((d, i) => d.kind !== 0 && <div key={i}><span>{serialLabel(pair[i]!.serial)}'s item</span><b>{itemLine(world, d)}</b></div>)}</>;
}

function Starting({ hero, engagement }: { hero: Hero; engagement: Engagement }) {
  if (engagement.state === "engaging") return <Panel title="Duel"><Status tone="wait">Starting the duel…</Status></Panel>;
  return (
    <Panel title="Duel">
      <Status tone="bad">{engagement.state === "refused" ? REFUSED : `${engagement.text}.`}</Status>
      <div className="btn-row">
        <button type="button" className="btn" onClick={() => { forgetEngagement(hero.serial); go("/arena"); }}>Back to the arena</button>
      </div>
    </Panel>
  );
}

function InDuel({ hero, entry }: { hero: Hero; entry: Derived }) {
  const game = useGame();
  const snap = useSnapshot(game);
  const now = useNow();
  const [pair, setPair] = useState<Pair | { error: string } | null>(null);
  const at = `${hero.coin.txid}:${hero.coin.vout}`;
  useEffect(() => {
    rememberDuel(hero);
    let live = true;
    withPartner(game.world, hero, (s) => snap.heroes.find((h) => h.serial === s)).then(
      (hs) => live && setPair(hs.length === 2 ? (hs as unknown as Pair) : { error: "Could not find the other hero in this duel" }),
      (e: unknown) => live && setPair({ error: plain("Could not read the other hero in this duel", e) }),
    );
    return () => { live = false; };
  }, [game, at]);
  const ready = pair && !("error" in pair) && pair.every((h) => h.roll) && fightEntryOf(game.world, pair) === entry ? pair : undefined;
  const state = ready && liveOf(game.world, ready, [ready[0].roll!, ready[1].roll!], now);
  const round = ready && duelRound(ready[0].state.sessionStart as bigint);
  const beacon = useBeacon(state?.kind === "drawn" || state?.kind === "running" ? round : undefined);

  if (!ready || !state) {
    return <Panel title="In a duel">{pair && "error" in pair ? <Status tone="bad">{pair.error}.</Status> : <Status tone="wait">Reading the duel…</Status>}</Panel>;
  }
  const c = challengerOf(ready);
  const i = ready[0].serial === hero.serial ? 0 : 1;
  const n = serialLabel(hero.serial), k = serialLabel(ready[1 - i]!.serial);
  const stake = BigInt(hero.coin.value) - (hero.state.valueFloor as bigint);
  const mine = (h: Hero) => snap.heroes.some((x) => x.serial === h.serial);
  const auto = autoConcede(sidOf(ready));
  const sig = beacon && "sig" in beacon ? beacon.sig : undefined;
  const outcome = sig && decided(game.world, ready, sig);
  return (
    <Panel title={`In a duel: ${n} against ${k}`}>
      <Matchup pair={ready} waiting={state.kind === "waiting" ? { left: state.at - now, total: state.at - Number(hero.state.sessionStart) } : undefined} />
      {state.kind === "waiting" && <Status tone="wait">Waiting for drand round {state.round}, due in {state.at - now} s.</Status>}
      <div className="kv">
        <div><span>Version</span><b className="mono">{entry.id} · {duelCap(entry)} rounds</b></div>
        <div><span>Stake</span><b className="mono">{stake > 0n ? `${sats(stake)} each` : "Nothing staked"}</b></div>
        <div><span>Ends by</span><b className="mono">{when(hero.state.sessionExpiry as bigint)}</b></div>
        <div><span>Auto-concede</span><b>{auto ? "On" : "Off"}</b></div>
        <Items pair={ready} />
      </div>
      {state.kind === "deadline" && <Status tone="info">The duel reached its deadline without a result. Both heroes are being freed, and nothing changes hands.</Status>}
      {state.kind === "forfeit" && (
        <Status tone="info">{serialLabel(ready[1 - c]!.serial)} rates {state.rating}, outside the rating range {rangeText(state)}, so it forfeits.</Status>
      )}
      {(state.kind === "drawn" || state.kind === "running") && (beacon && "error" in beacon ? <Status tone="bad">{beacon.error}.</Status> : !outcome ? (
        <Status tone="wait">Drand round {round} is drawn. Reading it…</Status>
      ) : (
        <>
          <Status tone="info">Drand round {round} decides it: {serialLabel(ready[1 - outcome.loser]!.serial)} wins. <a href={replayOf(game.world, ready, sig!)}>Watch the fight</a></Status>
          {state.kind === "drawn" && (mine(ready[outcome.loser]) && auto
            ? <Status tone="wait">Conceding for {serialLabel(ready[outcome.loser].serial)}, as you agreed on the sheet.</Status>
            : mine(ready[1 - outcome.loser]!) && !mine(ready[outcome.loser])
              ? <Status tone="wait">{k} may concede first. If it does not, the fight runs on the ledger.</Status>
              : <Status tone="wait">The fight runs on the ledger: reveal, then run.</Status>)}
        </>
      ))}
      {state.kind === "running" && (
        <ol className="duel-steps" aria-label="Steps on the ledger">
          <li className="done">Reveal</li>
          {Array.from({ length: state.stage - 1 }, (_, s) => <li key={s} className="done">Run step {s + 1}</li>)}
          <li className="next">Run step {state.stage}</li>
        </ol>
      )}
    </Panel>
  );
}

async function afterOf(world: World, hero: Hero): Promise<After> {
  const pair = await pairBefore(world, hero);
  if (!pair) return (await freedNow(world, hero)) ? { kind: "freed" } : { kind: "none" };
  const round = duelRound(pair[0].state.sessionStart as bigint);
  const sig = settledOf(world, pair, hero).how === "forfeited" ? undefined : await signatureOf(round).catch(() => undefined);
  return { kind: "settled", settled: settledOf(world, pair, hero, sig), round, sig };
}

/** When `hero`'s open challenge of `kind` expires, the board's error when it could not be read, or undefined when it has none. */
export async function listedUntil(world: World, hero: Hero, kind: "duel" | "deathMatch" = "duel"): Promise<bigint | { error: string } | undefined> {
  if (!(await worldServer())) return undefined;
  const listed = await listOrders();
  if ("error" in listed) return listed;
  for (const text of listed.items) {
    try {
      const o = decodeOrder(text);
      if (o.serial === hero.serial && kindOf(world, o) === kind && "order" in challenge(world, o, hero, BigInt(nowSeconds()))) return o.expiry;
    } catch {}
  }
  return undefined;
}

async function proofOf(world: World, s: Settled, round: number): Promise<Check[]> {
  let sig: string;
  try {
    sig = (await fetchRound(round)).signature;
  } catch (e) {
    return [{ label: `Signature of round ${round} from drand`, value: plain("Could not fetch it", e), ok: false }];
  }
  const lost = decided(world, s.pair, hex.decode(sig))?.loser;
  if (lost === undefined) return [{ label: "Duel version", value: "This page does not know its rules", ok: false }];
  return [
    { label: `Signature of round ${round} from drand`, value: sig, ok: null },
    { label: "Checks against the drand public key", value: EVMNET.publicKey, ok: verifyBeacon(EVMNET.publicKey, BigInt(round), sig) },
    { label: "Seed from the signature and the session", value: hex.encode(duelSeed(hex.decode(sig), sidOf(s.pair))), ok: null },
    { label: "Loser of the fight from that seed, as on the ledger", value: serialLabel(s.pair[lost].serial), ok: s.loser === undefined ? null : s.loser === lost },
  ];
}

function Proof({ settled, round }: { settled: Settled; round: number }) {
  const { world } = useGame();
  const [checks, setChecks] = useState<Check[] | "running" | null>(null);
  const passed = Array.isArray(checks) && checks.every((c) => c.ok !== false) && checks.some((c) => c.ok === true);
  return (
    <>
      <div className="btn-row">
        <button type="button" className="btn" disabled={checks === "running"} onClick={() => { setChecks("running"); void proofOf(world, settled, round).then(setChecks); }}>
          {checks === "running" ? "Verifying…" : "Verify the fight"}
        </button>
      </div>
      {Array.isArray(checks) && (
        <>
          <ol className="checks">
            {checks.map((c) => (
              <li key={c.label}>
                <span className={`dot ${c.ok === false ? "bad" : c.ok ? "ok" : "info"}`} />
                <span>{c.label}{c.ok !== null && <b>{c.ok ? " yes" : " no"}</b>}</span>
                <code className="mono hexv">{c.value}</code>
              </li>
            ))}
          </ol>
          <p className={`status-line verdict ${passed ? "pass" : "fail"}`} role="status">
            <span className={`dot ${passed ? "ok" : "bad"}`} />
            {passed ? `Verified: drand round ${round} decides this duel as the ledger settled it.` : "Failed: this duel could not be matched to its round."}
          </p>
        </>
      )}
    </>
  );
}

function Result({ hero, settled: s, round, sig }: { hero: Hero; settled: Settled; round: number; sig: Uint8Array | undefined }) {
  const { world } = useGame();
  const entry = fightEntryOf(world, s.pair);
  const watch = sig && replayOf(world, s.pair, sig);
  const i = s.pair[0].serial === hero.serial ? 0 : 1;
  const won = s.loser === undefined ? undefined : s.loser !== i;
  const loser = s.loser === undefined ? undefined : serialLabel(s.pair[s.loser].serial);
  const how = s.how === "fought" ? `Revealed, then ${s.runs} run step${s.runs === 1 ? "" : "s"}.`
    : s.how === "forfeited" ? `${loser} forfeited: its rating is outside the rating range ${rangeText(rangeOf(termsOf(s.pair[challengerOf(s.pair)])))}.`
    : loser ? `${loser} conceded.` : "One side conceded.";
  return (
    <>
      {entry && <p className="muted">{entry.id} · {duelCap(entry)} rounds</p>}
      <p className={`duel-result${won === undefined ? "" : won ? " won" : " lost"}`}>
        {won === undefined ? "Ended" : won ? "Won" : "Lost"}{s.how === "fought" ? " the fight" : ""}.
      </p>
      <p>{how}</p>
      <p className="duel-sats mono">{s.stake === 0n ? "Nothing was staked." : won ? `+${sats(s.stake)} to your wallet` : `−${sats(s.stake)} from ${serialLabel(hero.serial)}'s purse`}</p>
      {watch && <p><a href={watch}>Watch the fight</a></p>}
      {s.how !== "forfeited" && <Proof settled={s} round={round} />}
    </>
  );
}

function AfterDuel({ hero }: { hero: Hero }) {
  const game = useGame();
  const [after, setAfter] = useState<After | { error: string } | null>(null);
  const [until, setUntil] = useState<bigint | { error: string } | undefined>(undefined);
  const at = `${hero.coin.txid}:${hero.coin.vout}`;
  useEffect(() => {
    let live = true;
    afterOf(game.world, hero).then((a) => live && setAfter(a), (e: unknown) => live && setAfter({ error: plain("Could not read this hero's last duel", e) }));
    void listedUntil(game.world, hero).then((u) => live && setUntil(u));
    return () => { live = false; };
  }, [game, at]);
  const listed = until !== undefined && (typeof until === "bigint"
    ? <Status tone="info">Listed: {serialLabel(hero.serial)}'s challenge is on the board until {when(until)}. <a href="#/arena">Open the arena</a></Status>
    : <Status tone="bad">{until.error}, so this page cannot say whether {serialLabel(hero.serial)} has a challenge on the board.</Status>);
  if (after && "error" in after) return <Panel title="Duels">{listed}<Status tone="bad">{after.error}.</Status></Panel>;
  if (after?.kind === "settled") {
    const other = after.settled.pair.find((h) => h.serial !== hero.serial)!;
    return <Panel title={`Last duel: ${serialLabel(hero.serial)} against ${serialLabel(other.serial)}`}>{listed}<Result hero={hero} settled={after.settled} round={after.round} sig={after.sig} /></Panel>;
  }
  if (after?.kind === "freed") {
    return <Panel title="Last duel">{listed}<Status tone="info">Freed at the deadline. The duel ended without a result, and nothing changed hands.</Status></Panel>;
  }
  return listed ? <Panel title="Duels">{listed}</Panel> : null;
}

/** The hero page's duel panel: starting, in a duel, or how the hero's last duel ended. */
export function DuelSession({ hero }: { hero: Hero }) {
  const game = useGame();
  const engagement = useSyncExternalStore(onEngagement, () => engagementOf(hero.serial));
  const session = sessionOf(game.world, hero);
  if (session) return session.module === "duel" ? <InDuel key={hex.encode(bytes(hero.state.sessionId))} hero={hero} entry={session.entry} /> : null;
  if (engagement) return <Starting hero={hero} engagement={engagement} />;
  return hero.state.mode === Mode.IDLE ? <AfterDuel hero={hero} /> : null;
}
