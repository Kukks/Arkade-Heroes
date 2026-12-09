import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { crc32, deflateSync } from "node:zlib";
import { drawFrame } from "./frames.mjs";
import { drawNewFrame, newFrameMounts } from "./frames-new.mjs";
import { drawFrameType, typeFrameMounts } from "./frames-types.mjs";
import { drawTieredFrameLow, tieredFrameLowMounts } from "./frames-tiered-low.mjs";
import { drawTieredFrameHigh, tieredFrameHighMounts } from "./frames-tiered-high.mjs";
import { drawMantle } from "./mantles.mjs";
import { drawNewMantle } from "./mantles-new.mjs";
import { drawTieredMantle } from "./mantles-tiered.mjs";
import { drawCrest } from "./crests.mjs";
import { drawNewCrest, newCrestMounts } from "./crests-new.mjs";
import { drawTieredCrest } from "./crests-tiered.mjs";
import { fitCrest } from "../crest-fit.ts";

const cell = 64;
const width = cell * 3;
const palette = new Map();

function channels(hex) {
  if (!palette.has(hex)) {
    const raw = hex.replace(/^#/, "");
    const full = raw.length === 3 ? [...raw].map((c) => c.repeat(2)).join("") : raw;
    if (!/^[\da-f]{6}$/i.test(full)) throw new TypeError("Invalid sprite color " + hex);
    const rgb = Buffer.from(full, "hex");
    palette.set(hex, [rgb[0], rgb[1], rgb[2], 255]);
  }
  return palette.get(hex);
}

function cellIndex(slot, x, y) {
  const left = slot % 3 * cell;
  const top = Math.floor(slot / 3) * cell;
  return ((top + y) * width + left + x) * 4;
}

function painter(rgba, slot) {

  function px(x, y, color) {
    if (x < 0 || y < 0 || x >= cell || y >= cell) return;
    rgba.set(channels(color), cellIndex(slot, x, y));
  }

  function rect(x, y, w, h, color) {
    for (let dy = 0; dy < h; dy++) {
      for (let dx = 0; dx < w; dx++) px(x + dx, y + dy, color);
    }
  }

  function poly(points, color) {
    const ordinates = points.map(([, y]) => y);
    const start = Math.max(0, Math.min(...ordinates));
    const end = Math.min(cell, Math.max(...ordinates));
    for (let y = start; y < end; y++) {
      const scan = y + .5;
      const edges = [];
      for (let i = 0; i < points.length; i++) {
        const [ax, ay] = points[i];
        const [bx, by] = points[(i + 1) % points.length];
        if ((ay > scan) !== (by > scan)) edges.push(ax + (scan - ay) * (bx - ax) / (by - ay));
      }
      edges.sort((a, b) => a - b);
      for (let i = 0; i < edges.length; i += 2) {
        for (let x = Math.ceil(edges[i] - .5); x < edges[i + 1] - .5; x++) px(x, y, color);
      }
    }
  }

  function line(x, y, targetX, targetY, color, size = 1) {
    const dx = Math.abs(targetX - x);
    const dy = -Math.abs(targetY - y);
    const stepX = x < targetX ? 1 : -1;
    const stepY = y < targetY ? 1 : -1;
    const offset = Math.floor(size / 2);
    let error = dx + dy;
    while (true) {
      rect(x - offset, y - offset, size, size, color);
      if (x === targetX && y === targetY) break;
      const doubled = 2 * error;
      if (doubled >= dy) { error += dy; x += stepX; }
      if (doubled <= dx) { error += dx; y += stepY; }
    }
  }

  return { px, rect, poly, line };
}

function pngChunk(name, bytes = Buffer.alloc(0)) {
  const header = Buffer.alloc(8);
  header.writeUInt32BE(bytes.length);
  header.write(name, 4);
  const check = Buffer.alloc(4);
  check.writeUInt32BE(crc32(bytes, crc32(header.subarray(4))));
  return Buffer.concat([header, bytes, check]);
}

function png(rgba, height) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;

  const stride = width * 4;
  const scanlines = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    rgba.copy(scanlines, (stride + 1) * y + 1, stride * y, stride * (y + 1));
  }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk("IHDR", header),
    pngChunk("IDAT", deflateSync(scanlines)),
    pngChunk("IEND"),
  ]);
}

