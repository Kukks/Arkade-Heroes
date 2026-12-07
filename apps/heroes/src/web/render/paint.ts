import type { Traits } from "../../engine/traits.ts";

export const W = 64, H = 60;

type RGB = readonly [number, number, number];
type Ramp = readonly RGB[];
type Pt = readonly [number, number];
interface Buf { m: Int16Array; s: Int8Array }

const PR = { hb: 5.0, hs: 1.4, tyb: 11.8, tys: 3.4, txb: 6.3, txs: 4.8, tcy: 30.2, headOff: 3.4, legRb: 2.5, legRs: 0.9, armLong: 1.18 };

function hash2(x: number, y: number, seed: number): number {
  let h = (Math.imul(x | 0, 0x9E3779B1) ^ Math.imul(y | 0, 0x85EBCA77) ^ Math.imul(seed | 0, 0xC2B2AE3D)) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 0x2C1B3C6D) >>> 0; h = Math.imul(h ^ (h >>> 12), 0x297A2D39) >>> 0;
  return ((h ^ (h >>> 15)) >>> 0) / 4294967296;
}

function hsl(h: number, s: number, l: number): RGB {
  h = ((h % 360) + 360) % 360; s /= 100; l /= 100;
  const c = (1 - Math.abs(2 * l - 1)) * s, x = c * (1 - Math.abs((h / 60) % 2 - 1)), m = l - c / 2;
  let r: number, g: number, b: number;
  if (h < 60) { r = c; g = x; b = 0; } else if (h < 120) { r = x; g = c; b = 0; } else if (h < 180) { r = 0; g = c; b = x; }
  else if (h < 240) { r = 0; g = x; b = c; } else if (h < 300) { r = x; g = 0; b = c; } else { r = c; g = 0; b = x; }
  return [Math.round((r + m) * 255), Math.round((g + m) * 255), Math.round((b + m) * 255)];
}
const mix = (a: RGB, b: RGB, t: number): RGB =>
  [a[0] + (b[0] - a[0]) * t | 0, a[1] + (b[1] - a[1]) * t | 0, a[2] + (b[2] - a[2]) * t | 0];
const hueTo = (h: number, target: number, k: number) => h + ((((target - h + 540) % 360) - 180) * k);
function ramp(h: number, s: number, l: number): Ramp {
  return [
    hsl(hueTo(h, 268, .34), Math.min(100, s + 16), Math.max(4, l * 0.36)),
    hsl(hueTo(h, 268, .16), Math.min(100, s + 8), l * 0.62),
    hsl(h, s, l),
    hsl(hueTo(h, 52, .14), Math.max(0, s - 8), Math.min(96, l * 1.28 + 6)),
    hsl(hueTo(h, 52, .26), Math.max(0, s - 22), Math.min(99, l * 1.5 + 16)),
  ];
}

interface Epal { body: RGB; belly: RGB; accH: RGB; bgTop: RGB; bgBot: RGB; glow: RGB; star: RGB }
const EPAL: readonly Epal[] = [
  { body: [8, 66, 44], belly: [30, 72, 56], accH: [38, 100, 60], bgTop: [16, 8, 10], bgBot: [52, 20, 16], glow: [255, 120, 60], star: [255, 170, 90] },
  { body: [152, 30, 58], belly: [92, 26, 74], accH: [168, 85, 64], bgTop: [8, 14, 14], bgBot: [22, 42, 36], glow: [120, 255, 190], star: [190, 255, 220] },
  { body: [92, 34, 40], belly: [46, 48, 58], accH: [38, 90, 58], bgTop: [10, 12, 7], bgBot: [30, 36, 18], glow: [190, 160, 70], star: [220, 200, 120] },
  { body: [212, 52, 48], belly: [188, 42, 64], accH: [182, 92, 62], bgTop: [5, 10, 20], bgBot: [12, 36, 54], glow: [90, 210, 255], star: [150, 230, 255] },
  { body: [232, 14, 36], belly: [50, 80, 56], accH: [55, 98, 60], bgTop: [10, 10, 14], bgBot: [34, 32, 20], glow: [255, 235, 90], star: [255, 245, 150] },
  { body: [203, 44, 62], belly: [195, 26, 80], accH: [186, 95, 70], bgTop: [7, 12, 24], bgBot: [22, 44, 66], glow: [160, 230, 255], star: [210, 245, 255] },
  { body: [44, 52, 60], belly: [48, 38, 78], accH: [50, 100, 66], bgTop: [20, 14, 10], bgBot: [62, 44, 24], glow: [255, 225, 140], star: [255, 240, 190] },
  { body: [268, 36, 36], belly: [286, 30, 50], accH: [305, 88, 62], bgTop: [7, 5, 14], bgBot: [26, 16, 44], glow: [220, 110, 255], star: [240, 190, 255] },
];
const WHITE3: RGB = [255, 255, 255];
const SIDES = [-1, 1] as const;
const SPARK4 = ["..W..", "..W..", "WWWWW", "..W..", "..W.."];
const SPARK2 = [".W.", "WWW", ".W."];

function bset(b: Buf, x: number, y: number, m: number, s: number): void {
  x |= 0; y |= 0; if (x < 0 || y < 0 || x >= W || y >= H) return; const i = y * W + x; b.m[i] = m; b.s[i] = s < 0 ? 0 : (s > 4 ? 4 : s | 0);
}
const bmat = (b: Buf, x: number, y: number): number => { x |= 0; y |= 0; return (x < 0 || y < 0 || x >= W || y >= H) ? -1 : b.m[y * W + x]!; };

