import { useEffect, useState } from "react";
import { hex } from "@scure/base";
import { BEACON, fetchRound, verifyBeacon } from "../../beacon.ts";
import { Mode } from "@arkade/packet-state";
import { ELEMENTS, LOCI, elementOf, expressed, gen0Genome, hatchSeed, hidden, tierOf, variantOf } from "../../engine/genome.ts";
import { rarity } from "../../engine/traits.ts";
import { heroBySerial } from "../../world/heroes.ts";
import type { Hero } from "../../world/ledger.ts";
import { dueAt, isEgg, roundOf } from "../game.ts";
import type { HeroRenewal } from "../hero-renewal.ts";
import { sessionOf } from "../modules.ts";
import { Bag } from "../panels/Bag.tsx";
import { DeathSession } from "../panels/DeathSession.tsx";
import { DuelSession } from "../panels/DuelSession.tsx";
import { Give } from "../panels/Give.tsx";
import { History } from "../panels/History.tsx";
import { HuntSession } from "../panels/HuntSession.tsx";
import { Purse } from "../panels/Purse.tsx";
import { Retire } from "../panels/Retire.tsx";
import { Revoke } from "../panels/Revoke.tsx";
import { Train } from "../panels/Train.tsx";
import { plain } from "../plain.ts";
import { Creature } from "../render/Creature.tsx";
import { go, useGame, useSnapshot } from "../state.ts";
import { HeroCard, LOCI_LABELS, Problem, serialLabel, tierName } from "../ui/HeroCard.tsx";
import { PracticeCard } from "../ui/PracticeCard.tsx";
import { Grave } from "./Grave.tsx";
import { EggClock } from "./Summon.tsx";

interface Check { readonly label: string; readonly value: string; readonly ok: boolean | null }

async function prove(hero: Hero): Promise<Check[]> {
  const round = roundOf(hero);
  const checks: Check[] = [];
  let sig: string;
  try {
    sig = (await fetchRound(round)).signature;
  } catch (e) {
    return [{ label: `Signature of round ${round} from drand`, value: plain("Could not fetch it", e), ok: false }];
  }
  checks.push({ label: `Signature of round ${round} from drand`, value: sig, ok: null });
  checks.push({ label: "Checks against the drand public key", value: BEACON.publicKey, ok: verifyBeacon(BEACON.publicKey, BigInt(round), sig) });
  const seed = hatchSeed(hex.decode(sig), hero.serial);
  checks.push({ label: "Seed from the signature and the serial", value: hex.encode(seed), ok: null });
  const derived = hex.encode(gen0Genome(seed));
  const onLedger = hex.encode(hero.sheet.genome as Uint8Array);
  checks.push({ label: "Genome from the seed", value: derived, ok: null });
  checks.push({ label: "Equals the genome on the ledger", value: onLedger, ok: derived === onLedger });
  return checks;
}

function Proof({ hero }: { hero: Hero }) {
  const [checks, setChecks] = useState<Check[] | "running" | null>(null);
  const round = roundOf(hero);
  const passed = Array.isArray(checks) && checks.every((c) => c.ok !== false) && checks.some((c) => c.ok === true);
  return (
    <section className="card proof" aria-labelledby="proof-title">
      <h2 id="proof-title">Proof of the roll</h2>
      <div className="kv">
        <div><span>Birth round</span><b className="mono">{round}</b></div>
        <div><span>Due at</span><b className="mono">{new Date(dueAt(round) * 1000).toLocaleString("en-GB")}</b></div>
      </div>
      <p className="muted">Your browser fetches the round from drand, checks its signature, and derives the genome again.</p>
      <div className="btn-row">
        <button type="button" className="btn primary" disabled={checks === "running"} onClick={() => { setChecks("running"); void prove(hero).then(setChecks); }}>
          {checks === "running" ? "Verifying…" : "Verify"}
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
          <p className={`status-line verdict ${passed ? "pass" : "fail"}`} role="status" data-testid="verdict">
            <span className={`dot ${passed ? "ok" : "bad"}`} />
            {passed ? `Verified: this genome comes from drand round ${round}.` : "Failed: this genome could not be matched to its round."}
          </p>
        </>
      )}
    </section>
  );
}

/** A serial not in the roster, read from the ledger: another wallet's hero, or a headstone when no live coin holds it. */
function NotInRoster({ serial }: { serial: bigint }) {
  const game = useGame();
  const [read, setRead] = useState<{ hero: Hero | undefined } | { error: string } | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    setRead(null);
    heroBySerial(game.world, serial).then(
      (hero) => live && setRead({ hero }),
      (e: unknown) => live && setRead({ error: plain("Could not read this hero", e) }),
    );
    return () => { live = false; };
  }, [game, serial, attempt]);
  if (read && "hero" in read && !read.hero) return <Grave serial={serial} />;
  // A hero just given to this wallet is read here before the roster lists it.
  const reading = !read || ("hero" in read && hex.encode(read.hero!.sheet.ownerKey as Uint8Array) === hex.encode(game.player.key));
  return (
    <section className="card">
      <h1>Hero {serialLabel(serial)}</h1>
      {reading ? <p className="status-line"><span className="dot wait" />Reading the ledger…</p>
        : "error" in read ? <p className="status-line" role="alert"><span className="dot bad" />{read.error}.</p>
        : <p className="muted">This hero is not in your roster.</p>}
      <div className="btn-row">
        {read && "error" in read && <button type="button" className="btn" onClick={() => setAttempt((n) => n + 1)}>Try again</button>}
        <button type="button" className="btn" onClick={() => go("/")}>Back to your roster</button>
      </div>
    </section>
  );
}

