import { Mode } from "@arkade/packet-state";
import { bump } from "../../world/actions.ts";
import { bumpDigest } from "../../world/kernel.ts";
import type { Hero } from "../../world/ledger.ts";
import type { Signer } from "../../world/tx.ts";
import { useGame } from "../state.ts";
import { serialLabel } from "../ui/HeroCard.tsx";
import { SignSheet } from "../ui/SignSheet.tsx";
import { liveHero, notAfter, until, useAct } from "./hero.ts";

interface Terms { readonly hero: Hero; readonly notAfter: bigint; readonly expected: Uint8Array }

export function Revoke({ hero }: { hero: Hero }) {
  const game = useGame();
  const { world } = game;
  const { sheet, setSheet, status, busy, open, settle } = useAct<Terms>(game);
  const label = serialLabel(hero.serial);

  const onWithdraw = () => void open(async () => {
    const live = await liveHero(game, hero.serial);
    if (typeof live === "string") return live;
    const t = notAfter();
    return { hero: live, notAfter: t, expected: bumpDigest({ worldId: world.worldId, serial: live.serial, seq: live.state.seq as bigint, notAfter: t }) };
  }, "Could not read this hero");

  const withdrawNow = (s: Terms) => async (sign: Signer) => {
    const sig = await sign(s.expected);
    await settle(bump(world, s.hero, { notAfter: s.notAfter, sig }), `Withdrew every open challenge and stud offer of ${label}.`);
  };

  return (
    <section className="card" aria-labelledby="revoke-title">
      <h2 id="revoke-title">Withdraw all</h2>
      {hero.state.mode === Mode.IDLE ? (
        <>
          <p className="muted">Ends every challenge, stud offer and sale listing you signed for hero {label}. Sign again to post new ones.</p>
          <div className="btn-row">
            <button type="button" className="btn" disabled={busy} onClick={onWithdraw}>Withdraw all for {label}</button>
          </div>
        </>
      ) : <p className="muted">Withdrawing opens once hero {label}'s session ends.</p>}
      {status && <p className="status-line" role={status.tone === "bad" ? "alert" : "status"}><span className={`dot ${status.tone}`} />{status.text}</p>}
      {sheet && (
        <SignSheet action="Withdraw all for" serial={hero.serial} expected={sheet.expected} failed="Nothing was withdrawn"
          lines={[
            `Withdraws every open challenge and stud offer of ${label} at once.`,
            `Also ends this hero’s sale listing.`,
            `The signature works until ${until(sheet.notAfter)}, for this withdrawal only.`,
          ]}
          onConfirm={withdrawNow(sheet)} onCancel={() => setSheet(null)} />
      )}
    </section>
  );
}
