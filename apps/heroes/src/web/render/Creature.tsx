import { useEffect, useRef } from "react";
import { traits } from "../../engine/traits.ts";
import { H, W, paint } from "./paint.ts";

interface CreatureProps {
  genome: Uint8Array;
  /** CSS width in px; the height follows the 64:60 canvas. */
  size?: number;
  label?: string;
  transparent?: boolean;
}

export function Creature({ genome, size, label, transparent }: CreatureProps) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const ctx = ref.current?.getContext("2d");
    if (!ctx) return;
    const img = ctx.createImageData(W, H);
    img.data.set(paint(traits(genome), transparent));
    ctx.putImageData(img, 0, 0);
  }, [genome, transparent]);
  return (
    <canvas
      ref={ref}
      width={W}
      height={H}
      className="creature"
      style={size === undefined ? undefined : { width: size }}
      role={label === undefined ? undefined : "img"}
      aria-label={label}
      aria-hidden={label === undefined ? true : undefined}
    />
  );
}
