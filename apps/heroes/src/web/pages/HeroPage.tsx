import { useEffect, useState, type CSSProperties } from "react";
import { hex } from "@scure/base";
import { EVMNET, fetchRound, verifyBeacon } from "@arkade/beacon";
import { Mode } from "@arkade/packet-state";
import { ELEMENTS, elementOf, gen0Genome, hatchSeed } from "../../engine/genome.ts";
import { block, levelOf } from "../../engine/fight.ts";
import { rarity } from "../../engine/traits.ts";
import { dueForRenewal } from "../../world/actions.ts";
import { heroBySerial } from "../../world/heroes.ts";
import { ENERGY_CAP, energyAt } from "../../world/kernel.ts";
import type { Hero } from "../../world/ledger.ts";
import { dueAt, isEgg, roundOf } from "../game.ts";
import type { HeroRenewal } from "../hero-renewal.ts";
import { nextAction, sessionOf } from "../modules.ts";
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
import { go, useGame, useNow, useSnapshot } from "../state.ts";
import { EggSprite, HatchPortrait } from "../ui/Incubation.tsx";
import { Problem, serialLabel, tierName } from "../ui/HeroCard.tsx";
import { HeroRecord } from "../ui/HeroRecord.tsx";
import { PracticeCard } from "../ui/PracticeCard.tsx";
import { Grave } from "./Grave.tsx";
import { EggClock } from "./Summon.tsx";
import "./HeroPage.css";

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
  checks.push({ label: "Checks against the drand public key", value: EVMNET.publicKey, ok: verifyBeacon(EVMNET.publicKey, BigInt(round), sig) });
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

const PANELS = [["field", "Field"], ["training", "Training"], ["kit", "Kit"], ["record", "Record"], ["manage", "Manage"]] as const;

