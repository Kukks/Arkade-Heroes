import { useId, useState, type CSSProperties } from "react";
import { ARTS, block, type FighterBlock } from "../../engine/fight.ts";
import { ELEMENTS, GENOME_BYTES, LOCI, Locus, expressed, hidden, tierOf, variantOf } from "../../engine/genome.ts";
import { appearanceForAllele } from "../render/foundry/appearance.ts";
import { LOCI_LABELS, tierName } from "./HeroCard.tsx";
import "./HeroRecord.css";

const MAX_GENOME = new Uint8Array(GENOME_BYTES).fill(255);
export const COMBAT_STATS = [
  { key: "hp", name: "HP", loci: [Locus.VIGOR] },
  { key: "atk", name: "Attack", loci: [Locus.MIGHT] },
  { key: "mag", name: "Magic", loci: [Locus.WIT] },
  { key: "def", name: "Defence", loci: [Locus.VIGOR, Locus.WIT] },
  { key: "init", name: "Initiative", loci: [Locus.GRACE, Locus.TEMPER] },
  { key: "grace", name: "Grace", loci: [Locus.GRACE] },
  { key: "fortune", name: "Fortune", loci: [Locus.FORTUNE] },
] as const satisfies readonly { key: keyof FighterBlock; name: string; loci: readonly number[] }[];

const EFFECTS = [
  "Sets the hero's body and stance.",
  "Sets the back piece worn by the hero.",
  "Colors the back piece.",
  "Sets the headpiece worn by the hero.",
  "Colors the headpiece.",
  "Colors the hero's body.",
  "Sets physical attack.",
  "Sets hit points and contributes to defence.",
  "Affects dodge odds and initiative.",
  "Sets magic attack and contributes to defence.",
  "Affects critical hit odds.",
  "Sets elemental affinity and the strength of its advantage.",
  "Sets the sequence of combat arts and contributes to initiative.",
  "Sets the first inherited combat art and its power.",
  "Sets the second inherited combat art and its power.",
  "Sets breeding capacity and recovery time.",
];

const tier = (allele: number) => tierName(tierOf(allele));
const tierColor = (allele: number) => `var(--r-${tier(allele).toLowerCase()})`;
const heightAt = (locus: number) => 50 + 32 * Math.sin(locus * Math.PI / 5 + Math.PI / 4);

function alleleName(locus: number, allele: number) {
  const variant = variantOf(allele);
  if (locus === Locus.ELEMENT) return ELEMENTS[variant % ELEMENTS.length];
  if (locus === Locus.ART_1 || locus === Locus.ART_2) return ARTS[variant % ARTS.length]?.[0];
  return appearanceForAllele(locus, allele);
}

function Allele({ label, allele, locus }: { label: string; allele: number; locus: number }) {
  const name = alleleName(locus, allele);
  return (
    <div className="record-allele" style={{ "--allele": tierColor(allele) } as CSSProperties}>
      <dt className="record-symbol" data-role={label.toLowerCase()}>{label}</dt>
      <dd><b>{tier(allele)}</b> <span>Variant {variantOf(allele)}</span></dd>
      {name && <dd className="record-allele-name">{name}</dd>}
    </div>
  );
}

export function HeroRecord({ genome, fighter, level, rarity }: { genome: Uint8Array; fighter: FighterBlock; level: number; rarity: number }) {
  const [selected, setSelected] = useState<number>(Locus.MIGHT);
  const [scan, setScan] = useState(0);
  const group = useId();
  const pairs = LOCI_LABELS.slice(0, LOCI).map(([name], locus) => ({
    name, locus, active: expressed(genome, locus), carried: hidden(genome, locus),
  }));
  const pair = pairs[selected]!;
  const linked = COMBAT_STATS.filter(({ loci }) => loci.some((locus) => locus === selected));
  const max = block(MAX_GENOME, level);

  return (
    <div className="record-console">
      <section className="record-genome" aria-labelledby={`${group}-genome`}>
        <header className="record-head">
          <div>
            <h2 id={`${group}-genome`}>Genome</h2>
            <p>Sixteen loci <span>Rarity {rarity}</span></p>
          </div>
          <button type="button" className="btn ghost" onClick={() => setScan((n) => n + 1)}>Scan genome</button>
        </header>

        <div className="record-helix" aria-hidden="true" key={scan}>
          <div className="record-strands">
            {pairs.map(({ locus, active, carried }) => {
              const from = heightAt(locus);
              const to = heightAt(locus + 1);
              return (
                <span key={locus} className="record-rung" data-selected={selected === locus} style={{
                  "--from": `${from}%`, "--to": `${to}%`, "--top": `${Math.min(from, 100 - from)}%`,
                  "--length": `${Math.abs(from * 2 - 100)}%`,
                  "--expressed": tierColor(active), "--carried": tierColor(carried), "--locus": locus,
                } as CSSProperties}>
                  {locus < LOCI - 1 && <i className="record-rail" />}
                  <i className="record-bridge" />
                  <i className="record-node expressed" />
                  <i className="record-node carried" />
                </span>
              );
            })}
          </div>
          <span className="record-beam" />
        </div>

        <ul className="record-key" aria-label="Genome symbols">
          <li className="record-symbol" data-role="expressed"><b>Expressed</b> <span>Used by this hero</span></li>
          <li className="record-symbol" data-role="carried"><b>Carried</b> <span>Can pass to offspring</span></li>
        </ul>

        <fieldset className="record-pairs">
          <legend className="sr-only">Gene pairs</legend>
          {pairs.map(({ name, locus }) => (
            <label key={locus}>
              <input className="sr-only" type="radio" name={group} checked={selected === locus} onChange={() => setSelected(locus)} />
              <span className="record-select">{name}</span>
            </label>
          ))}
        </fieldset>

        <div className="record-inspect" aria-live="polite">
          <div key={selected} className="record-gene-readout">
            <h3>{pair.name}</h3>
            <p>{EFFECTS[selected]}</p>
            {linked.length > 0 && <ul className="record-linked">
              {linked.map(({ key, name }) => <li key={key}>{name} <b>{fighter[key]}</b></li>)}
            </ul>}
            <dl className="record-alleles">
              <Allele label="Expressed" allele={pair.active} locus={selected} />
              <Allele label="Carried" allele={pair.carried} locus={selected} />
            </dl>
          </div>
        </div>
      </section>

      <section className="record-combat" aria-labelledby={`${group}-combat`}>
        <header className="record-head">
          <div>
            <h2 id={`${group}-combat`}>Combat stats</h2>
            <p>Base stats at level {level}</p>
          </div>
        </header>
        <ul className="record-bars" key={scan}>
          {COMBAT_STATS.map((stat, index) => (
            <li key={stat.key} data-linked={linked.includes(stat)}>
              <div><span>{stat.name}</span><b>{fighter[stat.key]}</b></div>
              <span className="record-meter" role="meter" aria-label={stat.name}
                aria-valuemin={0} aria-valuemax={max[stat.key]} aria-valuenow={fighter[stat.key]}
                style={{ "--fill": fighter[stat.key] / max[stat.key], "--stat": index } as CSSProperties}><i /></span>
            </li>
          ))}
        </ul>
        <p className="record-scale">Each bar uses the base maximum for level {level}.</p>
        <div className="record-arts">
          <h3>Combat arts</h3>
          <ul>
            {fighter.arts.map(({ name }, index) => (
              <li key={index} data-linked={(index === 1 && selected === Locus.ART_1) || (index === 2 && selected === Locus.ART_2)}>{name}</li>
            ))}
          </ul>
        </div>
      </section>
    </div>
  );
}
