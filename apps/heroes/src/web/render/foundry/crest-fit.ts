export type FrameMount = { x: number; y: number; span: number; brow: number };
export type CrestMount = { x: number; y: number; span: number; minY: number; maxY: number };

export function fitCrest(frame: FrameMount, crest: CrestMount) {
  const rise = crest.y - crest.minY + .5;
  const drop = crest.maxY - crest.y + .5;
  const seat = frame.y + 1.25;
  const scale = Math.min(
    frame.span / crest.span,
    (seat + 6) / rise,
    (frame.brow - seat - .5) / drop,
  );
  return {
    left: frame.x + .5 - (crest.x + .5) * scale,
    top: seat - (crest.y + .5) * scale,
    size: 64 * scale,
  };
}