export function HeroPage({ serial, panel }: { serial: bigint; panel: string | null }) {
  const game = useGame();
  const snap = useSnapshot(game);
  const now = useNow();
  const [sawEgg, setSawEgg] = useState(false);
  const hero = snap.heroes.find((h) => h.serial === serial);
  const found = hero !== undefined;
  const egg = found && isEgg(hero);
  const tab = panel === "close-listing" ? "manage" : PANELS.find(([id]) => id === panel)?.[0] ?? "field";

  useEffect(() => {
    if (egg) setSawEgg(true);
  }, [egg]);
  useEffect(() => {
    if (panel === "close-listing" && found && !egg) document.getElementById("revoke-title")?.scrollIntoView({ block: "center" });
  }, [panel, egg, found]);
  if (!hero) {
    if (snap.loaded) return <NotInRoster serial={serial} />;
    return <section className="card"><h1>Hero {serialLabel(serial)}</h1><p className="status-line"><span className="dot wait" />Reading the ledger…</p></section>;
  }
  if (egg) {
    const round = roundOf(hero);
    return (
      <div className="hero-page">
        <a className="hero-back" href="#/">‹ Roster</a>
        <section className="hero-stage egg-stage">
          <div className="hero-portrait"><EggSprite phase={dueAt(round) > now ? "waiting" : "hatching"} /></div>
          <div className="hero-readout">
            <h1>Egg {serialLabel(serial)}</h1>
            <EggClock hero={hero} />
            <p className="muted">Its genome is drawn from drand round <b>{round}</b>.</p>
          </div>
        </section>
      </div>
    );
  }
  const genome = hero.sheet.genome as Uint8Array;
  const generation = Number(hero.sheet.generation);
  const r = rarity(genome);
  const problem = snap.problems.get(serial);
  const session = sessionOf(game.world, hero);
  const renewal = game.heroRenewal(hero);
  const status = nextAction(game.world, hero, now);
  const xp = hero.state.xp as bigint;
  const level = levelOf(xp);
  const energy = Number(energyAt(hero.state, now));
  const fighter = block(genome, level);
  const { hp, atk, mag, def, init, grace, fortune, arts } = fighter;
  const stats = { HP: hp, Attack: atk, Magic: mag, Defence: def, Initiative: init, Grace: grace, Fortune: fortune };
  const href = (id: string) => `#/hero/${serial}${id === "field" ? "" : `?panel=${id}`}`;
  const renewalDue = dueForRenewal(game.world, hero.coin, now);
  return (
    <div className="hero-page" data-panel={tab}>
      <a className="hero-back" href="#/">‹ Roster</a>
      <section className="hero-stage" style={{ "--hero-color": `var(--r-${tierName(r.tier).toLowerCase()})` } as CSSProperties}>
        <div className="hero-portrait">
          <HatchPortrait genome={genome} label={`Hero ${serialLabel(serial)}`} reveal={sawEgg} />
        </div>
        <div className="hero-readout">
          <div className="hero-heading">
            <h1>Hero {serialLabel(serial)}</h1>
            <span className={`tier tag-${tierName(r.tier).toLowerCase()}`}>{tierName(r.tier)}</span>
          </div>
          <p className="hero-identity">{ELEMENTS[elementOf(genome)]} <span>Generation {generation}</span></p>
          <div className="hero-meters">
            <div><span>Level</span><b>{level}</b><small>{xp.toLocaleString("en-US")} XP</small></div>
            <div className="energy-gauge">
              <span>Energy</span><b>{energy} <small>/ {String(ENERGY_CAP)}</small></b>
              <progress max={Number(ENERGY_CAP)} value={energy} aria-label="Energy" />
            </div>
          </div>
          <p className="status-line"><span className={`dot ${status.tone}`} />{status.text}</p>
          {problem && <Problem text={problem} />}
        </div>
      </section>
      <nav className="hero-nav" aria-label="Hero sections">
        {PANELS.map(([id, label]) => <a key={id} href={href(id)} aria-current={tab === id ? "page" : undefined}>{label}</a>)}
      </nav>
      {tab === "field" && <div className="hero-section">
        {session && !session.module && <p className="status-line" role="status">In a session. This page does not know its rules.</p>}
        {!session && <div className="hero-field">
          {renewalDue && <a className="btn primary" href={href("manage")}>Check renewal</a>}
          <a className={`btn ${renewalDue ? "ghost" : "primary"}`} href={`#/hunt?hero=${serial}`}>Choose a hunt</a>
          <a className="btn ghost" href="#/arena">Arena</a>
          <a className="btn ghost" href={href("practice")}>Practice fight</a>
        </div>}
        {panel === "practice" && <PracticeCard genome={genome} xp={xp} />}
        {(!session || session.module === "hunt") && <HuntSession hero={hero} />}
        {(!session || session.module === "duel") && <DuelSession hero={hero} />}
        {(!session || session.module === "deathMatch") && <DeathSession hero={hero} />}
      </div>}
      {tab === "training" && <div className="hero-section">
        <section className="hero-stats" aria-label="Base combat stats">
          {Object.entries(stats).map(([name, value]) => <div key={name}><span>{name}</span><b>{value}</b></div>)}
        </section>
        <p className="hero-arts"><b>Combat arts</b> {arts.map(({ name }) => name).join(" / ")}</p>
        <Train hero={hero} />
      </div>}
      {tab === "kit" && <div className="hero-section">
        <Purse hero={hero} />
        <Bag hero={hero} />
      </div>}
      {tab === "record" && <div className="hero-section hero-record">
        <HeroRecord genome={genome} fighter={fighter} level={level} rarity={r.score} />
        <History hero={hero} />
        {generation === 0 && <details className="page-disclosure"><summary>Birth proof</summary><Proof hero={hero} /></details>}
      </div>}
      {tab === "manage" && <div className="hero-section">
        {(renewal || hero.coin.expiresAt !== undefined) && <section className="card">
          <h2>Renewal</h2>
          {hero.coin.expiresAt !== undefined && <p>Renew by <b data-testid="renew-by">{new Date(hero.coin.expiresAt * 1000).toLocaleString("en-GB")}</b></p>}
          {renewal && <HeroRenewalLine renewal={renewal} onEnable={hero.state.mode === Mode.IDLE ? () => { void game.enableHeroRenewal(serial); } : undefined} />}
        </section>}
        <Give hero={hero} />
        <Revoke hero={hero} />
        <Retire hero={hero} />
      </div>}
    </div>
  );
}