function sheet(count, draw) {
  const height = cell * Math.ceil(count / 3);
  const rgba = Buffer.alloc(width * height * 4);
  for (let index = 0; index < count; index++) draw(painter(rgba, index), index);
  return { rgba, height };
}

const originalFrameMounts = [
  [32, 11, 23, 16], [32, 11, 25, 16], [32, 9, 20, 15], [32, 11, 25, 14],
  [32, 10, 20, 16], [32, 9, 21, 15], [32, 11, 22, 16], [32, 11, 24, 15],
  [32, 11, 25, 16], [32, 8, 20, 16], [32, 11, 23, 15], [32, 9, 22, 15],
].map(([x, y, span, brow]) => ({ x, y, span, brow }));
const frameMounts = [...originalFrameMounts, ...newFrameMounts, ...typeFrameMounts, ...tieredFrameLowMounts, ...tieredFrameHighMounts];
const frames = sheet(frameMounts.length, (p, i) => {
  if (i < 12) drawFrame(p, i);
  else if (i < 18) drawNewFrame(p, i);
  else if (i < 24) drawFrameType(p, i);
  else if (i < 36) drawTieredFrameLow(p, i);
  else drawTieredFrameHigh(p, i);
});
const mantles = sheet(frameMounts.length, (p, i) => {
  if (i < 12) drawMantle(p, i);
  else if (i < 24) drawNewMantle(p, i);
  else drawTieredMantle(p, i);
});
const crests = sheet(frameMounts.length, (p, i) => {
  if (i < 12) drawCrest(p, i);
  else if (i < 24) drawNewCrest(p, i);
  else drawTieredCrest(p, i);
});

const hasInk = ({ rgba }, i, x, y) => rgba[cellIndex(i, x, y) + 3] !== 0;
const crestMounts = frameMounts.map((_, i) => {
  const authored = newCrestMounts[i - 12];
  const x = authored?.x ?? 32;
  let minX = cell, minY = cell, maxX = -1, maxY = -1, centerY = -1;
  for (let cy = 0; cy < cell; cy++) {
    for (let cx = 0; cx < cell; cx++) {
      if (!hasInk(crests, i, cx, cy)) continue;
      minX = Math.min(minX, cx);
      minY = Math.min(minY, cy);
      maxX = Math.max(maxX, cx);
      maxY = Math.max(maxY, cy);
      if (cx === x) centerY = cy;
    }
  }
  const y = authored?.y ?? centerY;
  const span = maxX - minX + 1;
  assert.ok(y >= minY && hasInk(crests, i, x, y), "Crest " + i + " needs a solid attachment point");
  if (authored) assert.equal(span, authored.span, "Crest " + i + " width must match its drawing");
  return { x, y, span, minX, maxX, minY, maxY };
});

for (const [body, frame] of frameMounts.entries()) {
  assert.ok(hasInk(frames, body, frame.x, frame.y), "Body " + body + " needs a solid attachment point");
  for (const [headpiece, crest] of crestMounts.entries()) {
    const fit = fitCrest(frame, crest);
    const scale = fit.size / cell;
    const crownTop = fit.top + crest.minY * scale;
    const crownBottom = fit.top + (crest.maxY + 1) * scale;
    const crownLeft = fit.left + crest.minX * scale;
    const crownRight = fit.left + (crest.maxX + 1) * scale;
    const withinHeadroom = crownTop >= -6.001 && crownBottom <= frame.brow;
    assert.ok(scale > 0 && withinHeadroom && crownLeft >= 0 && crownRight <= cell, "Crest " + headpiece + " cannot fit body " + body);
  }
}

const atlasOutputs = Object.entries({ frames, mantles, crests }).map(([name, { rgba, height }]) =>
  writeFile(new URL("../" + name + ".png", import.meta.url), png(rgba, height)));
const layout = "// Generated by build-atlases.mjs.\n"
  + "export const FRAME_MOUNTS = " + JSON.stringify(frameMounts) + " as const;\n"
  + "export const CREST_MOUNTS = " + JSON.stringify(crestMounts) + " as const;\n";
await Promise.all([...atlasOutputs, writeFile(new URL("../mounts.ts", import.meta.url), layout)]);
