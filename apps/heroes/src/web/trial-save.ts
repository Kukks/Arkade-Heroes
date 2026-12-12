import { useEffect, useState } from "react";
import { GATES, heroOf, itemOf, readRun, RELICS, today, trialUrl } from "./trials.ts";

const PREFIX = "heroes.trials.v1.";
export const MARKS = PREFIX + "marks";

type Run = NonNullable<ReturnType<typeof readRun>>;

export function bestRun(current: Run | null, previous: Run | null) {
  if (!previous || !current) return current ?? previous;
  if (current.picks.length !== previous.picks.length) return current.picks.length > previous.picks.length ? current : previous;
  return current.score > previous.score ? current : previous;
}

function stored(key: string) {
  try { return localStorage.getItem(key) ?? ""; } catch { return ""; }
}

export function mergeTrialMarks(earned: string, read = stored) {
  const saved = read(MARKS);
  const valid = /^[0-9ab]{0,12}$/.test(saved) ? saved : "";
  return Array.from(new Set(earned + valid)).sort().join("");
}

export function trialSave(day: string, read = stored) {
  const key = PREFIX + day;
  const code = read(key);
  const current = readRun(day, code);
  const record = read(key + ".best");
  const previous = code === record ? current : readRun(day, record);
  const best = bestRun(current, previous);
  const last = current?.picks.at(-1);
  const cleared = current?.picks.length ?? 0;
  const action = cleared === GATES.length ? "View victory" : cleared ? `Resume gate ${cleared + 1}` : undefined;
  return {
    day, key, current, best, cleared, action,
    marks: mergeTrialMarks("", read),
    hero: last === undefined ? 1 : heroOf(last),
    item: last === undefined ? 0 : (itemOf(last) + 1) % RELICS.length,
    challenge: trialUrl(day, (current ?? best)?.picks),
  };
}

// Refresh menus across tabs and midnight UTC. A fight in progress stays on its original course.
export function useDailyTrial() {
  const [save, setSave] = useState(() => trialSave(today()));
  useEffect(() => {
    const refresh = () => setSave(trialSave(today()));
    const storage = (e: StorageEvent) => {
      if (e.key === null || e.key.startsWith(PREFIX)) refresh();
    };
    const tomorrow = Date.parse(save.day) + 86_400_000;
    const timer = window.setTimeout(refresh, Math.max(0, tomorrow - Date.now()));
    window.addEventListener("storage", storage);
    window.addEventListener("pageshow", refresh);
    window.addEventListener("focus", refresh);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("storage", storage);
      window.removeEventListener("pageshow", refresh);
      window.removeEventListener("focus", refresh);
    };
  }, [save.day]);
  return save;
}