const LX = -0.44, LY = -0.6, LZ = 0.67, LN = Math.hypot(LX, LY, LZ);
function shadeFrom(nx: number, ny: number, nz: number, gamma: number): number {
  const nl = Math.hypot(nx, ny, nz) || 1;
  const t = ((nx * LX + ny * LY + nz * LZ) / (nl * LN) + 1) / 2;
  return Math.pow(t, gamma);
}
function put(b: Buf, x: number, y: number, m: number, t: number): void {
  const f = t * 4.6 - 0.3;
  let s = Math.floor(f);
  const fr = f - s;
  if (s >= 0 && s < 2 && fr > 0.36 && fr < 0.64 && ((x + y) & 1)) s += 1;
  bset(b, x, y, m, s);
}
function sphere(b: Buf, cx: number, cy: number, rx: number, ry: number, m: number, gam = 1.12, flat = 0): void {
  for (let y = Math.floor(cy - ry); y <= Math.ceil(cy + ry); y++)
    for (let x = Math.floor(cx - rx); x <= Math.ceil(cx + rx); x++) {
      const nx = (x + 0.5 - cx) / rx, ny = (y + 0.5 - cy) / ry, d2 = nx * nx + ny * ny;
      if (d2 > 1) continue;
      let nz = Math.sqrt(Math.max(0, 1 - d2)); nz = nz * (1 - flat) + flat;
      put(b, x, y, m, shadeFrom(nx, ny, nz, gam));
    }
}
function ribbon(b: Buf, p0: Pt, p1: Pt, p2: Pt, r0: number, r1: number, m: number): void {
  const K = 26, pts: [number, number, number][] = [];
  for (let i = 0; i <= K; i++) {
    const t = i / K, u = 1 - t;
    pts.push([u * u * p0[0] + 2 * u * t * p1[0] + t * t * p2[0], u * u * p0[1] + 2 * u * t * p1[1] + t * t * p2[1], r0 + (r1 - r0) * t]);
  }
  let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
  const rm = Math.max(r0, r1);
  for (const p of pts) { x0 = Math.min(x0, p[0]); y0 = Math.min(y0, p[1]); x1 = Math.max(x1, p[0]); y1 = Math.max(y1, p[1]); }
  for (let y = Math.floor(y0 - rm); y <= Math.ceil(y1 + rm); y++)
    for (let x = Math.floor(x0 - rm); x <= Math.ceil(x1 + rm); x++) {
      let best = 1e9, br = 1, bx = 0, by = 0;
      for (const p of pts) {
        const dx = x + 0.5 - p[0], dy = y + 0.5 - p[1], d = dx * dx + dy * dy;
        if (d < best) { best = d; br = p[2]; bx = dx; by = dy; }
      }
      const d = Math.sqrt(best), v = d / Math.max(0.35, br);
      if (v > 1) continue;
      let ddx = 0, ddy = 0;
      if (d > 0.001) { ddx = bx / d * v; ddy = by / d * v; }
      const nz = Math.sqrt(Math.max(0, 1 - v * v));
      put(b, x, y, m, shadeFrom(ddx, ddy, nz, 1.1));
    }
}
function blit(b: Buf, x0: number, y0: number, rows: readonly string[], mat: number, map: Record<string, readonly [number, number]> = {}): void {
  for (let j = 0; j < rows.length; j++) {
    const row = rows[j]!;
    for (let i = 0; i < row.length; i++) {
      const c = row[i]!; if (c === "." || c === " ") continue;
      const hit = map[c];
      if (hit) bset(b, x0 + i, y0 + j, hit[0], hit[1]);
      else bset(b, x0 + i, y0 + j, mat, +c);
    }
  }
}

