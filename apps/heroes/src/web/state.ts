import { createContext, useContext, useEffect, useState, useSyncExternalStore } from "react";
import type { Game } from "./game.ts";

export const GameContext = createContext<Game | null>(null);

export function useGame(): Game {
  const g = useContext(GameContext);
  if (!g) throw new Error("useGame outside a game");
  return g;
}

export const useSnapshot = (g: Game) => useSyncExternalStore(g.subscribe, () => g.snapshot);

export const go = (path: string) => { location.hash = `#${path}`; };

/** Unix seconds, re-rendering every second. */
export function useNow(): number {
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  useEffect(() => {
    const t = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 1000);
    return () => clearInterval(t);
  }, []);
  return now;
}

export const sats = (n: number | bigint) => `${n.toLocaleString("en-US")} sat`;
export const short = (hexKey: string) => `${hexKey.slice(0, 8)}…${hexKey.slice(-6)}`;
