import type { Game } from "../game.ts";
import { nextAction, sessionLine } from "../modules.ts";
import { useNow, useSnapshot } from "../state.ts";
import { serialLabel } from "./HeroCard.tsx";

/** Each of the player's heroes in a session, whatever its module, on every route. */
export function SessionStrip({ game }: { game: Game }) {
  const heroes = useSnapshot(game).heroes;
  const now = useNow();
  const busy = heroes.flatMap((h) => {
    const line = sessionLine(game.world, h, now);
    return line ? [{ h, line, tone: nextAction(game.world, h, now).tone }] : [];
  });
  if (busy.length === 0) return null;
  return (
    <aside className="session-strip" aria-label="Heroes in a session" data-testid="session-strip">
      {busy.map(({ h, line, tone }) => (
        <p key={h.serial.toString()}>
          <span className={`dot ${tone}`} />
          <span>Hero {serialLabel(h.serial)} {line}.</span>
          <a className="btn ghost sm" href={`#/hero/${h.serial}`} aria-label={`Open hero ${serialLabel(h.serial)}`}>Open</a>
        </p>
      ))}
    </aside>
  );
}
