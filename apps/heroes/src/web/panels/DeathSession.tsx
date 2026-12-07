import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { hex } from "@scure/base";
import { EVMNET, fetchRound, verifyBeacon } from "@arkade/beacon";
import { Mode } from "@arkade/packet-state";
import { duelRound, duelSeed } from "../../engine/duel.ts";
import { block, equip, fight } from "../../engine/fight.ts";
import { tierOf, variantOf } from "../../engine/genome.ts";
import { challengerOf, type Pair } from "../../world/duel.ts";
import type { Fighter } from "../../world/graves.ts";
import type { Hero } from "../../world/ledger.ts";
import { withPartner } from "../../world/sessions.ts";
import type { Derived } from "../../world/world.ts";
import { REFUSED, decided, fightEntryOf, replayOf, when, type Engagement } from "../duels.ts";
import { fightPath } from "../fight-link.ts";
import { sessionOf } from "../modules.ts";
import { plain } from "../plain.ts";
import { go, sats, useGame, useNow, useSnapshot } from "../state.ts";
import { LOCI_LABELS, serialLabel, tierName } from "../ui/HeroCard.tsx";
import { deathLive, endedOf, engagementOf, forgetEngagement, onEngagement, rememberDeathMatch, type Ended, type Took } from "./death.ts";
import { Items, Matchup, Status, listedUntil, useBeacon } from "./DuelSession.tsx";
import "../pages/Arena.css";
import "../pages/ArenaDeath.css";

type Buried = Extract<Ended, { kind: "buried" }>;
interface Check { readonly label: string; readonly value: string; readonly ok: boolean | null }

const allele = (a: number) => `${tierName(tierOf(a))} · ${variantOf(a)}`;
const tookText = (took: readonly Took[]) => took.map((t) => `${LOCI_LABELS[t.locus]![0]} (${allele(t.before)} → ${allele(t.after)})`).join(", ");
const armed = (b: Buried) => ({ ...b.fight, a: { ...b.fight.a, item: b.items[0] }, b: { ...(b.fight.b as Fighter), item: b.items[1] } });

const Panel = ({ title, children }: { title: string; children: ReactNode }) =>
  <section className="card duel death" data-testid="death-match" aria-label={title}><h2>{title}</h2>{children}</section>;

function Starting({ hero, engagement }: { hero: Hero; engagement: Engagement }) {
  if (engagement.state === "engaging") return <Panel title="Death match"><Status tone="wait">Starting the death match…</Status></Panel>;
  return (
    <Panel title="Death match">
      <Status tone="bad">{engagement.state === "refused" ? REFUSED : `${engagement.text}.`}</Status>
      <div className="btn-row">
        <button type="button" className="btn" onClick={() => { forgetEngagement(hero.serial); go("/arena?mode=death"); }}>Back to the death-match tab</button>
      </div>
    </Panel>
  );
}

