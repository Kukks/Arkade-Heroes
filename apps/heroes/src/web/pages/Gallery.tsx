import { useState } from "react";
import { sha256 } from "@noble/hashes/sha2.js";
import { COMMON, Locus, gen0Genome } from "../../engine/genome.ts";
import { Creature } from "../render/Creature.tsx";
import { HeroCard, LOCI_LABELS, TIERS } from "../ui/HeroCard.tsx";
import "./Gallery.css";

const gen0 = (i: number) => gen0Genome(sha256(Uint8Array.of(i)));
// b % 48 keeps the variant, and so the family, the same at every tier.
const atTier = (g: Uint8Array, t: number, locus?: number) =>
  g.map((b, i) => (i % 2 === 0 && (locus === undefined || i === 2 * locus) ? t * COMMON + (b % 48) : b));
const serial = (lane: bigint, n: number) => ((lane + 1n) << 32n) | BigInt(n);

const FIRST = Array.from({ length: 24 }, (_, i) => gen0(i));
const LADDER = [24, 25, 26].map((i) => TIERS.map((_, t) => atTier(gen0(i), t)));
// Orb eyes and spots: the forms whose tiers change the picture most.
const TRAIT_BASE = gen0(1);
const ONE_TRAIT = [Locus.BODY, Locus.PATTERN, Locus.EYES, Locus.CREST, Locus.AURA, Locus.PALETTE, Locus.TEMPER, Locus.ART_1]
  .map((locus) => ({ locus, row: TIERS.map((_, t) => atTier(TRAIT_BASE, t, locus)) }));
const HATCHED = atTier(gen0(30), 3);

export function Gallery() {
  const [replay, setReplay] = useState(0);
  const again = () => setReplay((n) => n + 1);
  return (
    <div className="hero-gallery">
      <header className="page-head">
        <h2>Hero gallery</h2>
        <span className="hud">renderer · tokens · card</span>
      </header>

      <section>
        <h3 className="hud gallery-title">First generation</h3>
        <div className="grid cols">
          {FIRST.map((g, i) => <HeroCard key={i} serial={serial(0n, i + 1)} generation={0} genome={g} />)}
        </div>
      </section>

      <section>
        <h3 className="hud gallery-title">Tier ladder</h3>
        {LADDER.map((row, j) => (
          <div key={j} className="grid cols ladder">
            {row.map((g, t) => <HeroCard key={t} serial={serial(3n, 100 * j + t)} generation={1} genome={g} />)}
          </div>
        ))}
      </section>

      <section>
        <h3 className="hud gallery-title">One trait at a time</h3>
        {ONE_TRAIT.map(({ locus, row }) => {
          const name = LOCI_LABELS[locus][0];
          return (
            <div key={locus} className="trait-row">
              <h4 className="hud">{name}</h4>
              <div className="trait-strip">
                {row.map((g, t) => (
                  <figure key={t}>
                    <Creature genome={g} label={`${name} at ${TIERS[t]}`} />
                    <figcaption className={`hud tag-${TIERS[t]?.toLowerCase()}`}>{TIERS[t]}</figcaption>
                  </figure>
                ))}
              </div>
            </div>
          );
        })}
      </section>

      <section id="card-states">
        <h3 className="hud gallery-title">Egg and reveal</h3>
        <div className="grid cols">
          <HeroCard serial={serial(0n, 812)} generation={1} genome={null} round={4821337} />
          <HeroCard key={replay} serial={serial(2n, 77)} generation={1} genome={HATCHED} reveal onOpen={again} />
        </div>
        <div className="btn-row">
          <button type="button" className="btn" onClick={again}>Replay reveal</button>
        </div>
      </section>
    </div>
  );
}
