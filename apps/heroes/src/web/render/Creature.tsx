import { useEffect, useRef } from "react";
import { traits } from "../../engine/traits.ts";
import type { HeroLook } from "./foundry/appearance.ts";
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
    void loadHeroAtlases().then((atlases) => {
      if (!active) return;
      paintHero(ctx, atlases, genome, transparent, look);
      ctx.canvas.dataset.portraitArt = "foundry";
    }, () => { if (active) drawLegacy(); });
    return () => { active = false; };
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
