import { useId } from "react";
import { retire } from "../../world/actions.ts";
import { retireDigest } from "../../world/kernel.ts";
import type { Hero } from "../../world/ledger.ts";
import type { Signer } from "../../world/tx.ts";
import { go, sats, useGame } from "../state.ts";
import { serialLabel } from "../ui/HeroCard.tsx";
import { SignSheet } from "../ui/SignSheet.tsx";
import { liveHero, notAfter, retireBlock, until, useAct } from "./hero.ts";

interface Terms { readonly hero: Hero; readonly notAfter: bigint; readonly expected: Uint8Array }

export function Retire({ hero }: { hero: Hero }) {
  const game = useGame();
  const { world, player } = game;
  const { sheet, setSheet, status, busy, open, settle } = useAct<Terms>(game);
  const reasonId = useId();
  const label = serialLabel(hero.serial);
  const blocked = retireBlock(world, hero);

  const onRetire = () => void open(async () => {
    const live = await liveHero(game, hero.serial);
    if (typeof live === "string") return live;
    const refused = retireBlock(world, live);
    if (refused) return refused;
    const t = notAfter();
    const expected = retireDigest({ worldId: world.worldId, serial: live.serial, seq: live.state.seq as bigint, notAfter: t, destination: new Uint8Array(32), payout: player.program });
    return { hero: live, notAfter: t, expected };
  }, "Could not read this hero");

  const retireNow = (s: Terms) => async (sign: Signer) => {
    const sig = await sign(s.expected);
    if (await settle(retire(world, s.hero, { payout: player.program, notAfter: s.notAfter, sig }), `Retired. ${sats(s.hero.coin.value)} went to your wallet.`)) go("/");
  };

  return (
    <section className="card" aria-labelledby="retire-title">
      <h2 id="retire-title">Retire</h2>
      <p className="muted">Retiring burns hero {label}'s HERO units and pays its whole value, {sats(hero.coin.value)}, to your wallet. It cannot come back.</p>
      <div className="btn-row">
        <button type="button" className="btn danger" disabled={busy || blocked !== null} aria-describedby={blocked ? reasonId : undefined} onClick={onRetire}>Retire {label}</button>
      </div>
      {blocked && <p className="status-line" id={reasonId} data-testid="retire-reason"><span className="dot info" />{blocked}</p>}
      {status && <p className="status-line" role={status.tone === "bad" ? "alert" : "status"}><span className={`dot ${status.tone}`} />{status.text}</p>}
      {sheet && (
        <SignSheet action="Retire" serial={hero.serial} danger expected={sheet.expected} failed="The hero did not retire"
          lines={[
            `Its HERO units burn and its whole value ${sats(sheet.hero.coin.value)} goes to your wallet; it leaves the world for good.`,
            "Once sent, you cannot undo it.",
            `The signature works until ${until(sheet.notAfter)}, for this retirement only.`,
          ]}
          onConfirm={retireNow(sheet)} onCancel={() => setSheet(null)} />
      )}
    </section>
  );
}
