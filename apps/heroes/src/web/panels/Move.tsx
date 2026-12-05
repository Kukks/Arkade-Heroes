import { useId } from "react";
import { hex } from "@scure/base";
import { coin, type Hero } from "../../world/ledger.ts";
import { spend, type Signer } from "../../world/tx.ts";
import type { World } from "../../world/world.ts";
import { nowSeconds } from "../game.ts";
import { buildMove, moveChoice, moveDigests, type MoveLane, type MoveSource, type MoveTerms } from "../move.ts";
import { plain } from "../plain.ts";
import { sats, short, useGame, useNow, useSnapshot } from "../state.ts";
import { serialLabel } from "../ui/HeroCard.tsx";
import { SignSheet } from "../ui/SignSheet.tsx";
import { notAfter, until, useAct } from "./hero.ts";

interface PanelProps {
  readonly sources: readonly MoveSource[] | null;
  readonly lanes: readonly MoveLane[];
  readonly now: number;
  readonly disabled: boolean;
  readonly onMove: (source: World, hero: Hero) => void;
}

export function MovePanel({ sources, lanes, now, disabled, onMove }: PanelProps) {
  const title = useId();
  return (
    <section className="card" aria-labelledby={title}>
      <h2 id={title}>Move a hero here</h2>
      {!sources && <p className="status-line"><span className="dot wait" />Reading your heroes in the source worlds…</p>}
      {sources?.map(({ source, heroes, error }) => (
        <div key={source.manifest.genesis}>
          <h3>World <span className="mono" title={source.manifest.genesis}>{short(source.manifest.genesis)}</span></h3>
          {error && <p className="status-line" role="alert"><span className="dot bad" />{error}</p>}
          {!error && heroes.length === 0 && <p className="muted">No heroes to move from this world.</p>}
          {heroes.length > 0 && <div className="kv">
            {heroes.map((hero) => {
              const label = serialLabel(hero.serial);
              const choice = moveChoice(source, hero, lanes, now);
              return <div key={hero.serial.toString()}>
                <b className="mono">Hero {label}</b>
                {typeof choice === "string" ? <div className="muted">{choice}</div>
                  : <button type="button" className="btn sm" disabled={disabled} onClick={() => onMove(source, hero)}>Move {label}</button>}
              </div>;
            })}
          </div>}
        </div>
      ))}
    </section>
  );
}

interface Sheet {
  readonly source: World;
  readonly hero: Hero;
  readonly terms: MoveTerms;
  readonly laneId: bigint;
  readonly expected: readonly Uint8Array[];
}

export function Move() {
  const game = useGame(), { world, player } = game;
  const { moves } = useSnapshot(game);
  const now = useNow();
  const { sheet, setSheet, status, setStatus, busy, open } = useAct<Sheet>(game);

  const onMove = (source: World, hero: Hero) => void open(async () => {
    const live = await game.prepareMove(source, hero.serial);
    if (typeof live === "string") return live;
    const terms = { lane: live.coin, program: player.program.slice(), notAfter: notAfter() };
    return { source, hero: live.hero, laneId: live.lane.id, terms, expected: moveDigests(source, world, live.hero, terms) };
  }, "Could not prepare the move");

  const moveNow = (s: Sheet) => async (sign: Signer) => {
    if (game.movesPaused) throw new Error("This world cannot receive heroes right now");
    if (s.terms.notAfter <= BigInt(nowSeconds())) throw new Error("The signature window ended. Open the move again");
    const move = await buildMove(s.source, world, s.hero, { ...s.terms, sign });
    const { arkTxid } = await spend(world, move.legs, move.spec);
    setSheet(null);
    setStatus({ tone: "wait", text: "Move sent. Waiting for the ledger to list the hero…" });
    try {
      await coin(world.manifest.operator, arkTxid, 1);
      await game.refresh();
      setStatus({ tone: "ok", text: `Hero ${serialLabel(s.hero.serial)} moved to this world.` });
    } catch (e) {
      setStatus({ tone: "wait", text: plain("Move sent. The ledger has not listed the hero yet", e) });
    }
  };

  return <>
    <MovePanel sources={moves?.sources ?? null} lanes={moves?.lanes ?? []} now={now}
      disabled={busy || sheet !== null || game.movesPaused} onMove={onMove} />
    {moves?.error && <p className="status-line" role="alert"><span className="dot bad" />{moves.error}</p>}
    {game.movesPaused && <p className="status-line" role="status">This world cannot receive heroes right now.</p>}
    {status && <p className="status-line" role={status.tone === "bad" ? "alert" : "status"}><span className={`dot ${status.tone}`} />{status.text}</p>}
    {sheet && <SignSheet action="Move" serial={sheet.hero.serial} danger expected={sheet.expected} failed="Could not complete the move"
      lines={[
        <>Retire signature. Burn this hero’s source HERO units and pay the full {sats(sheet.hero.coin.value)} to its Hero program in world <span className="mono">{short(world.manifest.genesis)}</span> through receiving lane {sheet.laneId.toString()}. Valid until {until(sheet.terms.notAfter)}.</>,
        <>Payout card signature. Set <span className="mono">{short(hex.encode(sheet.terms.program))}</span> as your hero’s payout program in this world.</>,
      ]} onConfirm={moveNow(sheet)} onCancel={() => setSheet(null)} />}
  </>;
}
