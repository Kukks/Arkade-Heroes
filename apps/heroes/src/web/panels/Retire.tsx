import { useId } from "react";
import { abandonEgg, retire } from "../../world/actions.ts";
import { abandonEggDigest, retireDigest } from "../../world/kernel.ts";
import type { Hero } from "../../world/ledger.ts";
import type { Signer } from "../../world/tx.ts";
import { go, sats, useGame } from "../state.ts";
import { serialLabel } from "../ui/HeroCard.tsx";
import { SignSheet } from "../ui/SignSheet.tsx";
import { liveHero, notAfter, retireBlock, until, useAct } from "./hero.ts";

interface Terms { readonly hero: Hero; readonly notAfter: bigint; readonly expected: Uint8Array }

export function Retire({ hero, egg = false }: { hero: Hero; egg?: boolean }) {
  const game = useGame();
  const { world, player } = game;
  const { sheet, setSheet, status, busy, open, settle } = useAct<Terms>(game);
  const reasonId = useId();
  const label = serialLabel(hero.serial);
  const blocked = retireBlock(world, hero, egg);
  const title = egg ? "Abandon egg" : "Retire";
  const failed = egg ? "The egg was not abandoned" : "The hero did not retire";

  const onRetire = () => void open(async () => {
    const live = await liveHero(game, hero.serial, egg);
    if (typeof live === "string") return live;
    const refused = retireBlock(world, live, egg);
    if (refused) return refused;
    const t = notAfter();
    const terms = { worldId: world.worldId, serial: live.serial, seq: live.state.seq as bigint, notAfter: t, payout: player.program };
    const expected = egg ? abandonEggDigest(terms) : retireDigest({ ...terms, destination: new Uint8Array(32) });
    return { hero: live, notAfter: t, expected };
  }, "Could not read this hero");

  const retireNow = (s: Terms) => async (sign: Signer) => {
    const sig = await sign(s.expected);
    const exit = egg ? abandonEgg : retire;
    const done = egg ? "Egg abandoned." : "Retired.";
    if (await settle(exit(world, s.hero, { payout: player.program, notAfter: s.notAfter, sig }), `${done} ${sats(s.hero.coin.value)} went to your wallet.`)) go("/");
  };

  return (
    <section className="card" aria-labelledby="retire-title">
      <h2 id="retire-title">{title}</h2>
      <p className="muted">{egg
        ? `Abandoning permanently destroys egg ${label} and returns the ${sats(hero.coin.value)} it holds to your wallet. Summoning and breeding fees stay paid.`
        : `Retiring burns hero ${label}'s HERO units and pays its whole value, ${sats(hero.coin.value)}, to your wallet. It cannot come back.`}</p>
      <div className="btn-row">
        <button type="button" className="btn danger" disabled={busy || blocked !== null} aria-describedby={blocked ? reasonId : undefined} onClick={onRetire}>{title} {label}</button>
      </div>
      {blocked && <p className="status-line" id={reasonId} data-testid="retire-reason"><span className="dot info" />{blocked}</p>}
      {status && <p className="status-line" role={status.tone === "bad" ? "alert" : "status"}><span className={`dot ${status.tone}`} />{status.text}</p>}
      {sheet && (
        <SignSheet action={egg ? `${title} ${label}` : title} {...(egg ? {} : { serial: hero.serial })} danger expected={sheet.expected} failed={failed}
          lines={egg ? [
            `The egg is destroyed, and the ${sats(sheet.hero.coin.value)} it holds goes to your wallet.`,
            "Summoning and breeding fees stay paid.",
            `This signature expires at ${until(sheet.notAfter)}.`,
          ] : [
            `Its HERO units burn and its whole value ${sats(sheet.hero.coin.value)} goes to your wallet; it leaves the world for good.`,
            "Once sent, you cannot undo it.",
            `The signature works until ${until(sheet.notAfter)}, for this retirement only.`,
          ]}
          onConfirm={retireNow(sheet)} onCancel={() => setSheet(null)} />
      )}
    </section>
  );
}
