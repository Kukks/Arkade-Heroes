import { useState, type CSSProperties } from "react";
import { Mode } from "@arkade/packet-state";
import { train } from "../../world/actions.ts";
import { ENERGY_CAP, ENERGY_RATE, XP_PER_ENERGY, energyAt, trainDigest } from "../../world/kernel.ts";
import type { Hero } from "../../world/ledger.ts";
import type { Signer } from "../../world/tx.ts";
import { nowSeconds } from "../game.ts";
import { useGame } from "../state.ts";
import { serialLabel } from "../ui/HeroCard.tsx";
import { SignSheet } from "../ui/SignSheet.tsx";
import { count, liveHero, notAfter, trainPreview, trainRefusal, trainedAt, until, useAct } from "./hero.ts";
import { amountOf } from "./purse.ts";
import "./hero.css";

interface Terms { readonly hero: Hero; readonly energy: bigint; readonly notAfter: bigint; readonly expected: Uint8Array }

export function Train({ hero }: { hero: Hero }) {
  const game = useGame();
  const { world } = game;
  const { sheet, setSheet, status, setStatus, busy, open, settle } = useAct<Terms>(game);
  const [typed, setTyped] = useState("");
  const label = serialLabel(hero.serial);
  const amount = amountOf(typed);
  const shown = trainPreview(hero.state, amount ?? 0n);
  const available = energyAt(hero.state, trainedAt(nowSeconds()));
  const remaining = amount !== undefined && amount > 0n && amount <= available ? available - amount : undefined;
  const signing = sheet && trainPreview(sheet.hero.state, sheet.energy);

  const onTrain = () => {
    if (amount === undefined) return setStatus({ tone: "bad", text: "Enter a whole number of energy." });
    void open(async () => {
      const live = await liveHero(game, hero.serial);
      if (typeof live === "string") return live;
      const refused = trainRefusal(live.state, amount, trainedAt(nowSeconds()));
      if (refused) return refused;
      const t = notAfter();
      return { hero: live, energy: amount, notAfter: t, expected: trainDigest({ worldId: world.worldId, serial: live.serial, seq: live.state.seq as bigint, notAfter: t, energy: amount }) };
    }, "Could not read this hero");
  };

  // The digest does not bind the time a training is dated, so it is taken at confirm, inside the script's 30 s window.
  const trainNow = (s: Terms) => async (sign: Signer) => {
    const sig = await sign(s.expected);
    const after = trainPreview(s.hero.state, s.energy);
    await settle(train(world, s.hero, { energy: s.energy, t: trainedAt(nowSeconds()), notAfter: s.notAfter, sig }),
      `Trained. Hero ${label} is level ${after.nextLevel} with ${count(after.nextXp)} XP.`);
  };

  return (
    <section className="card hero-act" aria-labelledby="train-title">
      <h2 id="train-title">Train</h2>
      <div className="kv">
        <div><span>Level</span><b className="mono" data-testid="level">{shown.level}</b></div>
        <div><span>XP</span><b className="mono" data-testid="xp">{count(shown.xp)}</b></div>
        <div><span>Energy</span><b className="mono" data-testid="energy">{String(energyAt(hero.state, nowSeconds()))} of {String(ENERGY_CAP)}</b></div>
      </div>
      <p className="muted">Each energy spent gives {String(XP_PER_ENERGY)} XP. Energy comes back at 1 every {String(ENERGY_RATE / 60n)} minutes, up to {String(ENERGY_CAP)}.</p>
      <div className="training-meter" aria-hidden="true" style={{
        "--available": `${100n * available / ENERGY_CAP}%`, "--remaining": `${100n * (remaining ?? available) / ENERGY_CAP}%`,
      } as CSSProperties}><span /></div>
      {hero.state.mode === Mode.IDLE ? (
        <form className="form" onSubmit={(e) => e.preventDefault()}>
          <label className="field"><span>Energy to spend</span>
            <input className="wallet-input" inputMode="numeric" autoComplete="off" value={typed} onChange={(e) => { setTyped(e.target.value); setStatus(null); }} />
          </label>
          {remaining !== undefined && <div className="training-change">
            <p>Level {shown.level} → {shown.nextLevel}, XP {count(shown.xp)} → {count(shown.nextXp)}.</p>
            <span>{remaining.toString()} energy left</span>
          </div>}
          {amount !== undefined && amount > available && <p className="muted">This hero has {available.toString()} energy to spend.</p>}
          <div className="btn-row">
            <button type="button" className="btn primary" disabled={busy} onClick={onTrain}>{amount === undefined ? "Train" : `Train with ${amount} energy`}</button>
          </div>
        </form>
      ) : <p className="muted">Training opens once hero {label}'s session ends.</p>}
      {status && <p className="status-line" role={status.tone === "bad" ? "alert" : "status"}><span className={`dot ${status.tone}`} />{status.text}</p>}
      {sheet && signing && (
        <SignSheet action="Train" serial={hero.serial} expected={sheet.expected} failed="The training did not go through"
          lines={[
            `Spends ${sheet.energy} energy for ${count(signing.nextXp - signing.xp)} XP (level ${signing.level} → ${signing.nextLevel}).`,
            `The signature works until ${until(sheet.notAfter)}, for this training only.`,
          ]}
          onConfirm={trainNow(sheet)} onCancel={() => setSheet(null)} />
      )}
    </section>
  );
}
