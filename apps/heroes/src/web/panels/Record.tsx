import { useState } from "react";
import { hex } from "@scure/base";
import { EVMNET, fetchRound, verifyBeacon } from "@arkade/beacon";
import { gen0Genome, hatchSeed } from "../../engine/genome.ts";
import { block, levelOf } from "../../engine/fight.ts";
import { rarity } from "../../engine/traits.ts";
import type { Hero } from "../../world/ledger.ts";
import type { World } from "../../world/world.ts";
import { dueAt, roundOf } from "../game.ts";
import { plain } from "../plain.ts";
import { HeroRecord } from "../ui/HeroRecord.tsx";
import { MasteryView, useMastery } from "../ui/Mastery.tsx";
import { History } from "./History.tsx";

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

export function RecordPanel({ hero, world, owned = false }: { hero: Hero; world: World; owned?: boolean }) {
  const genome = hero.sheet.genome as Uint8Array;
  const level = levelOf(hero.state.xp as bigint);
  const read = useMastery(world, hero.serial, hero);
  return (
    <>
      <MasteryView world={world} serial={hero.serial} hero={hero} read={read} owned={owned} />
      <p className="hero-family-link btn-row">
        <a className="btn ghost" href={`#/family/${hero.serial}`}>View family tree</a>
        <a className="btn ghost" href={`#/compare/${hero.serial}`}>Compare heroes</a>
      </p>
      <HeroRecord genome={genome} fighter={block(genome, level)} level={level} rarity={rarity(genome).score} />
      <History read={read} />
      {hero.sheet.generation === 0n && <details className="page-disclosure"><summary>Birth proof</summary><Proof hero={hero} /></details>}
    </>
  );
}
