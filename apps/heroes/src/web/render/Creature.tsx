import { useEffect, useRef } from "react";
import { traits } from "../../engine/traits.ts";
import { lookForGenome, pieceTier, type HeroLook } from "./foundry/appearance.ts";
import { HERO_H, HERO_W, loadHeroAtlases, paintHero } from "./foundry/paintHero.ts";
import { H, W, paint } from "./paint.ts";

interface CreatureProps {
  genome: Uint8Array;
  /** CSS width in px. */
  size?: number;
  label?: string;
  transparent?: boolean;
  wild?: boolean;
  look?: HeroLook;
}

const SHIMMER = [0, .05, .13, .25, .34, .25, .13, .05, 0, 0, 0, 0, 0, 0] as const;

export function Creature({ genome, size, label, transparent = false, wild = false, look }: CreatureProps) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext("2d");
    if (!ctx) return;
    const drawLegacy = () => {
      const img = ctx.createImageData(W, H);
      img.data.set(paint(traits(genome), transparent));
      ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
      ctx.putImageData(img, (ctx.canvas.width - W) / 2, (ctx.canvas.height - H) / 2);
      ctx.canvas.dataset.portraitArt = wild ? "wild" : "fallback";
    };
    if (wild) { drawLegacy(); return; }
    let active = true;
    let stop = () => {};
    void loadHeroAtlases().then((atlases) => {
      if (!active) return;
      const art = look ?? lookForGenome(genome);
      const draw = (shimmer = 0) => paintHero(ctx, atlases, genome, transparent, art, shimmer);
      draw();
      ctx.canvas.dataset.portraitArt = "foundry";
      if (![art.frame, art.mantle, art.crest].some((part) => pieceTier(part) === 4)) return;
      const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
      let visible = false;
      let timer: number | undefined;
      let frame = 0;
      const update = () => {
        if (visible && !motion.matches) {
          timer ??= window.setInterval(() => {
            draw(SHIMMER[frame % SHIMMER.length]);
            frame++;
          }, 125);
        } else if (timer !== undefined) {
          window.clearInterval(timer);
          timer = undefined;
          draw();
        }
      };
      const observer = new IntersectionObserver(([entry]) => {
        visible = Boolean(entry?.isIntersecting);
        update();
      });
      observer.observe(ctx.canvas);
      motion.addEventListener("change", update);
      stop = () => {
        observer.disconnect();
        window.clearInterval(timer);
        motion.removeEventListener("change", update);
      };
    }, () => { if (active) drawLegacy(); });
    return () => { active = false; stop(); };
  }, [genome, transparent, wild, look]);
  return (
    <canvas
      ref={ref}
      width={wild ? W : HERO_W}
      height={wild ? H : HERO_H}
      className="creature"
      style={size === undefined ? undefined : { width: size }}
      role={label === undefined ? undefined : "img"}
      aria-label={label}
      aria-hidden={label === undefined ? true : undefined}
    />
  );
}