function InDeathMatch({ hero, entry }: { hero: Hero; entry: Derived }) {
  const game = useGame();
  const snap = useSnapshot(game);
  const now = useNow();
  const [pair, setPair] = useState<Pair | { error: string } | null>(null);
  const at = `${hero.coin.txid}:${hero.coin.vout}`;
  useEffect(() => {
    rememberDeathMatch(hero.serial);
    let live = true;
    withPartner(game.world, hero, (s) => snap.heroes.find((h) => h.serial === s)).then(
      (hs) => live && setPair(hs.length === 2 ? (hs as unknown as Pair) : { error: "Could not find the other hero in this death match" }),
      (e: unknown) => live && setPair({ error: plain("Could not read the other hero in this death match", e) }),
    );
    return () => { live = false; };
  }, [game, at]);
  const ready = pair && !("error" in pair) && pair.every((h) => h.roll) && fightEntryOf(game.world, pair) === entry ? pair : undefined;
  const state = ready && deathLive(game.world, ready, now);
  const round = ready && duelRound(ready[0].state.sessionStart as bigint);
  const beacon = useBeacon(state && (state.kind === "drawn" || state.kind === "running" || state.kind === "burying") ? round : undefined);

  if (!ready || !state) {
    return <Panel title="In a death match">{pair && "error" in pair ? <Status tone="bad">{pair.error}.</Status> : <Status tone="wait">Reading the death match…</Status>}</Panel>;
  }
  const c = challengerOf(ready);
  const n = serialLabel(hero.serial), k = serialLabel(ready.find((h) => h.serial !== hero.serial)!.serial);
  const stake = BigInt(hero.coin.value) - (hero.state.valueFloor as bigint);
  const sig = beacon && "sig" in beacon ? beacon.sig : undefined;
  const outcome = sig && decided(game.world, ready, sig);
  const runs = Number(ready[0].roll!.stage) - 1;
  return (
    <Panel title={`In a death match: ${n} against ${k}`}>
      <Matchup pair={ready} waiting={state.kind === "waiting" ? { left: state.at - now, total: state.at - Number(hero.state.sessionStart) } : undefined} />
      {state.kind === "waiting" && <Status tone="wait">Waiting for drand round {state.round}, due in {state.at - now} s.</Status>}
      <div className="kv">
        <div><span>Version</span><b className="mono">{entry.id}</b></div>
        <div><span>Stake</span><b className="mono">{stake > 0n ? `${sats(stake)} each` : "Nothing staked"}</b></div>
        <div><span>Ends by</span><b className="mono">{when(hero.state.sessionExpiry as bigint)}</b></div>
        <div><span>Can die</span><b className="dies">Yes, both heroes</b></div>
        <Items pair={ready} />
      </div>
      {state.kind === "deadline" && <Status tone="info">The death match reached its deadline without a result. Both heroes are being freed: nobody dies, and nothing changes hands.</Status>}
      {state.kind === "forfeit" && (
        <Status tone="info">{serialLabel(ready[1 - c]!.serial)} rates {state.rating}, outside the rating range {state.low}–{state.high}, so it forfeits its stake. Nobody dies.</Status>
      )}
      {(state.kind === "drawn" || state.kind === "running" || state.kind === "burying") && (beacon && "error" in beacon ? <Status tone="bad">{beacon.error}.</Status> : !outcome ? (
        <Status tone="wait">Drand round {round} is drawn. Reading it…</Status>
      ) : (
        <>
          <Status tone="info">
            Drand round {round} decides it: {serialLabel(ready[1 - outcome.loser]!.serial)} wins and {serialLabel(ready[outcome.loser].serial)} dies. <a href={replayOf(game.world, ready, sig!)}>Watch the fight</a>
          </Status>
          {state.kind === "drawn" && <Status tone="wait">The fight runs on the ledger: reveal, run, then the burial. Your page takes each step.</Status>}
        </>
      ))}
      {(state.kind === "running" || state.kind === "burying") && (
        <ol className="duel-steps" aria-label="Steps on the ledger">
          <li className="done">Reveal</li>
          {Array.from({ length: runs }, (_, s) => <li key={s} className="done">Run step {s + 1}</li>)}
          <li className="next">{state.kind === "running" ? `Run step ${state.stage}` : "Burial"}</li>
        </ol>
      )}
      {state.kind === "burying" && <Status tone="wait">Burying {serialLabel(ready[state.loser].serial)}: its HERO units burn, and its purse less the stake and its bag go to its owner's wallet.</Status>}
    </Panel>
  );
}

async function proofOf(b: Buried): Promise<Check[]> {
  let sig: string;
  try {
    sig = (await fetchRound(b.round)).signature;
  } catch (e) {
    return [{ label: `Signature of round ${b.round} from drand`, value: plain("Could not fetch it", e), ok: false }];
  }
  const seed = duelSeed(hex.decode(sig), b.sessionId);
  const [x, y] = [b.fight.a, b.fight.b as Fighter];
  const lost = fight(seed, equip(block(x.genome, x.level), b.items[0]), equip(block(y.genome, y.level), b.items[1]), b.fight.rounds).winner === 0 ? 1 : 0;
  return [
    { label: `Signature of round ${b.round} from drand`, value: sig, ok: null },
    { label: "Checks against the drand public key", value: EVMNET.publicKey, ok: verifyBeacon(EVMNET.publicKey, BigInt(b.round), sig) },
    { label: "Seed from the signature and the session, as in the records", value: hex.encode(seed), ok: hex.encode(seed) === hex.encode(b.fight.seed) },
    { label: "Loser of the fight from that seed, as buried on the ledger", value: serialLabel(b.dead), ok: lost === b.deadSide },
  ];
}

function Proof({ buried }: { buried: Buried }) {
  const [checks, setChecks] = useState<Check[] | "running" | null>(null);
  const passed = Array.isArray(checks) && checks.every((c) => c.ok !== false) && checks.some((c) => c.ok === true);
  return (
    <>
      <div className="btn-row">
        <button type="button" className="btn" disabled={checks === "running"} onClick={() => { setChecks("running"); void proofOf(buried).then(setChecks); }}>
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
            {passed ? `Verified: drand round ${buried.round} decides this death match as the ledger buried it.` : "Failed: this death match could not be matched to its round."}
          </p>
        </>
      )}
    </>
  );
}

