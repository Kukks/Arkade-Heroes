import { soundEffect, type Cue } from "./effects.ts";
import { startScore } from "./score.ts";

type Channel = "chimes" | "music";
function enabled(channel: Channel) {
  try { return localStorage.getItem("heroes." + channel) === "on"; } catch { return false; }
}
let settings = { chimes: enabled("chimes"), music: enabled("music") };
export const soundSettings = () => settings;
const listeners = new Set<() => void>();
let ctx: AudioContext | undefined, effects: GainNode | undefined, stopScore: (() => void) | undefined;
let battles = 0;
export function battleScore() {
  battles++;
  return () => { battles--; };
}

function sync() {
  const active = ctx?.state === "running" && !document.hidden && listeners.size > 0;
  if ((!active || !settings.music) && stopScore) {
    stopScore();
    stopScore = undefined;
  }
  if ((!active || !settings.chimes) && effects) {
    effects.disconnect();
    effects = undefined;
  }
  if (!ctx || !active) return;
  if (settings.chimes && !effects) {
    effects = ctx.createGain();
    effects.connect(ctx.destination);
  }
  if (settings.music && !stopScore) stopScore = startScore(ctx, () => battles > 0);
}

// A saved preference still waits for input. Never queue a backlog against a suspended clock.
function unlock() {
  if ((!settings.chimes && !settings.music) || !window.AudioContext || document.hidden) return;
  try {
    if (!ctx || ctx.state === "closed") {
      ctx = new AudioContext();
      ctx.onstatechange = sync;
    }
    if (ctx.state !== "running") void ctx.resume().catch(() => {});
    sync();
  } catch { /* Audio may be disabled by the browser. */ }
}
const gestures = ["pointerdown", "keydown", "click"];
export function watchSound(listener: () => void) {
  listeners.add(listener);
  if (listeners.size === 1) {
    for (const event of gestures) window.addEventListener(event, unlock, true);
    document.addEventListener("visibilitychange", sync);
    sync();
  }
  return () => {
    listeners.delete(listener);
    if (!listeners.size) {
      for (const event of gestures) window.removeEventListener(event, unlock, true);
      document.removeEventListener("visibilitychange", sync);
      sync();
    }
  };
}

export function toggleSound(channel: Channel) {
  const on = !settings[channel];
  settings = { ...settings, [channel]: on };
  try { localStorage.setItem("heroes." + channel, on ? "on" : "off"); } catch {}
  if (on) unlock();
  else sync();
  for (const listener of listeners) listener();
  if (on && channel === "chimes") chime("pick");
}

export function chime(cue: Cue) {
  if (!effects || ctx?.state !== "running" || document.hidden) return;
  soundEffect(ctx, effects, cue);
}

export function impact(cue: Cue, delay: number, done?: () => void) {
  const bus = effects;
  const timer = window.setTimeout(() => {
    done?.();
    if (bus && bus === effects) chime(cue);
  }, delay);
  return () => clearTimeout(timer);
}
