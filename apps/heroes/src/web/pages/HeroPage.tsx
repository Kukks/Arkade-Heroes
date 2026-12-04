import { useState, type FormEvent } from "react";
import { hex } from "@scure/base";
import { EVMNET, fetchRound, verifyBeacon } from "@arkade/beacon";
import { ELEMENTS, LOCI, elementOf, expressed, gen0Genome, hatchSeed, hidden, tierOf, variantOf } from "../../engine/genome.ts";
import { rarity } from "../../engine/traits.ts";
import { decodeDestination, type Destination } from "../../world/card.ts";
import type { Hero } from "../../world/ledger.ts";
import { dueAt, isEgg, message, roundOf } from "../game.ts";
import { plain } from "../plain.ts";
import { Creature } from "../render/Creature.tsx";
import { go, short, useGame, useSnapshot } from "../state.ts";
import { HeroCard, LOCI_LABELS, Problem, serialLabel, tierName } from "../ui/HeroCard.tsx";
import { PracticeCard } from "../ui/PracticeCard.tsx";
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

function plainCodeError(e: unknown): string {
  return message(e).includes("payout card")
    ? "This code was not signed by the key it names. Ask the receiver to copy their hero code again."
    : "This is not a hero code. Check that you copied all of it.";
}

function Give({ hero }: { hero: Hero }) {
  const game = useGame();
  const [code, setCode] = useState("");
  const [to, setTo] = useState<Destination | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const check = (e: FormEvent) => {
    e.preventDefault();
    try {
      setTo(decodeDestination(game.world, code));
      setError(null);
    } catch (err) {
      setTo(null);
      setError(plainCodeError(err));
    }
  };
  const give = async () => {
    if (!to) return;
    setBusy(true);
    try {
      await game.give(hero, to);
      go("/");
    } catch (e) {
      setError(plain("The hero was not sent", e));
      setBusy(false);
    }
  };
  return (
    <section className="card" aria-labelledby="give-title">
      <h2 id="give-title">Give this hero away</h2>
      <form className="form" onSubmit={check}>
        <label className="field"><span>Receiver's hero code</span>
          <textarea className="wallet-input" rows={2} autoComplete="off" spellCheck={false} value={code}
            onChange={(e) => { setCode(e.target.value); setTo(null); setError(null); }} />
        </label>
        <div className="btn-row"><button type="submit" className="btn" disabled={!code.trim() || busy}>Check code</button></div>
      </form>
      {error && <p className="status-line" role="alert"><span className="dot bad" />{error}</p>}
      {to && (
        <div className="confirm">
          <p>This code is for key <b className="mono">{short(hex.encode(to.key))}</b>. Once sent, the hero is theirs. You cannot undo it.</p>
          <div className="btn-row">
            <button type="button" className="btn danger" disabled={busy} onClick={() => void give()}>{busy ? "Sending…" : `Give hero ${serialLabel(hero.serial)}`}</button>
          </div>
        </div>
      )}
    </section>
  );
}

export function HeroPage({ serial }: { serial: bigint }) {
  const game = useGame();
  const snap = useSnapshot(game);
  const hero = snap.heroes.find((h) => h.serial === serial);
  if (!hero) {
    return (
      <section className="card">
        <h1>Hero {serialLabel(serial)}</h1>
        <p className="muted">{snap.loaded ? "This hero is not in your roster." : "Reading the ledger…"}</p>
        <div className="btn-row"><button type="button" className="btn" onClick={() => go("/")}>Back to your roster</button></div>
      </section>
    );
  }
  if (isEgg(hero)) {
    return (
      <section className="card narrow">
        <h1>Egg {serialLabel(serial)}</h1>
        <HeroCard serial={serial} generation={0} genome={null} round={roundOf(hero)} />
        <EggClock hero={hero} />
      </section>
    );
  }
  const genome = hero.sheet.genome as Uint8Array;
  const generation = Number(hero.sheet.generation);
  const r = rarity(genome);
  const allele = (a: number) => `${tierName(tierOf(a))} · ${variantOf(a)}`;
  const problem = snap.problems.get(serial);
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
      <PracticeCard genome={genome} xp={hero.state.xp as bigint} />
      {generation === 0 && <Proof hero={hero} />}
      <Give hero={hero} />
    </>
  );
}
