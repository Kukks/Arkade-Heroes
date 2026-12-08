import { useEffect, useState, type CSSProperties } from "react";
import { ELEMENTS, expressed, tierOf } from "../../engine/genome.ts";
import { rarity, traits } from "../../engine/traits.ts";
import type { Next } from "../modules.ts";
import { Creature } from "../render/Creature.tsx";
import { EggSprite } from "./Incubation.tsx";
import "./HeroCard.css";

export const TIERS = ["Common", "Uncommon", "Rare", "Epic", "Legendary"] as const;
export const LOCI_LABELS = [
  ["Frame", "FRM"], ["Mantle", "MNT"], ["Mantle paint", "MPT"], ["Crest", "CRE"], ["Crest finish", "CFN"], ["Body paint", "BPT"],
  ["Might", "MIG"], ["Vigor", "VIG"], ["Grace", "GRA"], ["Wit", "WIT"], ["Fortune", "FOR"], ["Element", "ELE"],
  ["Temper", "TEM"], ["Art I", "AR1"], ["Art II", "AR2"], ["Vitality", "VIT"],
] as const;

export function tierName(t: number): (typeof TIERS)[number] {
  const name = TIERS[t];
  if (name === undefined) throw new RangeError(`no tier ${t}`);
  return name;
}

export function serialLabel(serial: bigint): string {
  const n = serial & 0xffffffffn, lane = (serial >> 32n) - 1n;
  return lane === 0n ? `#${n}` : `#${lane}·${n}`;
}

const SEAL_HOLD = 1000, SEAL_CRACK = 480;

interface HeroCardProps {
  serial: bigint;
  generation: number;
  /** null while the hero is an egg */
  genome: Uint8Array | null;
  /** the beacon round an egg waits for */
  round?: number;
  /** play the hatch reveal once on mount */
  reveal?: boolean;
  onOpen?: () => void;
  problem?: string | undefined;
  /** the one next thing the roster says about this hero */
  next?: Next | undefined;
  compact?: boolean;
}

export const Problem = ({ text }: { text: string }) =>
  <p className="status-line" role="status"><span className="dot bad" />{text}. Trying again.</p>;

export function HeroCard({ serial, generation, genome, round, reveal = false, onOpen, problem, next, compact = false }: HeroCardProps) {
  const [stage, setStage] = useState<"sealed" | "opening" | "open">(reveal ? "sealed" : "open");
  const hatched = genome !== null;
  useEffect(() => {
    if (!reveal || !hatched) return;
    setStage("sealed");
    const open = setTimeout(() => setStage("opening"), SEAL_HOLD);
    const done = setTimeout(() => setStage("open"), SEAL_HOLD + SEAL_CRACK);
    return () => { clearTimeout(open); clearTimeout(done); };
  }, [reveal, hatched]);

  const r = genome && rarity(genome);
  const key = r ? tierName(r.tier).toLowerCase() : null;
  const style = (key ? { "--tier": `var(--r-${key})`, "--flare": `var(--r-${key})` } : {}) as CSSProperties;
  const badges = genome ? LOCI_LABELS.flatMap(([name, code], i) => {
    const t = tierOf(expressed(genome, i));
    return t === 0 ? [] : [{ name, code, tier: tierName(t) }];
  }) : [];
  const sealed = (!genome && !compact) || stage !== "open";
  const cls = ["hero-card", genome && reveal && "reveal", genome && stage === "sealed" && "crawl-sealed"].filter(Boolean).join(" ");

  const inner = (
    <>
      {sealed && (
        <span className={genome && stage === "opening" ? "crawl-seal crawl-open" : "crawl-seal"}>
          <span className="crawl-shell up" />
          <span className="crawl-shell dn" />
          <b>HATCHING</b>
          <i>{round === undefined ? "genome settling" : `round ${round}`}</i>
        </span>
      )}
      <span className={`hero-tile tier-${r ? r.tier : 0}`}>
        {genome ? <Creature genome={genome} label={`Hero ${serialLabel(serial)}`} transparent={compact} /> : compact && <EggSprite phase="waiting" />}
        <span className="hero-foil" />
        {(!compact || genome) && <span className="hero-gen mono">GEN·{generation}</span>}
      </span>
      <span className="hero-body">
        <span className="hero-head">
          <span className="hero-num">{compact && !genome ? "Egg " : ""}{serialLabel(serial)}</span>
          {r && <span className={`tier tag-${key}`}>{tierName(r.tier)}</span>}
        </span>
        {!compact && <span className="rar-pips" title={r ? tierName(r.tier) : undefined}>
          {TIERS.map((_, i) => <span key={i} className={r && i <= r.tier ? "pip on" : "pip"} />)}
        </span>}
        {compact && genome && <span className="roster-element">{ELEMENTS[traits(genome).element]}</span>}
        {!compact && genome && r && (
          <span className="chips">
            <span className="chip">{ELEMENTS[traits(genome).element]}</span>
            <span className="chip">rarity <b>{r.score}</b></span>
          </span>
        )}
        {!compact && badges.length > 0 && (
          <span className="trait-badges">
            {badges.map(({ name, code, tier }) => (
              <span key={code} className={`tbadge tag-${tier.toLowerCase()}`} title={`${name} · ${tier}`}>{code}</span>
            ))}
          </span>
        )}
        {next && <span className="hero-next status-line" data-testid="next"><span className={`dot ${next.tone}`} />{next.text}</span>}
      </span>
    </>
  );

  const card = onOpen
    ? <button type="button" className={cls} style={style} onClick={onOpen}>{inner}</button>
    : <article className={cls} style={style}>{inner}</article>;
  return problem ? <>{card}<Problem text={problem} /></> : card;
}
