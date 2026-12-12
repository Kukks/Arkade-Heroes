import { useEffect, useId, useRef, useState } from "react";
import type { FightReview, Moment } from "../fight-review.ts";
import { PACE } from "../fight-replay.ts";
import { chime, Icon } from "./GameHud.tsx";
import { ShareButton } from "./ShareButton.tsx";
import "./MoveReview.css";

const SLOW = 1.65;

// Keep the full replay at its result. Only the stage and the review chart wind back.
export function useMomentPlayback(moment: Moment | undefined, knockout: boolean) {
  const [phase, setPhase] = useState<"ready" | "impact" | "fall" | null>(null);
  const kind = moment?.line?.kind;
  useEffect(() => {
    if (!phase || !kind) return;
    const timer = setTimeout(() => {
      if (phase === "ready") {
        chime(kind === "crit" ? "crit" : kind === "dodge" ? "dodge" : "hit");
        setPhase("impact");
      } else setPhase(phase === "impact" && knockout ? "fall" : null);
    }, phase === "ready" ? 550 : phase === "fall" ? 1000 : PACE[kind] * SLOW);
    return () => clearTimeout(timer);
  }, [phase, kind, knockout]);
  return { phase, pace: SLOW, start: () => setPhase("ready"), stop: () => setPhase(null) };
}

function HealthTrace({ moves, at }: { moves: Moment[]; at: number }) {
  const x = (n: number) => 100 * n / (moves.length - 1);
  return <span className="health-trace" aria-hidden="true">
    <svg viewBox="0 0 100 100" preserveAspectRatio="none">
      {([0, 1] as const).map(side => <polyline key={side}
        points={moves.map((m, n) => `${x(n)},${100 - m.share[side]}`).join(" ")}
        fill="none" vectorEffect="non-scaling-stroke" />)}
    </svg>
    <span className="trace-cursor" style={{ left: `${x(at)}%` }} />
    {moves[at]!.share.map((share, s) =>
      <i key={s} style={{ left: `${x(at)}%`, bottom: `${share}%` }} />)}
  </span>;
}

export function MoveReview({ review, at, select, href, clip }: {
  review: FightReview; at: number | null; select: (at: number | null) => void;
  href: string | undefined; clip: ReturnType<typeof useMomentPlayback>;
}) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const slider = useRef<HTMLInputElement>(null);
  const open = at !== null;
  useEffect(() => {
    if (!open) return;
    slider.current?.focus({ preventScroll: true });
    const shell = trigger.current?.closest(".replay-shell");
    if (!shell) return;
    // On a direct link the heading can still move as the page arrives and the display font loads.
    const arrival = shell.closest(".page-arrival")?.getAnimations() ?? [];
    void Promise.allSettled([document.fonts.ready, ...arrival.map(a => a.finished)]).then(() => {
      if (slider.current !== document.activeElement) return;
      const bounds = shell.getBoundingClientRect();
      if (bounds.bottom > innerHeight || bounds.top < 0) shell.scrollIntoView({ block: "start" });
    });
  }, [open]);
  const { moves, index, label } = review;
  const current = at ?? index, m = moves[current]!, total = moves.length - 1;
  const title = current === 0 ? "Start" : `Move ${current} of ${total}`;
  const cursor = clip.phase === "ready" ? current - 1 : current;
  const snapshot = moves[cursor]!;
  const leader = snapshot.edge > 0 ? "A" : "B";
  const lead = clip.phase === "ready" ? `Before move ${current}`
    : snapshot.edge === 0 ? (current === total ? "A wins the tie" : "Equal HP %")
    : snapshot.hp.includes(0) ? `${leader} wins by KO` : `${leader} leads on HP %`;
  const digits = snapshot.edge && snapshot.share[0].toFixed(1) === snapshot.share[1].toFixed(1) ? 2 : 1;
  const values = snapshot.share.map(n => `${n.toFixed(digits)}%`);
  const close = () => {
    select(null);
    trigger.current?.focus({ preventScroll: true });
  };
  const play = () => {
    const stage = trigger.current?.closest(".replay-shell")?.querySelector(".fight-stage");
    if (stage && stage.getBoundingClientRect().top < 48) stage.scrollIntoView({ block: "start" });
    clip.start();
  };
  return <div className="move-review" onKeyDown={event => {
    if (event.key === "Escape" && at !== null) {
      event.preventDefault();
      close();
    }
  }}>
    <button className="move-toggle" type="button" ref={trigger} aria-expanded={at !== null}
      aria-controls={id} aria-label={at === null ? "Review moves" : "Back to result"}
      aria-description={at === null ? `Round ${m.round}, ${label}` : title}
      onClick={() => { chime("pick"); if (at === null) select(index); else close(); }}>
      {at === null ? <>
        <HealthTrace moves={moves} at={index} />
        <b>R{m.round} · {label}</b>
        <strong>Review moves <Icon name="arrow" /></strong>
      </> : <>
        <b>{title}{current === index && ` · ${label}`}</b>
        <strong>Back to result</strong>
      </>}
    </button>
    <div id={id} hidden={at === null}>
      {at !== null && <div className="move-inspector">
        <div className="move-shares" aria-hidden="true">
          <strong>A {values[0]}</strong>
          <span>{lead}</span>
          <strong>B {values[1]}</strong>
        </div>
        <div className="move-scrub">
          <button type="button" className="btn fight-control" aria-label="Previous move" data-glyph="‹"
            aria-disabled={at === 0} onClick={() => at > 0 && select(at - 1)} />
          <label>
            <HealthTrace moves={moves} at={cursor} />
            <input ref={slider} type="range" min={0} max={total} value={at} aria-label="Fight move"
              aria-valuetext={`${title}, A ${values[0]}, B ${values[1]} HP left, ${lead}`}
              onChange={event => select(event.currentTarget.valueAsNumber)} />
          </label>
          <button type="button" className="btn fight-control" aria-label="Next move" data-glyph="›"
            aria-disabled={at === total} onClick={() => at < total && select(at + 1)} />
        </div>
        <p className="move-story" role="status" aria-atomic="true">
          <span className="sr-only">{title}. {lead}. </span>
          {m.line?.text ?? "Both fighters are ready."}
        </p>
        {at > 0 && <div className="moment-actions">
          <button type="button" className="btn primary sm" data-playing={!!clip.phase}
            onClick={clip.phase ? clip.stop : play}>
            <span aria-hidden="true" />{clip.phase ? "Stop moment" : "Play moment"}
          </button>
          {href && <ShareButton href={href} title={`Arkade Heroes · Round ${m.round} · Move ${at}`}
            text={m.line!.text} label="Share moment" copied="Moment copied." />}
        </div>}
      </div>}
    </div>
  </div>;
}