function Won({ hero, buried }: { hero: Hero; buried: Buried }) {
  const n = serialLabel(hero.serial), m = serialLabel(buried.dead);
  return (
    <>
      <p className="duel-result won">Won the fight.</p>
      <p className="took">{m} is dead. {n} took {buried.took.length ? `${tookText(buried.took)}.` : "nothing."}</p>
      <p className="duel-sats mono">{buried.stake > 0n ? `+${sats(buried.stake)} to your wallet` : "Nothing was staked."}</p>
      <p><a href={`#${fightPath(armed(buried))}`}>Watch the fight</a></p>
      <Proof buried={buried} />
    </>
  );
}

function AfterDeath({ hero }: { hero: Hero }) {
  const game = useGame();
  const [ended, setEnded] = useState<Ended | { error: string } | null>(null);
  const [until, setUntil] = useState<bigint | { error: string } | undefined>(undefined);
  const at = `${hero.coin.txid}:${hero.coin.vout}`;
  useEffect(() => {
    let live = true;
    endedOf(game.world, hero).then((a) => live && setEnded(a), (e: unknown) => live && setEnded({ error: plain("Could not read this hero's last death match", e) }));
    void listedUntil(game.world, hero, "deathMatch").then((u) => live && setUntil(u));
    return () => { live = false; };
  }, [game, at]);
  const n = serialLabel(hero.serial);
  const listed = until !== undefined && (typeof until === "bigint"
    ? <Status tone="info">Listed: {n}'s death-match challenge is on the board until {when(until)}. <a href="#/arena?mode=death">Open the death-match tab</a></Status>
    : <Status tone="bad">{until.error}, so this page cannot say whether {n} has a death-match challenge on the board.</Status>);
  if (ended && "error" in ended) return <Panel title="Death matches">{listed}<Status tone="bad">{ended.error}.</Status></Panel>;
  if (ended?.kind === "buried") return <Panel title={`Last death match: ${n} against ${serialLabel(ended.dead)}`}>{listed}<Won hero={hero} buried={ended} /></Panel>;
  if (ended?.kind === "forfeited") {
    const k = serialLabel(ended.against);
    const moved = ended.stake === 0n ? "Nothing was staked." : ended.won ? `+${sats(ended.stake)} to your wallet` : `−${sats(ended.stake)} from ${n}'s purse`;
    return (
      <Panel title={`Last death match: ${n} against ${k}`}>
        {listed}
        <p className={`duel-result ${ended.won ? "won" : "lost"}`}>{ended.won ? "Won" : "Lost"} by forfeit.</p>
        <p>{ended.won ? k : n} rated outside the challenger's rating range, so it forfeited. Nobody died.</p>
        <p className="duel-sats mono">{moved}</p>
      </Panel>
    );
  }
  if (ended?.kind === "freed") {
    return <Panel title="Last death match">{listed}<Status tone="info">Freed at the deadline. The death match ended without a result: nobody died, and nothing changed hands.</Status></Panel>;
  }
  return listed ? <Panel title="Death matches">{listed}</Panel> : null;
}

/** The hero page's death-match panel: starting, in a death match, or how the hero's last one ended. */
export function DeathSession({ hero }: { hero: Hero }) {
  const game = useGame();
  const engagement = useSyncExternalStore(onEngagement, () => engagementOf(hero.serial));
  const session = sessionOf(game.world, hero);
  if (session) return session.module === "deathMatch" ? <InDeathMatch key={hex.encode(hero.state.sessionId as Uint8Array)} hero={hero} entry={session.entry} /> : null;
  if (engagement) return <Starting hero={hero} engagement={engagement} />;
  return hero.state.mode === Mode.IDLE ? <AfterDeath hero={hero} /> : null;
}