export function paint(tr: Traits, transparent = false): Uint8ClampedArray {
  const seed = tr.seed, el = EPAL[tr.element]!;
  const twist = tr.hueTwist * 6;
  const pal = {
    body: ramp(el.body[0] + twist * .4, el.body[1], el.body[2]),
    belly: ramp(el.belly[0] + twist, el.belly[1], el.belly[2]),
    bone: ramp(44, 26, 72),
    gold: ramp(45, 74, 56),
    stone: ramp(255, 8, 40),
    acc: ramp(el.accH[0], el.accH[1], el.accH[2]),
    dark: ramp(el.body[0], el.body[1] * 0.6, 12),
    glow: el.glow,
  };
  const affH = EPAL[tr.affinity.form]!.accH;
  const affAcc = ramp(affH[0], affH[1], affH[2]);

  const MATS: Ramp[] = [];
  const M = (r: Ramp) => MATS.push(r) - 1;
  // BODY must be material 0: remap treats 0 as "leave unchanged".
  const BODY = M(pal.body), BELLY = M(pal.belly), BONE = M(pal.bone), GOLD = M(pal.gold),
    STONE = M(pal.stone), ACC = M(pal.acc), AFF = M(affAcc), DARK = M(pal.dark),
    MARK = M(ramp(el.accH[0], el.accH[1] * 0.8, Math.max(14, el.body[2] * 0.72))),
    MARKG = M(pal.acc.map((c) => mix(c, WHITE3, 0.15))),
    WHITE = M([[24, 26, 36], [90, 96, 120], [168, 176, 200], [228, 232, 244], [255, 255, 255]]);

  const str = tr.might, vit = tr.vigor, agi = tr.grace, intg = tr.wit, luk = tr.fortune;
  const stance = tr.stance;
  const lev = stance === 4;
  const G = 53, cx = 32;
  let trx = (PR.txb + str * PR.txs); trx *= (1 - agi * 0.12);
  const trY = (PR.tyb + vit * PR.tys);
  let tcy = PR.tcy; if (lev) tcy -= 4;
  const hr = (PR.hb + intg * PR.hs);
  const headShape = tr.headShape;
  const hrx = hr * (headShape === 1 ? 1.22 : headShape === 2 ? 0.95 : 1.08);
  const hry = hr * (headShape === 1 ? 0.86 : headShape === 2 ? 1.08 : 0.97);
  const hcy = tcy - trY - hry + PR.headOff;
  const legSp = 4.8 + str * 2.2 + (stance === 1 ? 2.0 : stance === 0 ? 1 : 0);
  const armR = 2.3 + str * 1.7;
  const earType = tr.ears, muzType = tr.muzzle;
  const athletic = agi > str + 0.08;

  // Float32 on purpose: the backdrop rounds every partial blend to single precision, and the golden hashes pin it.
  const bg = new Float32Array(W * H * 3);
  const setbg = (x: number, y: number, c: RGB, t = 1) => {
    x |= 0; y |= 0; if (x < 0 || y < 0 || x >= W || y >= H) return; const i = (y * W + x) * 3;
    bg[i] = bg[i]! + (c[0] - bg[i]!) * t; bg[i + 1] = bg[i + 1]! + (c[1] - bg[i + 1]!) * t; bg[i + 2] = bg[i + 2]! + (c[2] - bg[i + 2]!) * t;
  };
  const getbg = (x: number, y: number): RGB => { const i = (y * W + x) * 3; return [bg[i]!, bg[i + 1]!, bg[i + 2]!]; };

  const bay = [[0, 2], [3, 1]] as const;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let t = y / H; t = t * t * (3 - 2 * t);
    const steps = 9, ft = t * steps, bt = (Math.floor(ft) + (ft - Math.floor(ft) > (bay[y & 1]![x & 1]! + 0.5) / 4 ? 1 : 0)) / steps;
    setbg(x, y, mix(el.bgTop, el.bgBot, bt));
  }
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const d = Math.hypot((x - cx) / 16.5, (y - 21) / 16.5);
    if (d < 1) {
      const k = (1 - d) * 0.24 + (d > 0.86 ? 0.1 : 0);
      if (d > 0.86 && ((x + y) & 1)) continue;
      setbg(x, y, mix(getbg(x, y), pal.glow, k * 0.5));
    }
  }
  for (let y = G - 9; y < G; y++) for (let x = 0; x < W; x++) {
    const k = 1 - Math.abs(y - (G - 5)) / 5;
    if (((x + y) & 1) === 0) setbg(x, y, mix(getbg(x, y), pal.glow, k * 0.06));
  }
  for (let i = 0; i < 14; i++) {
    const x = (hash2(i, 7, seed) * W) | 0, y = (hash2(i, 13, seed) * (G - 8)) | 0;
    if (Math.abs(x - cx) < 14 && y > 10) continue;
    setbg(x, y, mix(getbg(x, y), el.star, 0.45));
  }
  for (let y = G; y < H; y++) for (let x = 0; x < W; x++) {
    const dk = 0.42 + (y - G) * 0.06;
    setbg(x, y, mix(getbg(x, y), [6, 6, 10], dk));
    if (y === G && ((x + 1) & 1)) setbg(x, y, mix(getbg(x, y), pal.glow, 0.08));
  }
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const d = Math.hypot((x - cx) / 40, (y - 26) / 40);
    if (d > 0.72) setbg(x, y, mix(getbg(x, y), [4, 4, 8], (d - 0.72) * 1.15));
  }
  const shR = trx + 3;
  for (let y = G; y <= G + 3; y++) for (let x = cx - shR | 0; x <= cx + shR; x++) {
    const d = Math.hypot((x - cx) / shR, (y - (G + 1.4)) / 2.3);
    if (d < 1 && (d < 0.72 || ((x + y) & 1))) setbg(x, y, mix(getbg(x, y), [3, 3, 6], lev ? 0.34 : 0.62));
  }

  const aura = tr.aura;
  const glo = (k: number) => mix(pal.glow, WHITE3, k);
  const sblit = (x0: number, y0: number, rows: readonly string[]) => {
    for (let j = 0; j < rows.length; j++) for (let i = 0; i < rows[j]!.length; i++) {
      const c = rows[j]![i]; if (c === ".") continue;
      setbg(x0 + i, y0 + j, c === "W" ? glo(0.55) : pal.glow, c === "W" ? 1 : 0.85);
    }
  };
  if (aura === 0) {
    for (let i = 0; i < 14; i++) {
      const x = cx - 14 + (hash2(i, 3, seed) * 28 | 0), y = G - 1 - (hash2(i, 9, seed) * 3 | 0);
      setbg(x, y, mix(getbg(x, y), pal.glow, 0.35));
    }
  } else if (aura === 1) {
    for (let a = 0; a < 72; a++) {
      const th = a / 72 * Math.PI * 2, x = cx + Math.cos(th) * 16, y = tcy - 3 + Math.sin(th) * 13.5;
      setbg(x | 0, y | 0, pal.glow, (a & 1) ? 0.35 : 0.8);
    }
  } else if (aura === 2) {
    for (let i = 0; i < 13; i++) {
      const x = cx - 14 + (hash2(i, 5, seed) * 28 | 0), y = 7 + (hash2(i, 11, seed) * (G - 14) | 0);
      setbg(x, y, pal.glow, 0.85); setbg(x, y + 1, pal.glow, 0.35);
    }
    sblit(cx - 16, 12, SPARK2); sblit(cx + 13, 20, SPARK2);
  } else if (aura === 3) {
    for (const s of SIDES) {
      for (let i = 0; i <= 22; i++) {
        const t = i / 22, u = 1 - t;
        const x = u * u * (cx + s * 13) + 2 * u * t * (cx + s * 19) + t * t * (cx + s * 9);
        const y = u * u * (G - 3) + 2 * u * t * (tcy - 4) + t * t * (hcy - 9);
        setbg(x | 0, y | 0, glo(0.2), 1); setbg((x + s) | 0, y | 0, pal.glow, 0.55);
        if ((i % 6) === 0) setbg((x - s) | 0, (y - 1) | 0, pal.glow, 0.4);
      }
    }
    sblit(cx - 19, hcy - 6, SPARK2); sblit(cx + 17, hcy - 6, SPARK2);
  } else {
    for (let a = 0; a < 12; a++) {
      const th = a / 12 * Math.PI * 2 + 0.26, len = (a & 1) ? 23 : 17;
      for (let r = 12; r < len; r++) {
        const x = cx + Math.cos(th) * r, y = tcy - 4 + Math.sin(th) * r * 0.82;
        setbg(x | 0, y | 0, (r & 1) ? pal.glow : glo(0.25), 1);
      }
    }
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const d = Math.hypot((x - cx) / 19, (y - (tcy - 3)) / 17);
      if (d < 1) setbg(x, y, mix(getbg(x, y), pal.glow, (1 - d) * 0.2));
    }
    sblit(cx - 20, hcy - 6, SPARK4); sblit(cx + 16, tcy + 2, SPARK4); sblit(cx - 14, G - 6, SPARK2);
  }
  if (tr.sigil.tier === 4) {
    for (let a = 0; a < 88; a++) {
      const th = a / 88 * Math.PI * 2, x = cx + Math.cos(th) * 18, y = tcy - 1 + Math.sin(th) * 13.5;
      setbg(x | 0, y | 0, glo(0.15), 0.95);
    }
    for (let k = 0; k < 6; k++) {
      const th = k / 6 * Math.PI * 2 + 0.5, x = cx + Math.cos(th) * 18 | 0, y = tcy - 1 + Math.sin(th) * 13.5 | 0;
      setbg(x, y, glo(0.6)); setbg(x + 1, y, glo(0.3)); setbg(x, y - 1, glo(0.3));
    }
  }

  const b: Buf = { m: new Int16Array(W * H).fill(-1), s: new Int8Array(W * H) };

  const tl = 8 + agi * 9;
  ribbon(b, [cx - trx * 0.5, tcy + trY - 4], [cx - trx - 5 - tl * 0.4, tcy + trY - 6], [cx - trx - 3 - tl * 0.6, tcy + trY - 13 - tl * 0.6], 2.9, 1.0, BODY);
  const affT = tr.affinity.tier;
  if (affT >= 2) sphere(b, cx - trx - 3 - tl * 0.6, tcy + trY - 13 - tl * 0.6, 2.3, 2.7, AFF, 0.8);

  const topY = tcy - trY + 1.5;
  for (const s of SIDES) {
    const bx1 = cx + s * trx * 0.62, bx2 = cx + s * trx * 0.92, by2 = topY + 4;
    switch (tr.element) {
      case 0:
        ribbon(b, [bx1, topY + 2], [bx1 + s * 2, topY - 3], [bx1 - s * 1, topY - 7], 1.9, 0.4, ACC);
        ribbon(b, [bx2, by2 + 2], [bx2 + s * 2, by2 - 2], [bx2 + s * 0.5, by2 - 5], 1.5, 0.4, ACC); break;
      case 1:
        ribbon(b, [bx1, topY + 2], [bx1 + s * 4, topY - 1], [bx1 + s * 7.5, topY - 0.5], 2.1, 0.4, BELLY);
        ribbon(b, [bx2, by2 + 1], [bx2 + s * 3, by2 - 0.5], [bx2 + s * 6, by2], 1.6, 0.4, BELLY); break;
      case 2:
        sphere(b, bx1, topY - 0.5, 2.6, 2.9, STONE, 1.25);
        sphere(b, bx2, by2 - 0.5, 2.1, 2.4, STONE, 1.25); break;
      case 3:
        ribbon(b, [bx1, topY + 2], [bx1 + s * 1.5, topY - 3.5], [bx1 + s * 4, topY - 6], 2.3, 0.4, ACC); break;
      case 4:
        ribbon(b, [bx1, topY + 1], [bx1 + s * 3, topY - 2], [bx1 + s * 1.5, topY - 4], 1.6, 0.6, ACC);
        ribbon(b, [bx1 + s * 1.5, topY - 4], [bx1 + s * 4.5, topY - 6], [bx1 + s * 3, topY - 8.5], 1.2, 0.3, ACC); break;
      case 5:
        ribbon(b, [bx1, topY + 1.5], [bx1 + s * 1.2, topY - 3], [bx1 + s * 2, topY - 7.5], 1.9, 0.3, ACC);
        ribbon(b, [bx2, by2 + 1], [bx2 + s * 1.4, by2 - 2], [bx2 + s * 2.2, by2 - 4.5], 1.4, 0.3, ACC); break;
      case 6:
        ribbon(b, [bx1, topY + 1.5], [bx1 + s * 1, topY - 3], [bx1 + s * 1.6, topY - 6.5], 1.5, 0.4, GOLD);
        ribbon(b, [bx2, by2 + 1], [bx2 + s * 1.6, by2 - 2], [bx2 + s * 2.6, by2 - 4], 1.2, 0.3, GOLD); break;
      case 7:
        ribbon(b, [bx1, topY + 2], [bx1 + s * 2.5, topY - 2.5], [bx1 - s * 0.5, topY - 6.5], 1.8, 0.4, DARK);
        sphere(b, bx1 - s * 0.5, topY - 6.8, 1.1, 1.1, ACC, 0.8); break;
    }
  }

  const footY = lev ? G - 6 : G - 1;
  for (const s of SIDES) {
    const hx0 = cx + s * legSp, hipY = tcy + trY - 5;
    ribbon(b, [hx0, hipY], [hx0 + s * 2.4, hipY + (footY - hipY) * 0.5], [hx0 + s * 1.2, footY - 1], PR.legRb + 0.4 + vit * PR.legRs - (athletic ? 0.5 : 0), PR.legRb - 0.1, BODY);
    sphere(b, hx0 + s * 2, footY, 3.2, 2.0, BODY, 1.2);
    bset(b, hx0 + s * 2 - 2, footY + 1, BONE, 3); bset(b, hx0 + s * 2, footY + 1, BONE, 4); bset(b, hx0 + s * 2 + 2, footY + 1, BONE, 3);
  }

  if (athletic) {
    sphere(b, cx, tcy + trY * 0.38, trx * 0.8, trY * 0.6, BODY, 1.12, 0.12);
    sphere(b, cx, tcy - trY * 0.26, trx, trY * 0.74, BODY, 1.12, 0.16);
  } else {
    sphere(b, cx, tcy, trx, trY, BODY, 1.12, 0.16);
  }
  if (str > 0.55) {
    for (const s of SIDES) sphere(b, cx + s * (trx - 1.2), tcy - trY + 3.6, 2.6 + str * 1.8, 2.4 + str * 1.6, BODY, 1.05);
  }
  for (let y = Math.floor(tcy - trY * 0.5); y <= Math.ceil(tcy + trY * 0.66); y++)
    for (let x = Math.floor(cx - trx * 0.44); x <= Math.ceil(cx + trx * 0.44); x++) {
      const nx = (x + 0.5 - cx) / (trx * 0.44), ny = (y + 0.5 - (tcy + trY * 0.08)) / (trY * 0.56), d2 = nx * nx + ny * ny;
      if (d2 > 1 || bmat(b, x, y) !== BODY) continue;
      const nz = Math.sqrt(Math.max(0, 1 - d2));
      put(b, x, y, BELLY, shadeFrom(nx * 0.8, ny * 0.8, nz * 0.55 + 0.45, 1.3));
    }
  for (let k = 0; k < 2; k++) {
    const y = (tcy + trY * 0.04 + k * 2.8) | 0;
    for (let x = cx - trx * 0.32 | 0; x <= cx + trx * 0.32; x++)
      if (bmat(b, x, y) === BELLY && bmat(b, x, y + 1) === BELLY) { const i = y * W + x; if (b.s[i]! > 0) b.s[i]! -= 1; }
  }

  const fists = (stance === 1 || stance === 3);
  const aL = PR.armLong;
  for (const s of SIDES) {
    const shx = cx + s * (trx - 1), shy = tcy - trY + 4.5;
    const e: Pt = fists ? [shx + s * 4.6, shy + 4.5 * aL] : [shx + s * 4.3, shy + 5.5 * aL];
    const p: Pt = fists ? [shx + s * 5.4, shy + 0.5] : [shx + s * 5.0, shy + 10.5 * aL];
    ribbon(b, [shx, shy], e, p, armR * 0.94, armR * 0.8, BODY);
    sphere(b, p[0], p[1], armR * 0.98, armR * 0.92, BODY, 1.15);
    if (fists) { bset(b, p[0] + s, p[1] - 1, BONE, 4); bset(b, p[0] + s, p[1] + 1, BONE, 3); }
    else { bset(b, p[0] - 1, p[1] + armR * 0.5, BONE, 4); bset(b, p[0] + 1, p[1] + armR * 0.5, BONE, 3); }
    if (affT === 3 || affT === 4) sphere(b, p[0], p[1], armR * 1.05, armR * 1.0, AFF, 0.85);
  }

  sphere(b, cx, hcy, hrx, hry, BODY, 1.12, 0.1);

  const crest = tr.crest.tier;
  if (crest < 2) {
    for (const s of SIDES) {
      const ex = cx + s * hrx * 0.72, ey = hcy - hry * 0.6;
      if (earType === 0) ribbon(b, [ex, ey + 1.5], [ex + s * 1.6, ey - 2.5], [ex + s * 3, ey - 6 - agi * 2], 2.3, 0.6, BODY);
      else if (earType === 1) sphere(b, ex + s * 0.6, ey - 1.8, 2.7, 3.0, BODY);
      else if (earType === 2) ribbon(b, [ex, ey + 1.5], [ex + s * 3.6, ey - 1.2], [ex + s * 6.2, ey + 0.8], 2.4, 0.5, BODY);
      else ribbon(b, [ex - s * 0.4, ey + 1.5], [ex + s * 1, ey - 4], [ex + s * 1.8, ey - 8.5 - agi * 2.5], 2.4, 0.9, BODY);
    }
  }

  const cf = tr.crest.form, t = crest;
  if (cf === 0) {
    for (const s of SIDES) {
      ribbon(b, [cx + s * hrx * 0.54, hcy - hry * 0.6], [cx + s * hrx * (0.62 + t * 0.17), hcy - hry * (0.86 + t * 0.26)], [cx + s * hrx * (0.7 + t * 0.05), hcy - hry * (1.14 + t * 0.2)], 1.5 + t * 0.18, 0.45, BONE);
      if (t >= 3) ribbon(b, [cx + s * hrx * 0.95, hcy - hry * 1.25], [cx + s * hrx * 1.5, hcy - hry * 1.45], [cx + s * hrx * 1.8, hcy - hry * 1.75], 1.1, 0.4, BONE);
      if (t >= 2) sphere(b, cx + s * hrx * (0.7 + t * 0.05), hcy - hry * (1.14 + t * 0.2), 1.1, 1.1, ACC, 0.8);
    }
  } else if (cf === 1) {
    ribbon(b, [cx, hcy - hry * 0.7], [cx, hcy - hry * (1.14 + t * 0.16)], [cx, hcy - hry * (1.42 + t * 0.12)], 1.8 + t * 0.16, 0.5, ACC);
    const nf = 1 + Math.min(2, t);
    for (const s of SIDES) for (let k = 1; k <= nf; k++) {
      const sp = 0.42 + k * 0.26;
      ribbon(b, [cx + s * hrx * sp, hcy - hry * 0.56], [cx + s * hrx * (sp + 0.28), hcy - hry * (0.9 + t * 0.1)], [cx + s * hrx * (sp + 0.38), hcy - hry * (1.12 + t * 0.1)], 1.5, 0.5, ACC);
    }
  } else {
    const cw = t >= 4 ? [".3..4..3.", ".3.444.3.", ".3344433.", "3g34443g3", "333333333", "223333322"]
      : t >= 2 ? [".3.4.3.", ".34443.", "3g444g3", "3333333"]
        : ["3.4.3", "34443", "23332"];
    blit(b, cx - ((cw[0]!.length - 1) >> 1), Math.max(0, hcy - hry - cw.length - 1), cw, GOLD, { g: [ACC, 4] });
  }

  const ex0 = Math.round(hrx * 0.42), eyy = Math.round(hcy - 0.6);
  const E = (x: number, y: number, m: number, s: number) => bset(b, x, y, m, s);
  const socket = (x: number, w: number, hgt: number) => { for (let j = 0; j < hgt; j++) for (let i = 0; i < w; i++) E(x + i, eyy - 1 + j, DARK, 0); };
  const ef = tr.eyes.form, et = tr.eyes.tier;
  if (ef === 0) {
    for (const s of SIDES) {
      const x = cx + s * ex0;
      socket(x - 2, 5, et >= 3 ? 4 : 3);
      E(x - 1, eyy, ACC, 4); E(x, eyy, WHITE, 4); E(x + 1, eyy, ACC, 3);
      if (et >= 2) { E(x - 1, eyy + 1, ACC, 2); E(x, eyy + 1, ACC, 4); E(x + 1, eyy + 1, ACC, 3); }
      if (et >= 3) { E(x + s, eyy - 2, ACC, 3); E(x + s * 2, eyy - 3, ACC, 1); }
    }
  } else if (ef === 1) {
    for (const s of SIDES) {
      const x = cx + s * ex0 - 1;
      E(x - 1, eyy - 1, DARK, 0); E(x, eyy - 1, DARK, 0); E(x + 1, eyy - 1, DARK, 0); E(x + 2, eyy - 1, DARK, 0);
      E(x - 1, eyy, DARK, 0); E(x, eyy, et >= 3 ? WHITE : ACC, 4); E(x + 1, eyy, ACC, 3); E(x + 2, eyy, DARK, 0);
      E(x, eyy + 1, DARK, 0); E(x + 1, eyy + 1, DARK, 0);
    }
  } else {
    const vw = Math.round(hrx * (0.66 + Math.min(et, 4) * 0.03));
    for (let x = cx - vw; x <= cx + vw; x++) { E(x, eyy - 2, DARK, 0); E(x, eyy - 1, DARK, 1); E(x, eyy, DARK, 1); E(x, eyy + 1, DARK, 0); }
    for (let x = cx - vw + 1; x <= cx + vw - 1; x++) E(x, eyy - 1, ACC, ((x + seed) & 3) === 0 ? 4 : 3);
    E(cx - vw + 1, eyy - 1, WHITE, 4);
  }
  if (et >= 4) {
    const fy = Math.round(hcy - hry * 0.52);
    E(cx, fy - 1, ACC, 2); E(cx - 1, fy, ACC, 3); E(cx, fy, WHITE, 4); E(cx + 1, fy, ACC, 3); E(cx, fy + 1, ACC, 2);
  }
  if (ef !== 2) {
    for (const s of SIDES) {
      const x = cx + s * ex0;
      E(x + s, eyy - 2, BODY, 1); E(x, eyy - 2, BODY, 0);
      E(x - s, eyy - 1, BODY, 0);
      E(x + s, eyy - 3, BODY, 1);
    }
  }

  const temp = tr.temper;
  const my = hcy + hry * 0.46;
  if (muzType === 1) sphere(b, cx, my, hrx * 0.5, hry * 0.32, BELLY, 1.05);
  else if (muzType === 2) { bset(b, cx - 1, my - 1 | 0, DARK, 1); bset(b, cx + 1, my - 1 | 0, DARK, 1); }
  else if (muzType === 3) {
    sphere(b, cx, my + 0.6, hrx * 0.6, hry * 0.34, BELLY, 1.15);
    bset(b, cx - hrx * 0.42 | 0, my | 0, WHITE, 4); bset(b, cx - hrx * 0.42 | 0, my - 1 | 0, WHITE, 3);
    bset(b, cx + hrx * 0.42 | 0, my | 0, WHITE, 4); bset(b, cx + hrx * 0.42 | 0, my - 1 | 0, WHITE, 3);
  }
  const mouthY = Math.round(my + (muzType === 1 ? 0.6 : 1.4));
  if (temp === 0) { bset(b, cx - 1, mouthY, DARK, 0); bset(b, cx, mouthY, DARK, 0); bset(b, cx + 1, mouthY, DARK, 0); bset(b, cx + 2, mouthY - 1, DARK, 0); }
  else if (temp === 1) {
    for (let x = cx - 2; x <= cx + 2; x++) bset(b, x, mouthY, DARK, 0);
    bset(b, cx - 1, mouthY + 1, WHITE, 4); bset(b, cx + 1, mouthY + 1, WHITE, 4);
  } else if (temp === 2) {
    for (let x = cx - 3; x <= cx + 3; x++) bset(b, x, mouthY, DARK, 0);
    for (let x = cx - 2; x <= cx + 2; x += 2) bset(b, x, mouthY + 1, WHITE, 3);
  } else {
    blit(b, cx - 3, mouthY - 1, [".11111.", "3101013", "0000000", ".30303.", "..111.."], DARK, { 3: [WHITE, 4], 1: [DARK, 1], 0: [DARK, 0] });
    bset(b, cx, mouthY + 1, ACC, 3); bset(b, cx - 1, mouthY + 1, ACC, 2); bset(b, cx + 1, mouthY + 1, ACC, 2);
  }

  const mform = tr.pattern.form, mt = tr.pattern.tier;
  const remap = (cond: (x: number, y: number) => number) => {
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const i = y * W + x; if (b.m[i] !== BODY) continue; const r = cond(x, y); if (r) b.m[i] = r;
    }
  };
  if (mform === 0) {
    remap((x, y) => {
      const d1 = Math.hypot((x - (cx - trx * 0.72)) / 3.6, (y - (tcy - trY * 0.4)) / 4.4);
      const d2 = Math.hypot((x - (cx + trx * 0.72)) / 3.6, (y - (tcy - trY * 0.4)) / 4.4);
      return (d1 < 1 || d2 < 1) ? MARK : 0;
    });
    if (mt >= 2) {
      const spots: Pt[] = [[cx - trx * 0.68, tcy - trY * 0.2], [cx + trx * 0.68, tcy + trY * 0.02], [cx - trx * 0.6, tcy + trY * 0.42],
        [cx + trx * 0.58, tcy - trY * 0.45], [cx - hrx * 0.55, hcy - hry * 0.32], [cx + hrx * 0.52, hcy - hry * 0.05]];
      const n = mt >= 4 ? 6 : mt >= 3 ? 4 : 2;
      for (let si = 0; si < n; si++) {
        const x0 = Math.round(spots[si]![0]), y0 = Math.round(spots[si]![1]);
        for (const [dx, dy] of [[-1, -1], [0, -2], [1, -1], [2, 0], [1, 1], [0, 2], [-1, 1], [-2, 0]] as const)
          if (bmat(b, x0 + dx, y0 + dy) === BODY) b.m[(y0 + dy) * W + x0 + dx] = MARK;
      }
    }
  } else if (mform === 1) {
    const spc = mt >= 3 ? 2.4 : 3.1;
    remap((x, y) => {
      if (y < tcy - trY + 2 || y > tcy + trY - 1) return 0;
      const k = Math.abs(x - cx); const band = Math.floor((y - tcy + k * 0.45) / spc);
      return (((band % 2) + 2) % 2 === 0 && k > trx * 0.2 && k < trx * 0.99) ? MARK : 0;
    });
  } else {
    remap((x, y) => {
      const k = Math.abs(x - cx);
      const on = (k === Math.round(trx * 0.55) && y > tcy - trY + 3 && y < tcy + trY - 1) ||
        (y === Math.round(tcy - trY * 0.12) && k < trx * 0.85 && k > trx * 0.22) ||
        (k === Math.round(hrx * 0.82) && y > hcy - 1 && y < hcy + 4);
      return on ? MARKG : 0;
    });
    if (mt >= 2) {
      const stars: Pt[] = [[cx - trx * 0.55, tcy - trY * 0.3], [cx + trx * 0.5, tcy + trY * 0.1], [cx - trx * 0.2, tcy + trY * 0.55], [cx + trx * 0.25, tcy - trY * 0.55]];
      const n = mt >= 4 ? 4 : mt >= 3 ? 3 : 2;
      for (let si = 0; si < n; si++) {
        const x = stars[si]![0] | 0, y = stars[si]![1] | 0;
        if (bmat(b, x, y) !== BODY) continue;
        for (const [dx, dy] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]] as const)
          if (bmat(b, x + dx, y + dy) === BODY) b.m[(y + dy) * W + x + dx] = MARKG;
        b.s[y * W + x] = 4;
      }
    }
  }

  const sig = tr.sigil.tier;
  if (sig === 0) {
    bset(b, cx, tcy + 1, MARKG, 3); bset(b, cx - 1, tcy + 1, MARKG, 2); bset(b, cx + 1, tcy + 1, MARKG, 2);
    bset(b, cx, tcy, MARKG, 2); bset(b, cx, tcy + 2, MARKG, 2);
  } else if (sig <= 3) {
    const rune = [[".2.", "232", ".2.", "232", ".2."], ["22.", ".23", "232", "32.", ".22"], ["2.2", "232", ".3.", "232", "2.2"]][tr.sigil.form]!;
    blit(b, cx - 1, tcy - 1, rune, MARKG);
  }

  for (let y = footY - 1; y <= footY + 2; y++) for (let x = 0; x < W; x++) {
    if (y < 0 || y >= H) continue;
    const i = y * W + x; if (b.m[i]! >= 0 && b.s[i]! > 0) b.s[i]! -= 1;
  }
  const filled = (x: number, y: number) => bmat(b, x, y) >= 0;
  const sn = b.s.slice();
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    if (!filled(x, y)) continue; const i = y * W + x;
    if (!filled(x, y + 1)) sn[i] = Math.max(0, b.s[i]! - 2);
    else if (!filled(x - 1, y)) sn[i] = Math.max(0, b.s[i]! - 1);
  }
  b.s.set(sn);
  const rimCol = M(pal.acc.map((c) => mix(c, WHITE3, 0.25)));
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    if (!filled(x, y)) continue;
    const i = y * W + x, m = b.m[i];
    if (m !== BODY && m !== BELLY && m !== MARK) continue;
    const inHead = y > hcy - hry && y < hcy + hry * 0.7, inTorso = y > tcy - trY + 1 && y < tcy + trY * 0.6;
    if (!inHead && !inTorso) continue;
    if (!filled(x + 1, y) && x > cx + 2 && b.s[i]! <= 1) { b.m[i] = rimCol; b.s[i] = 3; }
  }
  const oline = new Int32Array(W * H).fill(-1);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    if (filled(x, y)) continue;
    let nb = -1;
    if (filled(x, y - 1)) nb = b.m[(y - 1) * W + x]!; else if (filled(x, y + 1)) nb = b.m[(y + 1) * W + x]!;
    else if (filled(x - 1, y)) nb = b.m[y * W + x - 1]!; else if (filled(x + 1, y)) nb = b.m[y * W + x + 1]!;
    if (nb < 0) continue;
    const c = mix(MATS[nb]![0]!, [3, 3, 7], 0.62);
    oline[y * W + x] = (c[0] << 16) | (c[1] << 8) | c[2];
  }

  const fx: { x: number; y: number; c: RGB; a: number }[] = [];
  const F = (x: number, y: number, c: RGB, a = 1) => fx.push({ x: x | 0, y: y | 0, c, a });
  const stone = pal.stone;
  if (lev) {
    for (let a = 0; a < 44; a++) {
      const th = a / 44 * Math.PI * 2;
      F(cx + Math.cos(th) * 10, G + 1 + Math.sin(th) * 1.8, mix(pal.glow, WHITE3, 0.2), (a & 1) ? 0.5 : 0.9);
    }
  }
  if (stance === 3) {
    for (const s of SIDES) {
      F(cx + s * 9, G - 2, mix(stone[2]!, pal.glow, 0.15), 1); F(cx + s * 9 + 1, G - 2, stone[3]!, 1);
      F(cx + s * 9, G - 1, stone[1]!, 1); F(cx + s * 12, G - 4, stone[2]!, 1);
    }
  }
  if (stance === 2) {
    for (let x = cx - 12; x <= cx + 12; x++) { F(x, G, stone[3]!, 1); F(x, G + 1, stone[2]!, 1); F(x, G + 2, stone[1]!, 1); }
    for (let x = cx - 10; x <= cx + 10; x += 4) F(x, G + 1, stone[1]!, 1);
    F(cx - 12, G, stone[2]!, 1); F(cx + 12, G, stone[2]!, 1);
    F(cx - 13, G + 1, stone[1]!, 1); F(cx + 13, G + 1, stone[1]!, 1);
  }
  if (affT >= 1) {
    const n = affT === 1 ? 2 : affT === 2 ? 3 : 5;
    for (let i = 0; i < n; i++) {
      const th = i / n * Math.PI * 2 + (seed % 7) * 0.4;
      const x = cx + Math.cos(th) * (trx + 7), y = tcy - 2 + Math.sin(th) * (trY + 5) * 0.75;
      F(x, y, WHITE3, 1); F(x - 1, y, affAcc[3]!, 0.9); F(x + 1, y, affAcc[3]!, 0.9); F(x, y - 1, affAcc[3]!, 0.9); F(x, y + 1, affAcc[2]!, 0.9);
      if (affT >= 2) F(x + 1, y + 1, affAcc[1]!, 0.7);
    }
  }
  if (temp === 4) {
    const bx = cx + 3, by = hcy + hry * 0.5;
    F(bx, by, pal.acc[3]!, 0.9); F(bx + 1, by - 1, pal.acc[2]!, 0.8); F(bx + 2, by - 1, pal.acc[3]!, 0.7); F(bx + 3, by - 2, pal.acc[1]!, 0.6);
  }
  if (crest === 4) {
    const cyT = Math.max(1, hcy - hry - 8);
    F(cx + 5, cyT, WHITE3, 1); F(cx + 5, cyT - 1, pal.gold[4]!, 0.7);
    F(cx + 4, cyT, pal.gold[4]!, 0.6); F(cx + 6, cyT, pal.gold[4]!, 0.6);
  }
  const dust = Math.round(luk * 2);
  for (let i = 0; i < dust; i++) {
    const x = (hash2(i, 41, seed) * W) | 0, y = (hash2(i, 43, seed) * (G - 10)) | 0;
    F(x, y, WHITE3, 0.5);
  }

  // Raw floats go into the clamped array: its round-half-to-even is part of the pinned output.
  const img = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x, o = i * 4, m = b.m[i]!, ol = oline[i]!;
    if (transparent && m < 0 && ol < 0) continue;
    const c: RGB = m >= 0 ? MATS[m]![b.s[i]!]! : ol >= 0 ? [(ol >> 16) & 255, (ol >> 8) & 255, ol & 255] : getbg(x, y);
    img[o] = c[0]; img[o + 1] = c[1]; img[o + 2] = c[2]; img[o + 3] = 255;
  }
  for (const p of fx) {
    if (p.x < 0 || p.y < 0 || p.x >= W || p.y >= H) continue; const o = (p.y * W + p.x) * 4;
    const alpha = p.a + (img[o + 3]! / 255) * (1 - p.a);
    const blend = p.a / alpha;
    img[o] = img[o]! + (p.c[0] - img[o]!) * blend;
    img[o + 1] = img[o + 1]! + (p.c[1] - img[o + 1]!) * blend;
    img[o + 2] = img[o + 2]! + (p.c[2] - img[o + 2]!) * blend;
    img[o + 3] = 255 * alpha;
  }
  return img;
}
