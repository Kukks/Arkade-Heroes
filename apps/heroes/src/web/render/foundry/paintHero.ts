import { elementOf } from "../../../engine/genome.ts";
import {
  BODY_PAINTS, CREST_FINISHES, CREST_MOUNTS, FRAME_MOUNTS, MANTLE_PAINTS,
  fitCrest, lookForGenome, pieceTier, type HeroLook,
} from "./appearance.ts";

export const HERO_W = 96;
export const HERO_H = 90;

const CELL = 64;
const BODY_X = 16;
const BODY_Y = 11;
const SHEETS = {
  frames: new URL("./frames.png", import.meta.url).href,
  mantles: new URL("./mantles.png", import.meta.url).href,
  crests: new URL("./crests.png", import.meta.url).href,
};
const ELEMENT_COLORS = ["#fc956e", "#8ce9c7", "#d4b056", "#7bbcf2", "#fcde74", "#aae6f6", "#fdeaba", "#c887f9"];
type Sheet = keyof typeof SHEETS;
type Atlases = Record<Sheet, HTMLImageElement>;
type Finish = { color: string; saturation: number; brightness: number };
type RGB = [number, number, number];

const spriteCache = new Map<string, HTMLCanvasElement>();
let atlasPromise: Promise<Atlases> | undefined;

async function load(url: string): Promise<HTMLImageElement> {
  const image = new Image();
  image.src = url;
  await image.decode();
  return image;
}

export function loadHeroAtlases(): Promise<Atlases> {
  return atlasPromise ??= Promise.all([load(SHEETS.frames), load(SHEETS.mantles), load(SHEETS.crests)])
    .then(([frames, mantles, crests]) => ({ frames, mantles, crests }))
    .catch((error: unknown) => { atlasPromise = undefined; throw error; });
}

const luminosity = ([red, green, blue]: RGB) => .3 * red + .59 * green + .11 * blue;

function colorAtLuminosity(color: RGB, target: number): RGB {
  const delta = target - luminosity(color);
  const channels = color.map((channel) => channel + delta) as RGB;
  const min = Math.min(...channels), max = Math.max(...channels);
  return channels.map((channel) => {
    if (min < 0) return target + (channel - target) * target / (target - min);
    if (max > 255) return target + (channel - target) * (255 - target) / (max - target);
    return channel;
  }) as RGB;
}

function tint(ctx: CanvasRenderingContext2D, finish: Finish) {
  const { color, saturation, brightness } = finish;
  const hex = Number.parseInt(color.slice(1), 16);
  const overlay: RGB = [hex >> 16, (hex >> 8) & 255, hex & 255];
  const image = ctx.getImageData(0, 0, CELL, CELL);
  const { data } = image;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] === 0) continue;
    const original: RGB = [data[i]!, data[i + 1]!, data[i + 2]!];
    const shaded = colorAtLuminosity(overlay, luminosity(original));
    const red = .35 * original[0] + .65 * shaded[0];
    const green = .35 * original[1] + .65 * shaded[1];
    const blue = .35 * original[2] + .65 * shaded[2];
    const neutral = .213 * red + .715 * green + .072 * blue;
    data[i] = (neutral + (red - neutral) * saturation) * brightness;
    data[i + 1] = (neutral + (green - neutral) * saturation) * brightness;
    data[i + 2] = (neutral + (blue - neutral) * saturation) * brightness;
  }
  ctx.putImageData(image, 0, 0);
}

function sprite(atlases: Atlases, sheet: Sheet, part: number, paint: number, finishes: readonly Finish[]) {
  const key = `${sheet}:${part}:${paint}`;
  const cached = spriteCache.get(key);
  if (cached) return cached;

  const image = document.createElement("canvas");
  image.width = CELL;
  image.height = CELL;
  const ctx = image.getContext("2d", { willReadFrequently: paint !== 0 })!;
  ctx.drawImage(atlases[sheet], part % 3 * CELL, Math.floor(part / 3) * CELL, CELL, CELL, 0, 0, CELL, CELL);
  if (paint !== 0) tint(ctx, finishes[paint]!);
  if (spriteCache.size >= 96) spriteCache.delete(spriteCache.keys().next().value!);
  spriteCache.set(key, image);
  return image;
}

function backdrop(ctx: CanvasRenderingContext2D, genome: Uint8Array) {
  const color = ELEMENT_COLORS[elementOf(genome)]!;
  const halo = ctx.createRadialGradient(48, 47, 2, 48, 47, 47);
  halo.addColorStop(0, color + "36");
  halo.addColorStop(1, color + "00");
  ctx.fillStyle = "#0b111d";
  ctx.fillRect(0, 0, HERO_W, HERO_H);
  ctx.fillStyle = halo;
  ctx.fillRect(0, 0, HERO_W, HERO_H);
  ctx.fillStyle = color + "28";
  ctx.fillRect(15, 76, 66, 1);
  ctx.fillRect(25, 79, 46, 1);
}

export function paintHero(
  ctx: CanvasRenderingContext2D, atlases: Atlases, genome: Uint8Array,
  transparent: boolean, look = lookForGenome(genome), shimmer = 0,
) {
  ctx.clearRect(0, 0, HERO_W, HERO_H);
  ctx.imageSmoothingEnabled = false;
  if (!transparent) backdrop(ctx, genome);
  const layer = (sheet: Sheet, part: number, paint: number, finishes: readonly Finish[], x: number, y: number, size: number) => {
    const piece = sprite(atlases, sheet, part, paint, finishes);
    ctx.drawImage(piece, x, y, size, size);
    if (shimmer && pieceTier(part) === 4) {
      ctx.save();
      ctx.globalCompositeOperation = "screen";
      ctx.globalAlpha = shimmer;
      ctx.drawImage(piece, x, y, size, size);
      ctx.restore();
    }
  };
  layer("mantles", look.mantle, look.mantlePaint, MANTLE_PAINTS, 8, 3, 80);
  layer("frames", look.frame, look.bodyPaint, BODY_PAINTS, BODY_X, BODY_Y, CELL);
  const crest = fitCrest(FRAME_MOUNTS[look.frame]!, CREST_MOUNTS[look.crest]!);
  layer("crests", look.crest, look.crestFinish, CREST_FINISHES, BODY_X + crest.left, BODY_Y + crest.top, crest.size);
}