export function HeroRenewalLine({ renewal, onEnable }: { renewal: HeroRenewal; onEnable?: (() => void) | undefined }) {
  let text: string;
  let tone: string;
  switch (renewal.state) {
    case "on":
      text = `on, by ${renewal.host}. ${renewal.renewed ? "Consent renewed. " : ""}Consent lasts until ${new Date(renewal.expiresAt * 1000).toLocaleString("en-GB")}.`;
      tone = "ok";
      break;
    case "off":
      text = "off. Give the executor permission to renew this hero in place.";
      tone = "info";
      break;
    case "unavailable":
      text = `unavailable. ${renewal.reason}.`;
      tone = "bad";
      break;
    case "pending":
      text = "waiting for consent registration.";
      tone = "wait";
      break;
  }
  return (
    <>
      <p className="status-line" role="status" data-testid="hero-renewal">
        <span className={`dot ${tone}`} />Renewal while you are away: {text}
      </p>
      {onEnable && (renewal.state === "off" || (renewal.state === "unavailable" && renewal.retry)) && (
        <div className="btn-row"><button type="button" className="btn" onClick={onEnable}>
          {renewal.state === "off" ? "Turn on renewal while away" : "Try renewal again"}
        </button></div>
      )}
    </>
  );
}

export function HeroPage({ serial, closeListing }: { serial: bigint; closeListing?: boolean }) {
  const game = useGame();
  const snap = useSnapshot(game);
  const hero = snap.heroes.find((h) => h.serial === serial);
  const ready = hero !== undefined && !isEgg(hero);
  useEffect(() => {
    if (closeListing && ready) document.getElementById("revoke-title")?.scrollIntoView();
  }, [closeListing, ready, serial]);
  if (!hero) {
    if (snap.loaded) return <NotInRoster serial={serial} />;
    return <section className="card"><h1>Hero {serialLabel(serial)}</h1><p className="status-line"><span className="dot wait" />Reading the ledger…</p></section>;
  }
  if (isEgg(hero)) {
    return (
      <>
        <section className="card narrow">
          <h1>Egg {serialLabel(serial)}</h1>
          <HeroCard serial={serial} generation={0} genome={null} round={roundOf(hero)} />
          <EggClock hero={hero} />
        </section>
        <Retire hero={hero} egg />
      </>
    );
  }
  const genome = hero.sheet.genome as Uint8Array;
  const generation = Number(hero.sheet.generation);
  const r = rarity(genome);
  const allele = (a: number) => `${tierName(tierOf(a))} · ${variantOf(a)}`;
  const problem = snap.problems.get(serial);
  const session = sessionOf(game.world, hero);
  const renewal = game.heroRenewal(hero);
  return (
    <>
      <p><a href="#/">← Roster</a></p>
      <div className="hero-detail">
        <section className="card portrait">
          <Creature genome={genome} label={`Hero ${serialLabel(serial)}`} />
        </section>
        <section className="card">
          <h1>Hero {serialLabel(serial)}</h1>
          <div className="kv">
            <div><span>Generation</span><b className="mono">{generation}</b></div>
            <div><span>Tier</span><b className={`tag-${tierName(r.tier).toLowerCase()}`}>{tierName(r.tier)}</b></div>
            <div><span>Element</span><b>{ELEMENTS[elementOf(genome)]}</b></div>
            <div><span>Rarity score</span><b className="mono">{r.score}</b></div>
            {hero.coin.expiresAt !== undefined && (
              <div><span>Renew by</span><b className="mono" data-testid="renew-by">{new Date(hero.coin.expiresAt * 1000).toLocaleString("en-GB")}</b></div>
            )}
          </div>
          {renewal && <HeroRenewalLine renewal={renewal} onEnable={hero.state.mode === Mode.IDLE ? () => { void game.enableHeroRenewal(serial); } : undefined} />}
          {problem && <Problem text={problem} />}
        </section>
      </div>
      <section className="card">
        <h2>Sixteen loci</h2>
        <div className="table-wrap">
          <table className="loci">
            <thead><tr><th scope="col">Locus</th><th scope="col">Expressed</th><th scope="col">Carried</th></tr></thead>
            <tbody>
              {Array.from({ length: LOCI }, (_, i) => (
                <tr key={i}><th scope="row">{LOCI_LABELS[i]![0]}</th><td className="mono">{allele(expressed(genome, i))}</td><td className="mono muted">{allele(hidden(genome, i))}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      {session && !session.module && <p className="status-line" role="status">In a session. This page does not know its rules.</p>}
      {(!session || session.module === "hunt") && <HuntSession hero={hero} />}
      {(!session || session.module === "duel") && <DuelSession hero={hero} />}
      {(!session || session.module === "deathMatch") && <DeathSession hero={hero} />}
      <Purse hero={hero} />
      <Train hero={hero} />
      <History hero={hero} />
      <Bag hero={hero} />
      <Revoke hero={hero} />
      <Retire hero={hero} />
      <Give hero={hero} />
      <PracticeCard genome={genome} xp={hero.state.xp as bigint} />
      {generation === 0 && <Proof hero={hero} />}
    </>
  );
}
